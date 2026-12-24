import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Info,
  Maximize2,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import {
  addSpendingCategory,
  fetchAdminMonth,
  fetchSpendingData,
  importBudgetWorkbook,
  importCheckingCsv,
  saveSpendingOverride,
  saveSpendingPlan,
} from '../../services/api.ts';
import type { BankTransaction, MonthlyBudget, SpendingPlanItem } from '../../types/index.ts';
import { DEFAULT_ADMIN_MBF } from '../../utils/billMath.ts';
import { addMonthsYM, formatDateNY, formatDateTimeNY, formatMonthLabel } from '../../utils/dates.ts';
import { escapeCSVCell, formatUSD, toNum } from '../../utils/money.ts';
import { nextSortState, sortArrow, sortByColumn, type SortState } from '../../utils/tableSort.ts';
import {
  analyzeSpendingAnomalies,
  getEffectiveCategory,
  getEffectiveKind,
  matchesCompoundSearch,
  summarizeCreditCardProgress,
  summarizeIrregularPlan,
  summarizeSpending,
  type SpendingAnomalyKind,
  type SpendingAnomalyReport,
} from '../../utils/spendingMath.ts';
import { ConfirmDialog } from '../layout/ConfirmDialog.tsx';
import { Modal } from '../layout/Modal.tsx';

export const SpendingModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { selectedMonth, currentMonthData, pushToast } = useApp();
  const [month, setMonth] = useState(selectedMonth || '2026-12');
  const [scope, setScope] = useState<'month' | '12m' | 'all'>('month');
  const [transactions, setTransactions] = useState<BankTransaction[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [planItems, setPlanItems] = useState<SpendingPlanItem[]>([]);
  const [pendingDeletePlanIdx, setPendingDeletePlanIdx] = useState<number | null>(null);
  const [scanningAnomalies, setScanningAnomalies] = useState(false);
  const [anomalyReport, setAnomalyReport] = useState<SpendingAnomalyReport | null>(null);
  const [anomalyFilter, setAnomalyFilter] = useState<'all' | SpendingAnomalyKind>('all');
  const [showBalanceAnomalies, setShowBalanceAnomalies] = useState(false);
  const [lastImport, setLastImport] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [importingKind, setImportingKind] = useState<'xlsx' | 'csv' | null>(null);
  const [recentImportSource, setRecentImportSource] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState<{
    state: 'uploading' | 'success' | 'warning' | 'info' | 'error';
    title: string;
    detail: string;
    warnings?: Array<{ sheetRow: number; date: string; expectedAround: string; gapDays: number; description: string; reason: string }>;
  } | null>(null);
  const xlsxInputRef = useRef<HTMLInputElement | null>(null);
  const csvInputRef = useRef<HTMLInputElement | null>(null);

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('ALL');
  const [descFilter, setDescFilter] = useState('ALL');
  const [txSort, setTxSort] = useState<SortState<'date' | 'description' | 'category' | 'deposit' | 'deduct' | 'balance'>>({
    key: 'date',
    dir: 'desc',
  });
  const [cardSort, setCardSort] = useState<SortState<'name' | 'prevBalance' | 'curBalance' | 'change' | 'status'>>({
    key: 'curBalance',
    dir: 'desc',
  });
  const [newCategoryName, setNewCategoryName] = useState('');
  const [addingCatForTxId, setAddingCatForTxId] = useState<string | null>(null);
  const [inlineRowCategoryName, setInlineRowCategoryName] = useState('');
  const [showIrregular, setShowIrregular] = useState(false);
  const [activeTab, setActiveTab] = useState<'spending' | 'cards'>('spending');
  const [cardPopout, setCardPopout] = useState(false);
  const [gridPopout, setGridPopout] = useState(false);
  const [showSourceLabels, setShowSourceLabels] = useState(false);
  const [curAdminMonth, setCurAdminMonth] = useState<MonthlyBudget | null>(null);
  const [prevAdminMonth, setPrevAdminMonth] = useState<MonthlyBudget | null>(null);
  const [directTargetInput, setDirectTargetInput] = useState<string>(() => {
    try {
      return localStorage.getItem('bn_direct_spending_target') || '';
    } catch {
      return '';
    }
  });
  type InfoTarget =
    | { kind: 'category'; category: string }
    | { kind: 'metric'; metric: 'direct' | 'debt' | 'transfer' | 'outflow' | 'deposits' | 'target' }
    | { kind: 'insight'; title: string; detail: string; category?: string }
    | { kind: 'card-metric'; metric: 'count' | 'balance' | 'change' | 'diff' };

  const [infoDetail, setInfoDetail] = useState<InfoTarget | null>(null);
  const [hoverTip, setHoverTip] = useState<{
    target: InfoTarget;
    x: number;
    yTop: number;
    yBottom: number;
  } | null>(null);

  useEffect(() => {
    if (open && selectedMonth) setMonth(selectedMonth);
  }, [open, selectedMonth]);

  const loadData = async (targetMonth = month, targetScope = scope) => {
    setLoading(true);
    try {
      const prevYM = addMonthsYM(targetMonth, -1);
      const [res, curMb, prevMb] = await Promise.all([
        fetchSpendingData(targetMonth, targetScope),
        currentMonthData?.month === targetMonth
          ? Promise.resolve(currentMonthData)
          : fetchAdminMonth(targetMonth).catch(() => null),
        currentMonthData?.month === prevYM
          ? Promise.resolve(currentMonthData)
          : fetchAdminMonth(prevYM).catch(() => null),
      ]);
      setTransactions(res.transactions || []);
      setCategories(res.categories || []);
      setOverrides(res.overrides || {});
      setPlanItems(res.spendingPlan?.items || []);
      setLastImport(res.lastImport || null);
      setCurAdminMonth(curMb);
      setPrevAdminMonth(prevMb);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Home helper / Spending load failed',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) loadData(month, scope);
  }, [open, month, scope]);

  const allCategoryOptions = useMemo(() => {
    const isValidCat = (c: string) => Boolean(c) && !/^[+-]?\$?[\d,.]+$/.test(c.trim());
    const set = new Set<string>(categories.filter(isValidCat));
    transactions.forEach((t) => {
      const eff = getEffectiveCategory(t, overrides);
      if (isValidCat(eff)) set.add(eff);
    });
    return Array.from(set).sort();
  }, [categories, overrides, transactions]);

  const descriptionOptions = useMemo(() => {
    const q = search.trim();
    const set = new Set<string>();
    transactions.forEach((t) => {
      if (!t.description) return;
      if (q && !matchesCompoundSearch(t.description, q)) return;
      set.add(t.description);
    });
    const sorted = Array.from(set).sort();
    return q ? sorted : sorted.slice(0, 120);
  }, [search, transactions]);

  const filteredTx = useMemo(() => {
    const q = search.trim();
    const list = transactions.filter((t) => {
      const effCat = getEffectiveCategory(t, overrides);
      if (catFilter !== 'ALL' && effCat !== catFilter) return false;
      if (descFilter !== 'ALL' && t.description !== descFilter) return false;
      if (q) {
        const hay = `${t.date} ${t.description} ${effCat} ${t.kind}`;
        if (!matchesCompoundSearch(hay, q)) return false;
      }
      return true;
    });
    return sortByColumn(
      list,
      txSort,
      (t, key) => {
        switch (key) {
          case 'date':
            return t.date || '';
          case 'description':
            return t.description || '';
          case 'category':
            return getEffectiveCategory(t, overrides);
          case 'deposit':
            return t.deposit !== null && t.deposit !== undefined ? toNum(t.deposit) : null;
          case 'deduct':
            return t.deduct !== null && t.deduct !== undefined ? Math.abs(toNum(t.deduct)) : null;
          case 'balance':
            return t.balance !== null && t.balance !== undefined ? toNum(t.balance) : null;
        }
      },
      (a, b) => Number(a.sheetRow || 0) - Number(b.sheetRow || 0)
    );
  }, [catFilter, descFilter, overrides, search, transactions, txSort]);

  const summary = useMemo(
    () => summarizeSpending(filteredTx, allCategoryOptions, overrides),
    [allCategoryOptions, filteredTx, overrides]
  );

  const monthDirectSummary = useMemo(
    () => summarizeSpending(transactions.filter((t) => t.date.startsWith(month)), allCategoryOptions, overrides),
    [allCategoryOptions, month, overrides, transactions]
  );

  const planSummary = useMemo(
    () =>
      summarizeIrregularPlan(
        planItems,
        currentMonthData?.monthlyBudgetFund ?? DEFAULT_ADMIN_MBF,
        monthDirectSummary.directSpending
      ),
    [currentMonthData?.monthlyBudgetFund, monthDirectSummary.directSpending, planItems]
  );

  const prevMonthYM = useMemo(() => addMonthsYM(month, -1), [month]);
  const cardProgress = useMemo(
    () => summarizeCreditCardProgress(curAdminMonth, prevAdminMonth),
    [curAdminMonth, prevAdminMonth]
  );

  const discretionarySummary = useMemo(() => {
    const discretionaryNames = new Set(['Dining', 'Shopping and home', 'Subscription', 'Utilities and subscriptions']);
    const total = summary.categoryBreakdown
      .filter((c) => discretionaryNames.has(c.category))
      .reduce((s, c) => s + c.amount, 0);
    return {
      total: Math.round(total * 100) / 100,
      tenPercent: Math.round(total * 0.1 * 100) / 100,
    };
  }, [summary.categoryBreakdown]);

  const directTargetAmount = useMemo(() => {
    const num = Number(directTargetInput.replace(/[$,\s]/g, ''));
    return Number.isFinite(num) && num > 0 ? num : null;
  }, [directTargetInput]);

  const handleTargetChange = (val: string) => {
    setDirectTargetInput(val);
    try {
      if (val.trim()) {
        localStorage.setItem('bn_direct_spending_target', val);
      } else {
        localStorage.removeItem('bn_direct_spending_target');
      }
    } catch {
      // ignore storage errors
    }
  };

  const categoryGuidance: Record<string, string> = {
    'Other / review': 'Uncategorized or general bank outflows. Review these merchants and assign specific categories so totals stay accurate.',
    Transportation: 'Fuel, tolls, parking, auto service, and transit purchases.',
    'Utilities and subscriptions': 'Electric, internet, phone, streaming, and recurring household utility bills.',
    'Shopping and home': 'Home improvement, retail stores, household supplies, and general merchandise.',
    Dining: 'Restaurants, coffee shops, fast food, and takeout.',
    Groceries: 'Supermarkets, wholesale clubs, and food markets.',
    Medical: 'Pharmacies, copays, clinics, and medical providers.',
    Subscription: 'Recurring digital memberships and media subscriptions.',
    'ATM Withdrawal': 'Cash withdrawals from ATMs.',
    Zelle: 'Person-to-person Zelle transfers (non-family transfers count as direct spending; family transfers are excluded).',
    'Social Security Payment': 'Incoming Social Security deposits; excluded from direct spending.',
    'Credit-card and loan payments': 'Payments toward credit cards and loans; tracked in Monthly Bills and excluded from direct spending to avoid double-counting.',
    'Own-account transfer': 'Transfers between your own checking/savings accounts; excluded from direct spending.',
    'Deposit / other': 'Bank deposits and inflows; excluded from direct spending.',
  };

  const buildInfoContent = (target: InfoTarget | null) => {
    if (!target) return null;
    if (target.kind === 'category') {
      const cat = target.category;
      const detail = summary.categoryDetails[cat];
      const matchingTx = filteredTx
        .filter((t) => getEffectiveCategory(t, overrides) === cat)
        .sort((a, b) => Math.abs(toNum(b.deduct) || toNum(b.deposit)) - Math.abs(toNum(a.deduct) || toNum(a.deposit)));

      return {
        title: cat,
        subtitle: categoryGuidance[cat] || 'Custom spending category.',
        stats: [
          { label: 'Direct spending', value: formatUSD(detail?.directAmount ?? 0) },
          { label: 'Share of direct', value: `${(detail?.percentOfDirect ?? 0).toFixed(1)}%` },
          { label: 'Transactions', value: String(matchingTx.length) },
          {
            label:
              (detail?.debtAmount ?? 0) > 0
                ? 'Card/loan pmts'
                : (detail?.transferAmount ?? 0) > 0
                ? 'Transfers'
                : 'Deposits',
            value: formatUSD(
              (detail?.debtAmount ?? 0) > 0
                ? detail?.debtAmount ?? 0
                : (detail?.transferAmount ?? 0) > 0
                ? detail?.transferAmount ?? 0
                : detail?.depositAmount ?? 0
            ),
          },
        ],
        transactions: matchingTx.slice(0, 10),
        filterCategory: cat,
      };
    }

    if (target.kind === 'insight') {
      const cat = target.category;
      const matchingTx = cat
        ? filteredTx
            .filter((t) => getEffectiveCategory(t, overrides) === cat)
            .sort((a, b) => Math.abs(toNum(b.deduct)) - Math.abs(toNum(a.deduct)))
        : [];
      return {
        title: target.title,
        subtitle: target.detail,
        stats: [
          { label: 'Direct spending', value: formatUSD(summary.directSpending) },
          { label: 'Largest category', value: summary.categoryBreakdown[0]?.category || '—' },
        ],
        transactions: matchingTx.slice(0, 8),
        filterCategory: cat,
      };
    }

    if (target.kind === 'card-metric') {
      const cardMetricMap = {
        count: {
          title: 'Cards with a balance',
          subtitle: `Count of Credit Card and Merchant Card accounts in ${month} with a recorded balance greater than $0 (hidden cards included).`,
          value: String(cardProgress.cardsWithBalance),
        },
        balance: {
          title: 'Recorded balance',
          subtitle: `Combined Current Balance across all Credit Card and Merchant Card accounts in ${month}.`,
          value: formatUSD(cardProgress.recordedBalance),
        },
        change: {
          title: `Change from ${prevMonthYM}`,
          subtitle: `Net balance change across tracked credit/merchant cards between ${prevMonthYM} (${formatUSD(cardProgress.previousTotalBalance)}) and ${month} (${formatUSD(cardProgress.recordedBalance)}).`,
          value: formatUSD(cardProgress.changeFromPrevious),
        },
        diff: {
          title: 'Admin bill Diff',
          subtitle: `Sum of (Cur Bal − Prev Bal) across visible Admin Monthly Bills for ${month}.`,
          value: formatUSD(cardProgress.adminBillDiff),
        },
      };
      const cm = cardMetricMap[target.metric];
      return {
        title: cm.title,
        subtitle: cm.subtitle,
        stats: [
          { label: cm.title, value: cm.value },
          { label: 'Cards tracked', value: String(cardProgress.rows.length) },
        ],
        transactions: [],
        filterCategory: undefined,
      };
    }

    const metricMap = {
      direct: {
        title: 'Direct spending',
        subtitle:
          'Sum of checking outflows classified as direct purchases (excluding credit-card/loan payments, own-account transfers, and deposits).',
        tx: filteredTx.filter((t) => Math.abs(toNum(t.deduct)) > 0 && getEffectiveKind(t, getEffectiveCategory(t, overrides)) === 'spending'),
      },
      debt: {
        title: 'Card and loan payments',
        subtitle:
          'Checking outflows paying down credit cards and loans. Excluded from direct spending to prevent double-counting card charges.',
        tx: filteredTx.filter((t) => Math.abs(toNum(t.deduct)) > 0 && getEffectiveKind(t, getEffectiveCategory(t, overrides)) === 'debt'),
      },
      transfer: {
        title: 'Own-account transfers',
        subtitle: 'Internal transfers between your checking and savings accounts. Excluded from direct spending.',
        tx: filteredTx.filter((t) => Math.abs(toNum(t.deduct)) > 0 && getEffectiveKind(t, getEffectiveCategory(t, overrides)) === 'transfer'),
      },
      outflow: {
        title: 'Bank outflow shown',
        subtitle: 'Total checking deductions shown in this view (Direct spending + Card/loan payments + Own-account transfers).',
        tx: filteredTx.filter((t) => Math.abs(toNum(t.deduct)) > 0),
      },
      deposits: {
        title: 'Deposits',
        subtitle: 'Incoming bank deposits (such as Social Security and transfers in). Excluded from direct spending.',
        tx: filteredTx.filter((t) => toNum(t.deposit) > 0),
      },
      target: {
        title: 'Monthly direct-spending target',
        subtitle:
          'Optional monthly cap for direct checking spending. Saved locally in your browser so you can track remaining room each month.',
        tx: [],
      },
    };
    const cfg = metricMap[target.metric];
    const sorted = [...cfg.tx].sort(
      (a, b) => Math.abs(toNum(b.deduct) || toNum(b.deposit)) - Math.abs(toNum(a.deduct) || toNum(a.deposit))
    );
    return {
      title: cfg.title,
      subtitle: cfg.subtitle,
      stats: [
        { label: 'Matching rows', value: String(sorted.length) },
        {
          label: 'Total',
          value: formatUSD(
            target.metric === 'direct'
              ? summary.directSpending
              : target.metric === 'debt'
              ? summary.debtPayments
              : target.metric === 'transfer'
              ? summary.ownAccountTransfers
              : target.metric === 'outflow'
              ? summary.totalBankOutflow
              : target.metric === 'deposits'
              ? summary.totalDeposits
              : directTargetAmount ?? 0
          ),
        },
      ],
      transactions: sorted.slice(0, 10),
      filterCategory: undefined,
    };
  };

  const infoModalContent = useMemo(
    () => buildInfoContent(infoDetail),
    [cardProgress, directTargetAmount, filteredTx, infoDetail, month, overrides, prevMonthYM, summary]
  );

  const hoverTipContent = useMemo(
    () => (hoverTip ? buildInfoContent(hoverTip.target) : null),
    [cardProgress, directTargetAmount, filteredTx, hoverTip, month, overrides, prevMonthYM, summary]
  );

  const renderInfoButton = (target: InfoTarget, label: string, extraClass = '') => (
    <button
      type="button"
      aria-label={label}
      onMouseEnter={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        setHoverTip({ target, x: rect.left + rect.width / 2, yTop: rect.top, yBottom: rect.bottom });
      }}
      onMouseLeave={() => setHoverTip(null)}
      onFocus={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        setHoverTip({ target, x: rect.left + rect.width / 2, yTop: rect.top, yBottom: rect.bottom });
      }}
      onBlur={() => setHoverTip(null)}
      onClick={() => {
        setHoverTip(null);
        setInfoDetail(target);
      }}
      className={`rounded-full p-0.5 text-[#6b675e] hover:bg-[#edeae2] hover:text-[#1f7a4c] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-teal-300 ${extraClass}`}
    >
      <Info className="h-3.5 w-3.5" />
    </button>
  );

  const renderCreditCardProgressContent = (inPopout = false) => (
    <div className="space-y-3 rounded-2xl border border-[#e3dfd4] bg-[#faf8f4] p-4 dark:border-slate-800 dark:bg-slate-900/60">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#1a1917] dark:text-slate-100">Credit-card progress</h3>
          <p className="text-xs text-[#6b675e] dark:text-slate-400">
            Saved Admin bill months, separate from Wells Fargo transactions
          </p>
        </div>
        {!inPopout && (
          <button
            type="button"
            onClick={() => setCardPopout(true)}
            className="touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#efece4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            Pop Out
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] px-3 py-2 dark:border-slate-800 dark:bg-slate-800/50">
          <div className="flex items-center gap-1 text-[11px] font-medium text-[#5c5953] dark:text-slate-300">
            <span>Cards with a balance</span>
            {renderInfoButton({ kind: 'card-metric', metric: 'count' }, 'Cards with a balance info')}
          </div>
          <div className="mt-0.5 text-base font-bold tabular-nums">{cardProgress.cardsWithBalance}</div>
        </div>

        <div className="rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] px-3 py-2 dark:border-slate-800 dark:bg-slate-800/50">
          <div className="flex items-center gap-1 text-[11px] font-medium text-[#5c5953] dark:text-slate-300">
            <span>Recorded balance</span>
            {renderInfoButton({ kind: 'card-metric', metric: 'balance' }, 'Recorded balance info')}
          </div>
          <div className="mt-0.5 text-base font-bold tabular-nums">{formatUSD(cardProgress.recordedBalance)}</div>
        </div>

        <div className="rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] px-3 py-2 dark:border-slate-800 dark:bg-slate-800/50">
          <div className="flex items-center gap-1 text-[11px] font-medium text-[#5c5953] dark:text-slate-300">
            <span>Change from {prevMonthYM}</span>
            {renderInfoButton({ kind: 'card-metric', metric: 'change' }, `Change from ${prevMonthYM} info`)}
          </div>
          <div
            className={`mt-0.5 text-base font-bold tabular-nums ${
              cardProgress.changeFromPrevious < 0
                ? 'text-emerald-700 dark:text-emerald-300'
                : cardProgress.changeFromPrevious > 0
                ? 'text-rose-600 dark:text-rose-400'
                : ''
            }`}
          >
            {formatUSD(cardProgress.changeFromPrevious)}
          </div>
        </div>

        <div className="rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] px-3 py-2 dark:border-slate-800 dark:bg-slate-800/50">
          <div className="flex items-center gap-1 text-[11px] font-medium text-[#5c5953] dark:text-slate-300">
            <span>Admin bill Diff</span>
            {renderInfoButton({ kind: 'card-metric', metric: 'diff' }, 'Admin bill Diff info')}
          </div>
          <div
            className={`mt-0.5 text-base font-bold tabular-nums ${
              cardProgress.adminBillDiff < 0
                ? 'text-emerald-700 dark:text-emerald-300'
                : cardProgress.adminBillDiff > 0
                ? 'text-rose-600 dark:text-rose-400'
                : ''
            }`}
          >
            {formatUSD(cardProgress.adminBillDiff)}
          </div>
        </div>
      </div>

      <p className="text-[11px] text-[#6b675e] dark:text-slate-400">
        Payments in Wells Fargo are cash outflows; the bill balance change also reflects charges, interest, and credits.
        Hidden cards remain in these totals. A missing card record is not proof of payoff.
      </p>

      <div className="overflow-x-auto rounded-xl border border-[#dcd8ce] dark:border-slate-800">
        <table className="spreadsheet-table w-full text-left text-xs">
          <thead className="bg-[#edeae2] text-[#4a463f] dark:bg-slate-800 dark:text-slate-200">
            <tr>
              {(
                [
                  ['name', 'Card', 'p-2.5'],
                  ['prevBalance', prevMonthYM, 'p-2.5 text-right'],
                  ['curBalance', month, 'p-2.5 text-right'],
                  ['change', 'Change', 'p-2.5 text-right'],
                  ['status', 'Status', 'p-2.5'],
                ] as const
              ).map(([k, lbl, cls]) => (
                <th
                  key={k}
                  onClick={() => setCardSort((s) => nextSortState(s, k, k === 'name' || k === 'status' ? 'asc' : 'desc'))}
                  aria-sort={cardSort.key === k ? (cardSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                  title="Click to sort ascending / descending"
                  className={`${cls} cursor-pointer select-none hover:text-[#1f7a4c] dark:hover:text-teal-300`}
                >
                  {lbl}
                  {sortArrow(cardSort, k)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#e3dfd4] tabular-nums dark:divide-slate-800">
            {sortByColumn(cardProgress.rows, cardSort, (r, k) => r[k]).map((r) => (
              <tr key={r.key} className="hover:bg-[#efece4] dark:hover:bg-slate-800/40">
                <td className="p-2.5 font-semibold">
                  {r.name}
                  {r.hidden && (
                    <span className="ml-1.5 rounded bg-[#edeae2] px-1.5 py-0.5 text-[10px] font-medium text-[#6b675e] dark:bg-slate-800 dark:text-slate-400">
                      Hidden
                    </span>
                  )}
                </td>
                <td className="p-2.5 text-right">{formatUSD(r.prevBalance)}</td>
                <td className="p-2.5 text-right font-semibold">{formatUSD(r.curBalance)}</td>
                <td
                  className={`p-2.5 text-right font-semibold ${
                    r.change < 0
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : r.change > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-[#6b675e]'
                  }`}
                >
                  {formatUSD(r.change)}
                </td>
                <td className="p-2.5 text-[#5c5953] dark:text-slate-300">{r.status}</td>
              </tr>
            ))}
            {cardProgress.rows.length === 0 && (
              <tr>
                <td colSpan={5} className="p-6 text-center text-[#6b675e]">
                  No credit card records found for {month}.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  const handleOverrideCategory = async (tx: BankTransaction, newCat: string) => {
    if (!tx.id) return;
    const nextKind = getEffectiveKind(tx, newCat);
    setOverrides((prev) => ({ ...prev, [tx.id!]: newCat }));
    setTransactions((prev) => prev.map((r) => (r.id === tx.id ? { ...r, category: newCat, kind: nextKind } : r)));
    try {
      await saveSpendingOverride(tx.id, newCat, nextKind);
      pushToast({ tone: 'success', title: 'Category updated', detail: `${tx.description.slice(0, 32)} → ${newCat}` });
    } catch (err) {
      pushToast({ tone: 'error', title: 'Failed to save category', detail: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    try {
      const res = await addSpendingCategory(trimmed);
      setCategories(res.categories);
      setNewCategoryName('');
      pushToast({ tone: 'success', title: 'Added custom category', detail: trimmed });
    } catch (err) {
      pushToast({ tone: 'error', title: 'Failed to add category', detail: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleCreateAndAssignRowCategory = async (tx: BankTransaction) => {
    const trimmed = inlineRowCategoryName.trim();
    if (!trimmed) return;
    try {
      const res = await addSpendingCategory(trimmed);
      setCategories(res.categories);
      await handleOverrideCategory(tx, trimmed);
      setAddingCatForTxId(null);
      setInlineRowCategoryName('');
    } catch (err) {
      pushToast({ tone: 'error', title: 'Failed to create category', detail: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleSavePlan = async () => {
    try {
      await saveSpendingPlan(month, planItems);
      pushToast({ tone: 'success', title: `Saved Irregular Spending plan for ${month}` });
    } catch (err) {
      pushToast({ tone: 'error', title: 'Plan save failed', detail: err instanceof Error ? err.message : String(err) });
    }
  };

  const fileToBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(reader.error || new Error('Failed to read selected file.'));
      reader.readAsDataURL(file);
    });

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingKind('csv');
    setImportStatus({
      state: 'uploading',
      title: `Uploading ${file.name}...`,
      detail: 'Validating approved checking CSV transactions and checking for duplicates.',
    });
    try {
      const csvText = await file.text();
      const res = await importCheckingCsv(csvText, file.name);
      const isDup = res.status === 'already_processed';
      const hasWarnings = Boolean(res.warnings && res.warnings.length > 0);
      const title = hasWarnings
        ? `Checking CSV imported (${res.warnings!.length} date-order warning${res.warnings!.length > 1 ? 's' : ''})`
        : isDup
        ? 'Checking CSV already processed'
        : 'Checking CSV import complete';
      const detail =
        res.message ||
        `${res.insertedCount} new posted rows added (${res.retainedCount} total retained${res.latestDate ? `, latest ${res.latestDate}` : ''}).`;
      setImportStatus({
        state: hasWarnings ? 'warning' : isDup ? 'info' : 'success',
        title,
        detail,
        warnings: res.warnings,
      });
      pushToast({ tone: isDup ? 'info' : 'success', title, detail });
      setRecentImportSource(res.sourceFilename || file.name);
      setActiveTab('spending');
      setSearch('');
      setCatFilter('ALL');
      setDescFilter('ALL');
      const targetMonth = res.latestDate && scope === 'month' ? res.latestDate.slice(0, 7) : month;
      if (targetMonth !== month) setMonth(targetMonth);
      await loadData(targetMonth, scope);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setImportStatus({ state: 'error', title: 'Checking CSV import failed', detail: msg });
      pushToast({ tone: 'error', title: 'Checking CSV import failed', detail: msg });
    } finally {
      setImportingKind(null);
      e.target.value = '';
    }
  };

  const handleXlsxUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingKind('xlsx');
    setImportStatus({
      state: 'uploading',
      title: `Importing ${file.name}...`,
      detail: 'Reading Excel workbook, matching Wells Fargo rows, and preserving category overrides.',
    });
    try {
      const base64 = await fileToBase64(file);
      const res = await importBudgetWorkbook(base64, file.name);
      const isDup = res.status === 'already_processed';
      const hasWarnings = Boolean(res.warnings && res.warnings.length > 0);
      const title = hasWarnings
        ? `Budget workbook imported (${res.warnings!.length} date-order warning${res.warnings!.length > 1 ? 's' : ''})`
        : isDup
        ? 'Workbook already up to date'
        : 'Budget workbook imported';
      const detail =
        res.message ||
        `${res.insertedCount} new rows uploaded (${res.updatedCount ?? 0} existing matched, ${res.retainedCount} total${res.latestDate ? `, latest ${res.latestDate}` : ''}).`;
      setImportStatus({
        state: hasWarnings ? 'warning' : isDup ? 'info' : 'success',
        title,
        detail,
        warnings: res.warnings,
      });
      pushToast({ tone: isDup ? 'info' : 'success', title, detail });
      setRecentImportSource(res.sourceFilename || file.name);
      setActiveTab('spending');
      setSearch('');
      setCatFilter('ALL');
      setDescFilter('ALL');
      const targetMonth = res.latestDate && scope === 'month' ? res.latestDate.slice(0, 7) : month;
      if (targetMonth !== month) setMonth(targetMonth);
      await loadData(targetMonth, scope);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setImportStatus({ state: 'error', title: 'Spreadsheet import failed', detail: msg });
      pushToast({ tone: 'error', title: 'Workbook import failed', detail: msg });
    } finally {
      setImportingKind(null);
      e.target.value = '';
    }
  };

  const handleScanAnomalies = async () => {
    setScanningAnomalies(true);
    setAnomalyFilter('all');
    setShowBalanceAnomalies(false);
    try {
      let baselineTx = transactions;
      if (scope === 'month') {
        const res = await fetchSpendingData(month, '12m').catch(() => null);
        if (res?.transactions && res.transactions.length > 0) {
          baselineTx = res.transactions;
        }
      }
      const targetTx = filteredTx.length > 0 ? filteredTx : transactions;
      const report = analyzeSpendingAnomalies(targetTx, baselineTx, overrides);
      setAnomalyReport(report);
      if (report.counts.total === 0) {
        pushToast({
          tone: 'success',
          title: 'Scan complete — no anomalies found',
          detail: `Scanned ${report.scannedCount} transactions against ${report.baselineCount} baseline rows.`,
        });
      }
    } finally {
      setScanningAnomalies(false);
    }
  };

  const handleExportCsv = () => {
    const headers = ['Date', 'Description', 'Deposit', 'Deduct', 'Balance', 'Category', 'Kind'];
    const lines = [
      headers.map(escapeCSVCell).join(','),
      ...filteredTx.map((t) =>
        [
          t.date,
          t.description,
          t.deposit ?? '',
          t.deduct ?? '',
          t.balance ?? '',
          getEffectiveCategory(t, overrides),
          getEffectiveKind(t, getEffectiveCategory(t, overrides)),
        ]
          .map(escapeCSVCell)
          .join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `wells-fargo-spending-${month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Spending & Wells Fargo Transactions — ${formatMonthLabel(month)}`}
      subtitle={`Source: Spending Data/Budget-New.xlsx & CheckingTransactions.xlsx · ${lastImport ? `Last import: ${formatDateTimeNY(lastImport.finished_at)}` : 'Synced from live export'}`}
      size="full"
      allowPopout
    >
      <div className="space-y-4">
        {/* Top Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMonth((m) => addMonthsYM(m, -1))}
              className="touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Prev
            </button>
            <span className="px-2 text-sm font-bold">{formatMonthLabel(month)}</span>
            <button
              type="button"
              onClick={() => setMonth((m) => addMonthsYM(m, 1))}
              className="touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
            >
              Next
              <ArrowRight className="h-3.5 w-3.5" />
            </button>

            <div className="ml-2 flex rounded-xl bg-[#edeae2] p-1 dark:bg-slate-800">
              {([
                { id: 'month', label: 'Selected Month' },
                { id: '12m', label: '12 Months' },
                { id: 'all', label: 'All' },
              ] as const).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setScope(s.id)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                    scope === s.id ? 'bg-[#1f7a4c] text-white' : 'text-[#5c5953] dark:text-slate-300'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={scanningAnomalies || loading || transactions.length === 0}
              onClick={handleScanAnomalies}
              title="Scan Wells Fargo transactions for unusual spending, duplicates, negative balances, and fees"
              className="touch-target ml-1 inline-flex items-center gap-1.5 rounded-xl border border-amber-500/45 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-500/25 disabled:opacity-50 dark:border-amber-500/40 dark:text-amber-200"
            >
              {scanningAnomalies ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-500" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5 text-amber-600 dark:text-amber-300" />
              )}
              {scanningAnomalies ? 'Scanning...' : 'Scan Anomalies'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => loadData(month, scope)}
              className="touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <input
              ref={xlsxInputRef}
              type="file"
              accept=".xlsx,.xls"
              disabled={importingKind !== null}
              onChange={handleXlsxUpload}
              className="sr-only"
            />
            <button
              type="button"
              disabled={importingKind !== null}
              onClick={() => {
                if (xlsxInputRef.current) xlsxInputRef.current.value = '';
                xlsxInputRef.current?.click();
              }}
              className={`touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800 ${
                importingKind ? 'cursor-wait opacity-60' : ''
              }`}
            >
              {importingKind === 'xlsx' ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-emerald-600" />
              ) : (
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
              )}
              {importingKind === 'xlsx' ? 'Importing (.xlsx)...' : 'Import Budget (.xlsx)'}
            </button>

            <input
              ref={csvInputRef}
              type="file"
              accept=".csv"
              disabled={importingKind !== null}
              onChange={handleCsvUpload}
              className="sr-only"
            />
            <button
              type="button"
              disabled={importingKind !== null}
              onClick={() => {
                if (csvInputRef.current) csvInputRef.current.value = '';
                csvInputRef.current?.click();
              }}
              className={`touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800 ${
                importingKind ? 'cursor-wait opacity-60' : ''
              }`}
            >
              {importingKind === 'csv' ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-[#1f7a4c]" />
              ) : (
                <Upload className="h-3.5 w-3.5 text-[#1f7a4c]" />
              )}
              {importingKind === 'csv' ? 'Importing CSV...' : 'Import Checking CSV'}
            </button>
            <button
              type="button"
              onClick={() => setShowIrregular((s) => !s)}
              className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-teal-700 dark:hover:bg-[#1f7a4c]"
            >
              <CalendarClock className="h-3.5 w-3.5" />
              Irregular Spending ({planItems.length})
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
          </div>
        </div>

        {/* Always-Visible Import Progress & Outcome Status Bar */}
        {(() => {
          const lastHasWarning =
            lastImport?.status !== 'failed' &&
            /date warning|out of chronological order|days older than row below|check for a month\/year typo/i.test(
              String(lastImport?.message || '')
            );
          const activeBanner = importStatus || (
            lastImport
              ? {
                  state: (lastImport.status === 'failed' ? 'error' : lastHasWarning ? 'warning' : 'info') as
                    | 'error'
                    | 'warning'
                    | 'info',
                  title:
                    lastImport.status === 'failed'
                      ? 'Last Import Attempt Failed'
                      : lastHasWarning
                      ? `Last Import Had Date-Order Warning (${formatDateTimeNY(lastImport.finished_at)})`
                      : `Last Import Outcome (${formatDateTimeNY(lastImport.finished_at)})`,
                  detail: lastImport.message || `${lastImport.record_count ?? 0} rows processed`,
                  warnings: undefined,
                }
              : {
                  state: 'info' as const,
                  title: 'Ready for Import',
                  detail: 'Choose Import Budget (.xlsx) or Import Checking CSV above — status and uploaded rows appear here immediately.',
                  warnings: undefined,
                }
          );

          return (
            <div
              role="status"
              className={`flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2 text-xs ${
                activeBanner.state === 'error'
                  ? 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
                  : activeBanner.state === 'warning'
                  ? 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-700/80 dark:bg-amber-950/50 dark:text-amber-200'
                  : activeBanner.state === 'success'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                  : activeBanner.state === 'uploading'
                  ? 'border-cyan-300 bg-cyan-50 text-cyan-900 dark:border-cyan-800 dark:bg-cyan-950/40 dark:text-cyan-200'
                  : 'border-[#dcd8ce] bg-[#efece4] text-[#4a463f] dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200'
              }`}
            >
              <div className="flex items-start gap-2">
                {activeBanner.state === 'uploading' ? (
                  <RefreshCw className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-cyan-600 dark:text-cyan-300" />
                ) : activeBanner.state === 'warning' ? (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                ) : activeBanner.state === 'success' ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#1f7a4c] dark:text-teal-400" />
                )}
                <div>
                  <div className="font-bold">{activeBanner.title}</div>
                  <div className="mt-0.5 opacity-90">{activeBanner.detail}</div>
                  {activeBanner.warnings && activeBanner.warnings.length > 0 && (
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 font-medium">
                      {activeBanner.warnings.map((w, idx) => (
                        <li key={`${w.sheetRow}-${idx}`}>{w.reason}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
              {importStatus && importStatus.state !== 'uploading' && (
                <button
                  type="button"
                  onClick={() => setImportStatus(null)}
                  aria-label="Dismiss import status"
                  className="rounded p-0.5 opacity-70 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })()}

        {/* Sub-tabs: Spending & Categorization vs Credit-card progress */}
        <div className="flex flex-wrap gap-2 border-b border-[#e3dfd4] pb-2.5 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setActiveTab('spending')}
            className={`touch-target rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'spending'
                ? 'bg-[#1f7a4c] text-white'
                : 'bg-[#edeae2] text-[#4a463f] hover:bg-[#e3dfd4] dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            Spending &amp; Categorization
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('cards')}
            className={`touch-target inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'cards'
                ? 'bg-[#1f7a4c] text-white'
                : 'bg-[#edeae2] text-[#4a463f] hover:bg-[#e3dfd4] dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            <CreditCard className="h-3.5 w-3.5" />
            Credit-card progress ({cardProgress.cardsWithBalance})
          </button>
        </div>

        {activeTab === 'cards' ? (
          renderCreditCardProgressContent(false)
        ) : (
          <>
        {/* Search Wells Fargo history */}
        <div className="rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#1a1917] dark:text-slate-100">Search Wells Fargo history</h3>
              <p className="text-[11px] text-[#6b675e] dark:text-slate-400">
                {scope === 'month'
                  ? `${formatMonthLabel(month)} · newest first`
                  : scope === '12m'
                  ? 'Latest 12 months · newest first'
                  : 'All saved history · newest first'}
              </p>
            </div>
            {(search || catFilter !== 'ALL' || descFilter !== 'ALL') && (
              <span className="text-[11px] font-medium text-[#1f7a4c] dark:text-teal-400">
                Showing {filteredTx.length} of {transactions.length} transactions
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="wf-history-search" className="text-xs font-semibold text-[#4a463f] dark:text-slate-300">
              Bank description
            </label>
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                id="wf-history-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Example: Zelle & Theo (or Best Buy | Exxon)"
                className="w-full rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] py-1.5 pl-8 pr-3 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
            <button
              type="button"
              onClick={() => loadData(month, scope)}
              className="touch-target rounded-xl bg-[#1f7a4c] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b]"
            >
              Search
            </button>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setCatFilter('ALL');
                setDescFilter('ALL');
              }}
              className="touch-target rounded-xl border border-[#dcd8ce] bg-[#efece4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800"
            >
              Clear
            </button>
          </div>
        </div>

        {/* Section 8 Separate Totals Cards */}
        <div className="space-y-1.5">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <div className="rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 dark:border-slate-800 dark:bg-slate-800/50">
              <div className="flex items-center gap-1 text-[11px] font-medium text-[#5c5953] dark:text-slate-300">
                <span>Direct spending</span>
                {renderInfoButton({ kind: 'metric', metric: 'direct' }, 'Direct spending info')}
              </div>
              <div className="mt-0.5 text-base font-bold tabular-nums">{formatUSD(summary.directSpending)}</div>
            </div>

            <div className="rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 dark:border-slate-800 dark:bg-slate-800/50">
              <div className="flex items-center gap-1 text-[11px] font-medium text-[#5c5953] dark:text-slate-300">
                <span>Card and loan payments</span>
                {renderInfoButton({ kind: 'metric', metric: 'debt' }, 'Card and loan payments info')}
              </div>
              <div className="mt-0.5 text-base font-bold tabular-nums">{formatUSD(summary.debtPayments)}</div>
            </div>

            <div className="rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 dark:border-slate-800 dark:bg-slate-800/50">
              <div className="flex items-center gap-1 text-[11px] font-medium text-[#5c5953] dark:text-slate-300">
                <span>Own-account transfers</span>
                {renderInfoButton({ kind: 'metric', metric: 'transfer' }, 'Own-account transfers info')}
              </div>
              <div className="mt-0.5 text-base font-bold tabular-nums">{formatUSD(summary.ownAccountTransfers)}</div>
            </div>

            <div className="rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 dark:border-slate-800 dark:bg-slate-800/50">
              <div className="flex items-center gap-1 text-[11px] font-medium text-[#5c5953] dark:text-slate-300">
                <span>Bank outflow shown</span>
                {renderInfoButton({ kind: 'metric', metric: 'outflow' }, 'Bank outflow shown info')}
              </div>
              <div className="mt-0.5 text-base font-bold tabular-nums">{formatUSD(summary.totalBankOutflow)}</div>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 dark:border-emerald-900 dark:bg-emerald-950/30">
              <div className="flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <span>Deposits</span>
                {renderInfoButton({ kind: 'metric', metric: 'deposits' }, 'Deposits info', '!text-emerald-700 hover:!bg-emerald-100 dark:!text-emerald-300 dark:hover:!bg-emerald-900/60')}
              </div>
              <div className="mt-0.5 text-base font-bold tabular-nums text-emerald-800 dark:text-emerald-200">
                {formatUSD(summary.totalDeposits)}
              </div>
            </div>
          </div>
          <p className="text-[11px] text-[#6b675e] dark:text-slate-400">
            Direct spending excludes card payments and transfers to avoid treating them as new purchases. Purchases made directly on credit cards are not in this Wells Fargo sheet, so this is not a complete household-spending total.
          </p>
        </div>

        {/* Irregular Spending Month-Specific Planner */}
        {showIrregular && (
          <div className="space-y-3 rounded-2xl border border-[#dcd8ce] bg-[#efece4] p-4 dark:border-slate-700 dark:bg-slate-800/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold">Irregular Spending Plan — {formatMonthLabel(month)}</h3>
                <p className="text-xs text-[#6b675e]">
                  Month-specific planned expenses. Bank direct spending is shown separately and never added automatically.
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPlanItems((p) => [...p, { name: '', amount: 0 }])}
                  className="touch-target inline-flex items-center gap-1 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold dark:border-slate-600 dark:bg-slate-900"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Item
                </button>
                <button
                  type="button"
                  onClick={handleSavePlan}
                  className="touch-target rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b]"
                >
                  Save Plan
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {planItems.map((it, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    value={it.name}
                    onChange={(e) =>
                      setPlanItems((prev) => prev.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)))
                    }
                    placeholder="Expense description..."
                    className="flex-1 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={it.amount}
                    onChange={(e) =>
                      setPlanItems((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, amount: Number(e.target.value) } : r))
                      )
                    }
                    className="w-28 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-right text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900"
                  />
                  <button
                    type="button"
                    onClick={() => setPendingDeletePlanIdx(idx)}
                    className="rounded p-1.5 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                    title="Remove planned item (requires confirmation)"
                    aria-label="Remove planned item"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2 border-t border-[#e3dfd4] pt-3 text-xs sm:grid-cols-4 dark:border-slate-700">
              <div>
                Planned Total: <strong className="tabular-nums">{formatUSD(planSummary.plannedTotal)}</strong>
              </div>
              <div>
                Admin MBF: <strong className="tabular-nums">{formatUSD(planSummary.monthlyBudgetFund)}</strong>
              </div>
              <div>
                Budget After Planned:{' '}
                <strong className={`tabular-nums ${planSummary.budgetAfterPlanned < 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
                  {formatUSD(planSummary.budgetAfterPlanned)}
                </strong>
              </div>
              <div>
                Bank Direct Spending to Date:{' '}
                <strong className="tabular-nums">{formatUSD(planSummary.bankDirectSpendingToDate)}</strong>
              </div>
            </div>
          </div>
        )}

        {/* Two-column Categorization & Ways to Reduce Spending */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* Left: Where the direct spending went */}
          <div className="rounded-2xl border border-[#e3dfd4] bg-[#faf8f4] p-4 lg:col-span-6 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#1a1917] dark:text-slate-100">
                Where the direct spending went
              </h3>
              <form onSubmit={handleAddCategory} className="flex items-center gap-1.5">
                <input
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="New custom category..."
                  className="w-36 rounded-lg border border-[#dcd8ce] bg-[#f6f4ef] px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-[#1f7a4c] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#17613b]"
                >
                  + Add
                </button>
              </form>
            </div>

            {(catFilter !== 'ALL' || descFilter !== 'ALL' || search.trim() !== '') && (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-900 dark:text-amber-200">
                <span>
                  Filtered view active
                  {catFilter !== 'ALL' ? ` · Category: ${catFilter}` : ''}
                  {descFilter !== 'ALL' ? ` · Merchant filtered` : ''}
                  {search.trim() ? ` · Search: "${search.trim()}"` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCatFilter('ALL');
                    setDescFilter('ALL');
                    setSearch('');
                  }}
                  className="font-bold underline hover:text-amber-700 dark:hover:text-white"
                >
                  Clear filter
                </button>
              </div>
            )}

            <div className="space-y-2.5">
              {summary.categoryBreakdown.length === 0 ? (
                <div className="space-y-2 rounded-lg border border-dashed border-[#dcd8ce] p-3 text-center text-xs text-[#6b675e] dark:border-slate-700 dark:text-slate-300">
                  <div>
                    {transactions.length === 0
                      ? `No bank transactions loaded for ${formatMonthLabel(month)}.`
                      : 'No direct spending transactions match the current filter.'}
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {scope === 'month' && transactions.length === 0 && (
                      <button
                        type="button"
                        onClick={() => setScope('12m')}
                        className="rounded-lg border border-[#dcd8ce] bg-[#efece4] px-2.5 py-1 text-[11px] font-semibold text-[#1a1917] hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        Show 12 Months
                      </button>
                    )}
                    {(catFilter !== 'ALL' || descFilter !== 'ALL' || search.trim() !== '') && (
                      <button
                        type="button"
                        onClick={() => {
                          setCatFilter('ALL');
                          setDescFilter('ALL');
                          setSearch('');
                        }}
                        className="rounded-lg bg-[#1f7a4c] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#17613b]"
                      >
                        Reset Filter
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                summary.categoryBreakdown.map((c) => {
                  const isActiveFilter = catFilter === c.category;
                  return (
                    <div key={c.category} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex min-w-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setCatFilter(isActiveFilter ? 'ALL' : c.category)}
                            className={`truncate text-left font-medium transition hover:text-[#1f7a4c] ${
                              isActiveFilter ? 'font-bold text-[#1f7a4c] underline dark:text-emerald-400' : ''
                            }`}
                          >
                            {c.category}
                          </button>
                          {renderInfoButton({ kind: 'category', category: c.category }, `Details for ${c.category}`, 'shrink-0')}
                        </div>
                        <span className="shrink-0 font-bold tabular-nums">{formatUSD(c.amount)}</span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[#e3dfd4] dark:bg-slate-800">
                        <div
                          className="h-full rounded-full bg-[#0f766e] transition-all dark:bg-teal-500"
                          style={{ width: `${Math.max(2, c.percent)}%` }}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {summary.zeroSpendingCategories.length > 0 && (
              <div className="mt-4 border-t border-[#e3dfd4] pt-3 dark:border-slate-800">
                <div className="mb-2 text-[11px] font-bold text-[#5c5953] dark:text-slate-300">
                  Other saved categories
                </div>
                <div className="space-y-2">
                  {summary.zeroSpendingCategories.map((cat) => {
                    const d = summary.categoryDetails[cat];
                    const subtext =
                      d && d.depositAmount > 0
                        ? `${formatUSD(d.depositAmount)} deposited; excluded from direct spending`
                        : d && d.debtAmount > 0
                        ? `${formatUSD(d.debtAmount)} in card/loan payments; excluded from direct spending`
                        : d && d.transferAmount > 0
                        ? `${formatUSD(d.transferAmount)} in own-account transfers; excluded from direct spending`
                        : scope === 'month'
                        ? 'No direct spending in this month'
                        : 'No direct spending in selection';
                    return (
                      <div key={cat} className="flex items-start justify-between gap-2 text-xs">
                        <div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setCatFilter(catFilter === cat ? 'ALL' : cat)}
                              className="font-medium hover:text-[#1f7a4c]"
                            >
                              {cat}
                            </button>
                            {renderInfoButton({ kind: 'category', category: cat }, `Details for ${cat}`)}
                          </div>
                          <div className="text-[11px] text-[#6b675e] dark:text-slate-400">{subtext}</div>
                        </div>
                        <span className="font-bold tabular-nums text-[#4a463f] dark:text-slate-200">$0.00</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Right: Ways to reduce spending */}
          <div className="flex flex-col justify-between rounded-2xl border border-[#e3dfd4] bg-[#faf8f4] p-4 lg:col-span-6 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="space-y-3">
              <h3 className="text-sm font-bold text-[#1a1917] dark:text-slate-100">Ways to reduce spending</h3>

              <ul className="list-disc space-y-2.5 pl-4 text-xs leading-relaxed text-[#2c2a27] dark:text-slate-200">
                {summary.categoryBreakdown[0] && (
                  <li>
                    Largest direct-spending category:{' '}
                    <strong>{summary.categoryBreakdown[0].category}</strong> (
                    {formatUSD(summary.categoryBreakdown[0].amount)}). Review its largest transactions first.{' '}
                    {renderInfoButton(
                      {
                        kind: 'insight',
                        title: `Largest Category: ${summary.categoryBreakdown[0].category}`,
                        detail: `Accounts for ${summary.categoryBreakdown[0].percent.toFixed(1)}% of direct spending (${summary.categoryBreakdown[0].count} transactions).`,
                        category: summary.categoryBreakdown[0].category,
                      },
                      'Largest category details',
                      'inline-flex align-middle'
                    )}
                  </li>
                )}

                <li>
                  A 10% reduction across dining, shopping, and subscriptions would free about{' '}
                  <strong>{formatUSD(discretionarySummary.tenPercent)}</strong> at this pace. Check which purchases can
                  realistically change.{' '}
                  {renderInfoButton(
                    {
                      kind: 'insight',
                      title: 'Discretionary 10% Savings Opportunity',
                      detail: `Combined Dining, Shopping & home, Utilities & subscriptions, and Subscription total is ${formatUSD(discretionarySummary.total)}. Trimming 10% frees ${formatUSD(discretionarySummary.tenPercent)}.`,
                    },
                    'Discretionary savings details',
                    'inline-flex align-middle'
                  )}
                </li>

                {(summary.categoryDetails['Other / review']?.directAmount ?? 0) > 0 && (
                  <li>
                    The <strong>Other / review</strong> category has{' '}
                    <strong>{formatUSD(summary.categoryDetails['Other / review'].directAmount)}</strong>. Check these
                    descriptions before relying on category totals.{' '}
                    {renderInfoButton({ kind: 'category', category: 'Other / review' }, 'Other / review category details', 'inline-flex align-middle')}
                  </li>
                )}
              </ul>

              <div className="space-y-1.5 border-t border-[#e3dfd4] pt-3 dark:border-slate-800">
                <div className="flex items-center gap-1 text-xs font-bold text-[#1a1917] dark:text-slate-100">
                  <label htmlFor="direct-spending-target">Monthly direct-spending target</label>
                  {renderInfoButton({ kind: 'metric', metric: 'target' }, 'Monthly direct-spending target info')}
                </div>
                <input
                  id="direct-spending-target"
                  type="number"
                  step="0.01"
                  value={directTargetInput}
                  onChange={(e) => handleTargetChange(e.target.value)}
                  placeholder="Set a target (e.g. 2500)"
                  className="w-full rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-800"
                />
                {directTargetAmount === null ? (
                  <p className="text-[11px] text-[#6b675e] dark:text-slate-400">
                    Set a target to see how much room remains this month.
                  </p>
                ) : (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span
                        className={`font-semibold ${
                          directTargetAmount - summary.directSpending >= 0
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {directTargetAmount - summary.directSpending >= 0
                          ? `${formatUSD(directTargetAmount - summary.directSpending)} room remaining under ${formatUSD(directTargetAmount)} target`
                          : `${formatUSD(summary.directSpending - directTargetAmount)} over ${formatUSD(directTargetAmount)} target`}
                      </span>
                      <span className="tabular-nums text-[#6b675e]">
                        {Math.round((summary.directSpending / directTargetAmount) * 100)}%
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[#e3dfd4] dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full ${
                          summary.directSpending > directTargetAmount ? 'bg-rose-600' : 'bg-[#1f7a4c]'
                        }`}
                        style={{ width: `${Math.min(100, (summary.directSpending / directTargetAmount) * 100)}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="mt-4 pt-2">
              <a
                href="https://www.consumerfinance.gov/consumer-tools/spending-tracker/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300"
              >
                CFPB spending-tracker guidance
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>
        </div>

        {/* Wells Fargo transactions card (inline + popout grid) */}
        {(() => {
          const renderTransactionsTable = (inPopout: boolean) => (
            <div
              className={`grid-scroll overflow-auto rounded-xl border border-[#dcd8ce] dark:border-slate-800 ${
                inPopout ? 'max-h-[74vh]' : 'max-h-[58vh]'
              }`}
            >
              <table className="spreadsheet-table text-left text-xs">
                <thead className="sticky top-0 z-10">
                  <tr>
                    <th
                      onClick={() => setTxSort((s) => nextSortState(s, 'date', 'desc'))}
                      aria-sort={txSort.key === 'date' ? (txSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                      title="Click to sort Date ascending / descending"
                      className="cursor-pointer select-none whitespace-nowrap hover:text-[#1f7a4c] dark:hover:text-teal-300"
                    >
                      Date{sortArrow(txSort, 'date')}
                    </th>
                    <th className="min-w-[280px]">
                      <button
                        type="button"
                        onClick={() => setTxSort((s) => nextSortState(s, 'description', 'asc'))}
                        className="mb-1 inline-flex cursor-pointer items-center text-[11px] font-semibold hover:text-[#1f7a4c] dark:hover:text-teal-300"
                        title="Click to sort Bank description ascending / descending"
                      >
                        Bank description{sortArrow(txSort, 'description')}
                      </button>
                      <div className="flex flex-col gap-1 sm:flex-row sm:items-center">
                        <div className="relative flex-1">
                          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
                          <input
                            type="search"
                            value={search}
                            onChange={(e) => {
                              setSearch(e.target.value);
                              if (descFilter !== 'ALL') setDescFilter('ALL');
                            }}
                            placeholder="Search (e.g. Zelle & Theo)..."
                            aria-label="Search bank descriptions"
                            className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] py-1 pl-6 pr-2 text-[11px] font-normal dark:border-slate-700 dark:bg-slate-900"
                          />
                        </div>
                        <select
                          value={descFilter}
                          onChange={(e) => setDescFilter(e.target.value)}
                          aria-label="Filter by exact description"
                          className="w-full sm:max-w-[180px] rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1 text-[11px] font-normal dark:border-slate-700 dark:bg-slate-900"
                        >
                          <option value="ALL">
                            All descriptions{search.trim() ? ` (${descriptionOptions.length})` : ''}
                          </option>
                          {descriptionOptions.map((d) => (
                            <option key={d} value={d}>{d}</option>
                          ))}
                        </select>
                      </div>
                    </th>
                    <th className="min-w-[170px]">
                      <button
                        type="button"
                        onClick={() => setTxSort((s) => nextSortState(s, 'category', 'asc'))}
                        className="mb-1 inline-flex cursor-pointer items-center text-[11px] font-semibold hover:text-[#1f7a4c] dark:hover:text-teal-300"
                        title="Click to sort Category ascending / descending"
                      >
                        Category{sortArrow(txSort, 'category')}
                      </button>
                      <select
                        value={catFilter}
                        onChange={(e) => setCatFilter(e.target.value)}
                        aria-label="Filter by category column"
                        className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1 text-[11px] font-normal dark:border-slate-700 dark:bg-slate-900"
                      >
                        <option value="ALL">All categories</option>
                        {allCategoryOptions.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </th>
                    <th
                      onClick={() => setTxSort((s) => nextSortState(s, 'deposit', 'desc'))}
                      aria-sort={txSort.key === 'deposit' ? (txSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                      title="Click to sort Deposit ascending / descending"
                      className="cursor-pointer select-none whitespace-nowrap text-right hover:text-[#1f7a4c] dark:hover:text-teal-300"
                    >
                      Deposit{sortArrow(txSort, 'deposit')}
                    </th>
                    <th
                      onClick={() => setTxSort((s) => nextSortState(s, 'deduct', 'desc'))}
                      aria-sort={txSort.key === 'deduct' ? (txSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                      title="Click to sort Deduct ascending / descending"
                      className="cursor-pointer select-none whitespace-nowrap text-right hover:text-[#1f7a4c] dark:hover:text-teal-300"
                    >
                      Deduct{sortArrow(txSort, 'deduct')}
                    </th>
                    <th
                      onClick={() => setTxSort((s) => nextSortState(s, 'balance', 'desc'))}
                      aria-sort={txSort.key === 'balance' ? (txSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                      title="Click to sort Balance ascending / descending"
                      className="cursor-pointer select-none whitespace-nowrap text-right hover:text-[#1f7a4c] dark:hover:text-teal-300"
                    >
                      Balance{sortArrow(txSort, 'balance')}
                    </th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {filteredTx.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-6 text-center text-xs text-[#6b675e] dark:text-slate-400">
                        No transactions match the current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredTx.slice(0, inPopout ? 1000 : 400).map((tx, i) => {
                      const effCat = getEffectiveCategory(tx, overrides);
                      const isNewImport = Boolean(recentImportSource && tx.sourceFile === recentImportSource);
                      const dedAbs = tx.deduct ? Math.abs(toNum(tx.deduct)) : 0;
                      return (
                        <tr key={tx.id || i} className={showSourceLabels && isNewImport ? 'bg-emerald-500/10' : ''}>
                          <td className="whitespace-nowrap">{tx.date || formatDateNY(tx.date)}</td>
                          <td className="max-w-[420px] font-medium" title={`${tx.description}${tx.sourceFile ? ` (${tx.sourceFile})` : ''}`}>
                            <span className="line-clamp-2">{tx.description}</span>
                            {showSourceLabels && tx.sourceFile && (
                              <span
                                className={`mt-0.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9.5px] font-bold ${
                                  isNewImport
                                    ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-slate-200/70 text-[#5c5953] dark:bg-slate-800 dark:text-slate-300'
                                }`}
                              >
                                {isNewImport ? `NEW · ${tx.sourceFile}` : tx.sourceFile}
                              </span>
                            )}
                          </td>
                          <td>
                            {addingCatForTxId === tx.id && tx.id ? (
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  autoFocus
                                  value={inlineRowCategoryName}
                                  onChange={(e) => setInlineRowCategoryName(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      handleCreateAndAssignRowCategory(tx);
                                    } else if (e.key === 'Escape') {
                                      setAddingCatForTxId(null);
                                      setInlineRowCategoryName('');
                                    }
                                  }}
                                  placeholder="New category..."
                                  className="w-32 rounded-lg border border-emerald-500 bg-[#faf8f4] px-2 py-1 text-[11px] dark:bg-slate-900"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleCreateAndAssignRowCategory(tx)}
                                  className="rounded-lg bg-[#1f7a4c] px-2 py-1 text-[10px] font-semibold text-white hover:bg-[#17613b]"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAddingCatForTxId(null);
                                    setInlineRowCategoryName('');
                                  }}
                                  aria-label="Cancel new category"
                                  className="rounded p-1 text-slate-400 hover:text-slate-200"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            ) : (
                              <select
                                value={effCat}
                                onChange={(e) => {
                                  if (e.target.value === '__NEW__') {
                                    setAddingCatForTxId(tx.id || null);
                                    setInlineRowCategoryName('');
                                    return;
                                  }
                                  handleOverrideCategory(tx, e.target.value);
                                }}
                                className="w-full max-w-[210px] rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-800"
                              >
                                {allCategoryOptions.map((c) => (
                                  <option key={c} value={c}>{c}</option>
                                ))}
                                <option value="__NEW__">+ New category...</option>
                              </select>
                            )}
                          </td>
                          <td className="whitespace-nowrap text-right text-emerald-700 dark:text-emerald-300">
                            {tx.deposit ? formatUSD(tx.deposit) : '—'}
                          </td>
                          <td className="whitespace-nowrap text-right text-rose-700 dark:text-rose-300">
                            {dedAbs > 0 ? formatUSD(dedAbs) : '—'}
                          </td>
                          <td className="whitespace-nowrap text-right font-medium">
                            {tx.balance !== null && tx.balance !== undefined ? formatUSD(tx.balance) : '—'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          );

          return (
            <>
              <div className="space-y-3 rounded-2xl border border-[#e3dfd4] bg-[#faf8f4] p-4 dark:border-slate-800 dark:bg-slate-900/60">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#1a1917] dark:text-slate-100">Wells Fargo transactions</h3>
                    <p className="text-[11px] text-[#6b675e] dark:text-slate-400">
                      Showing {filteredTx.length} row{filteredTx.length === 1 ? '' : 's'} · Use Import Budget (.xlsx) or Import Checking CSV above to load a new file.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#dcd8ce] bg-[#efece4] px-2.5 py-1.5 text-xs font-medium text-[#4a463f] hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={showSourceLabels}
                        onChange={(e) => setShowSourceLabels(e.target.checked)}
                        className="h-3.5 w-3.5 accent-[#1f7a4c]"
                      />
                      Show import source
                    </label>
                    <button
                      type="button"
                      onClick={() => setGridPopout(true)}
                      className="touch-target inline-flex items-center gap-1 rounded-xl bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b]"
                    >
                      Open full grid
                      <ExternalLink className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
                  <div className="space-y-1">
                    <label htmlFor="wf-top-category-filter" className="block text-[11px] font-bold text-[#4a463f] dark:text-slate-300">
                      Category
                    </label>
                    <select
                      id="wf-top-category-filter"
                      value={catFilter}
                      onChange={(e) => setCatFilter(e.target.value)}
                      className="w-full rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] px-3 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
                    >
                      <option value="ALL">All ({allCategoryOptions.length})</option>
                      {allCategoryOptions.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                  <form onSubmit={handleAddCategory} className="flex items-center gap-1.5">
                    <input
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      placeholder="Add new category..."
                      aria-label="Add new category"
                      className="w-44 rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                    />
                    <button
                      type="submit"
                      className="touch-target inline-flex items-center gap-1 rounded-xl bg-[#1f7a4c] px-3 py-2 text-xs font-semibold text-white hover:bg-[#17613b]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Category
                    </button>
                  </form>
                </div>

                {renderTransactionsTable(false)}
              </div>

              <Modal
                open={gridPopout}
                onClose={() => setGridPopout(false)}
                title={`Wells Fargo transactions — ${formatMonthLabel(month)}`}
                subtitle={`${filteredTx.length} matching rows · edits save immediately`}
                size="full"
              >
                <div className="space-y-3">
                  <form onSubmit={handleAddCategory} className="flex flex-wrap items-center justify-end gap-2">
                    <input
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      placeholder="Add new category..."
                      className="w-48 rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                    />
                    <button
                      type="submit"
                      className="touch-target inline-flex items-center gap-1 rounded-xl bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Category
                    </button>
                  </form>
                  {renderTransactionsTable(true)}
                </div>
              </Modal>
            </>
          );
        })()}
          </>
        )}
      </div>

      {/* Pop-out Credit-card progress modal */}
      <Modal
        open={cardPopout}
        onClose={() => setCardPopout(false)}
        title={`Credit-card progress — ${formatMonthLabel(month)}`}
        subtitle={`Comparing ${prevMonthYM} → ${month} saved Admin credit & merchant card balances`}
        size="full"
      >
        {renderCreditCardProgressContent(true)}
      </Modal>

      {/* Instant Hover / Focus Tooltip Popover for all (i) Icons */}
      {hoverTip && hoverTipContent && (() => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const tipWidth = Math.min(340, vw - 24);
        const left = Math.max(12, Math.min(hoverTip.x - tipWidth / 2, vw - tipWidth - 12));
        const showBelow = hoverTip.yTop < 240 && vh - hoverTip.yBottom > 200;
        return (
          <div
            role="tooltip"
            style={{
              left,
              width: tipWidth,
              ...(showBelow
                ? { top: hoverTip.yBottom + 8 }
                : { bottom: vh - hoverTip.yTop + 8 }),
            }}
            className="pointer-events-none fixed z-[120] rounded-xl border border-slate-700 bg-slate-900/95 p-3 text-left text-xs text-slate-100 shadow-2xl backdrop-blur"
          >
            <div className="font-bold text-emerald-300">{hoverTipContent.title}</div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-300">{hoverTipContent.subtitle}</p>
            {hoverTipContent.stats.length > 0 && (
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                {hoverTipContent.stats.map((st) => (
                  <div key={st.label} className="rounded-lg bg-slate-800/80 px-2 py-1">
                    <div className="text-[10px] text-slate-400">{st.label}</div>
                    <div className="truncate text-[11px] font-bold tabular-nums text-white">{st.value}</div>
                  </div>
                ))}
              </div>
            )}
            {hoverTipContent.transactions.length > 0 && (
              <div className="mt-2 border-t border-slate-800 pt-1.5">
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Top transactions
                </div>
                <div className="space-y-1">
                  {hoverTipContent.transactions.slice(0, 3).map((tx, idx) => (
                    <div key={tx.id || idx} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate text-slate-200">{tx.description}</span>
                      <span className="shrink-0 font-semibold tabular-nums text-emerald-300">
                        {tx.deduct ? formatUSD(Math.abs(toNum(tx.deduct))) : formatUSD(toNum(tx.deposit))}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="mt-2 text-[10px] text-slate-400">
              Click icon to view all matching items &amp; filter
            </div>
          </div>
        );
      })()}

      {/* Category & Metric Popout Info Modal */}
      <Modal
        open={Boolean(infoModalContent)}
        onClose={() => setInfoDetail(null)}
        title={infoModalContent?.title || 'Category Details'}
        subtitle={infoModalContent?.subtitle}
        size="md"
      >
        {infoModalContent && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {infoModalContent.stats.map((st) => (
                <div
                  key={st.label}
                  className="rounded-xl border border-[#e3dfd4] bg-[#efece4] px-3 py-2 dark:border-slate-800 dark:bg-slate-800/60"
                >
                  <div className="text-[10px] font-medium text-[#6b675e] dark:text-slate-400">{st.label}</div>
                  <div className="truncate text-sm font-bold tabular-nums">{st.value}</div>
                </div>
              ))}
            </div>

            {infoModalContent.transactions.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-[#4a463f] dark:text-slate-300">
                  Largest matching transactions ({infoModalContent.transactions.length})
                </div>
                <div className="max-h-64 overflow-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
                  <table className="spreadsheet-table text-left text-xs">
                    <thead className="sticky top-0 bg-[#edeae2] dark:bg-slate-800">
                      <tr>
                        <th className="p-2">Date</th>
                        <th className="p-2">Description</th>
                        <th className="p-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#e3dfd4] tabular-nums dark:divide-slate-800">
                      {infoModalContent.transactions.map((tx, idx) => (
                        <tr key={tx.id || idx}>
                          <td className="whitespace-nowrap p-2">{formatDateNY(tx.date)}</td>
                          <td className="max-w-[280px] truncate p-2" title={tx.description}>
                            {tx.description}
                          </td>
                          <td className="p-2 text-right font-semibold">
                            {tx.deduct ? formatUSD(Math.abs(toNum(tx.deduct))) : formatUSD(toNum(tx.deposit))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[#dcd8ce] p-4 text-center text-xs text-[#6b675e] dark:border-slate-700">
                No matching transactions in the current filter.
              </div>
            )}

            {infoModalContent.filterCategory && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setCatFilter(infoModalContent.filterCategory!);
                    setInfoDetail(null);
                  }}
                  className="rounded-xl bg-[#1f7a4c] px-4 py-2 text-xs font-semibold text-white hover:bg-[#17613b]"
                >
                  Filter Table to “{infoModalContent.filterCategory}”
                </button>
              </div>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={pendingDeletePlanIdx !== null && Boolean(planItems[pendingDeletePlanIdx])}
        onClose={() => setPendingDeletePlanIdx(null)}
        onConfirm={() => {
          if (pendingDeletePlanIdx === null) return;
          const removed = planItems[pendingDeletePlanIdx];
          setPlanItems((prev) => prev.filter((_, i) => i !== pendingDeletePlanIdx));
          setPendingDeletePlanIdx(null);
          if (removed) {
            pushToast({
              tone: 'info',
              title: 'Removed planned item',
              detail: `${removed.name || 'Planned item'} (${formatUSD(removed.amount)})`,
            });
          }
        }}
        title="Confirm Planned Item Removal"
        subtitle={
          pendingDeletePlanIdx !== null && planItems[pendingDeletePlanIdx]
            ? planItems[pendingDeletePlanIdx].name || 'Unnamed planned item'
            : undefined
        }
        message={
          pendingDeletePlanIdx !== null && planItems[pendingDeletePlanIdx] ? (
            <>
              Are you sure you want to remove{' '}
              <strong>{planItems[pendingDeletePlanIdx].name || 'this planned expense'}</strong> from the monthly plan?
            </>
          ) : null
        }
        summaryItems={
          pendingDeletePlanIdx !== null && planItems[pendingDeletePlanIdx]
            ? [
                { label: 'Description', value: planItems[pendingDeletePlanIdx].name || 'Unnamed' },
                { label: 'Planned Amount', value: formatUSD(planItems[pendingDeletePlanIdx].amount) },
              ]
            : []
        }
        confirmLabel="Remove Item"
      />

      {/* Unusual Spending, Duplicate & Anomaly Scan Results Modal */}
      <Modal
        open={Boolean(anomalyReport)}
        onClose={() => setAnomalyReport(null)}
        title={`Wells Fargo Transaction Scan — ${scope === 'month' ? formatMonthLabel(month) : scope === '12m' ? 'Last 12 Months' : 'All History'}`}
        subtitle={
          anomalyReport
            ? `Scanned ${anomalyReport.scannedCount} transactions against ${anomalyReport.baselineCount} historical baseline rows`
            : undefined
        }
        size="xl"
        allowPopout
      >
        {anomalyReport && (() => {
          const activeFindings = showBalanceAnomalies
            ? anomalyReport.findings
            : anomalyReport.findings.filter((f) => f.kind !== 'anomaly');
          const activeHighCount = activeFindings.filter((f) => f.severity === 'high').length;
          const activeTotalCount = activeFindings.length;
          const shown =
            anomalyFilter === 'all'
              ? activeFindings
              : activeFindings.filter((f) => f.kind === anomalyFilter);

          const filterTabs: Array<{ id: 'all' | SpendingAnomalyKind; label: string }> = [
            { id: 'all', label: `All Findings (${activeTotalCount})` },
            { id: 'duplicate', label: `Duplicates (${anomalyReport.counts.duplicate})` },
            { id: 'unusual_spend', label: `Unusual Spending (${anomalyReport.counts.unusual_spend})` },
            ...(showBalanceAnomalies
              ? [{ id: 'anomaly' as const, label: `Overdrafts, bursts, review (${anomalyReport.counts.anomaly})` }]
              : []),
          ];

          return (
            <div className="space-y-4">
              {/* Summary KPI Cards */}
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                <div className="rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] p-3 dark:border-slate-800 dark:bg-slate-800/50">
                  <div className="text-[11px] font-medium text-[#5c5953] dark:text-slate-400">Scanned Rows</div>
                  <div className="mt-0.5 text-lg font-bold tabular-nums">{anomalyReport.scannedCount}</div>
                  <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">
                    Baseline: {anomalyReport.baselineCount} rows
                  </div>
                </div>
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3">
                  <div className="text-[11px] font-medium text-rose-700 dark:text-rose-300">High Priority</div>
                  <div className="mt-0.5 text-lg font-bold tabular-nums text-rose-700 dark:text-rose-300">
                    {activeHighCount}
                  </div>
                  <div className="text-[10.5px] text-rose-700/80 dark:text-rose-200/80">
                    {activeTotalCount} active findings
                  </div>
                </div>
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3">
                  <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">Duplicates</div>
                  <div className="mt-0.5 text-lg font-bold tabular-nums text-amber-800 dark:text-amber-300">
                    {anomalyReport.counts.duplicate}
                  </div>
                  <div className="text-[10.5px] text-amber-800/80 dark:text-amber-200/80">
                    {formatUSD(anomalyReport.duplicateAmount)} matched
                  </div>
                </div>
                <div className="rounded-xl border border-sky-500/35 bg-sky-500/10 p-3">
                  <div className="text-[11px] font-medium text-sky-700 dark:text-sky-300">Unusual Spend</div>
                  <div className="mt-0.5 text-lg font-bold tabular-nums text-sky-700 dark:text-sky-300">
                    {anomalyReport.counts.unusual_spend}
                  </div>
                  <div className="text-[10.5px] text-sky-700/80 dark:text-sky-200/80">
                    {formatUSD(anomalyReport.unusualAmount)} flagged
                  </div>
                </div>
                <div
                  className={`rounded-xl border p-3 transition ${
                    showBalanceAnomalies
                      ? 'border-purple-500/35 bg-purple-500/10'
                      : 'border-[#dcd8ce] bg-[#f6f4ef]/70 opacity-85 dark:border-slate-700/80 dark:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div
                      className={`text-[11px] font-medium ${
                        showBalanceAnomalies
                          ? 'text-purple-700 dark:text-purple-300'
                          : 'text-[#5c5953] dark:text-slate-400'
                      }`}
                    >
                      Balance &amp; Anomalies
                    </div>
                    {anomalyReport.counts.anomaly > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (showBalanceAnomalies) {
                            setShowBalanceAnomalies(false);
                            if (anomalyFilter === 'anomaly') setAnomalyFilter('all');
                          } else {
                            setShowBalanceAnomalies(true);
                          }
                        }}
                        className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold transition ${
                          showBalanceAnomalies
                            ? 'border-purple-400/50 bg-purple-500/15 text-purple-800 hover:bg-purple-500/25 dark:text-purple-200'
                            : 'border-purple-500/50 bg-purple-500/15 text-purple-700 hover:bg-purple-500/25 dark:text-purple-300'
                        }`}
                      >
                        {showBalanceAnomalies ? 'Suppress' : 'Restore'}
                      </button>
                    )}
                  </div>
                  <div
                    className={`mt-0.5 text-lg font-bold tabular-nums ${
                      showBalanceAnomalies
                        ? 'text-purple-700 dark:text-purple-300'
                        : 'text-[#5c5953] dark:text-slate-400'
                    }`}
                  >
                    {showBalanceAnomalies ? anomalyReport.counts.anomaly : 0}
                  </div>
                  <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">
                    {showBalanceAnomalies
                      ? 'Overdrafts, bursts, review'
                      : anomalyReport.counts.anomaly > 0
                      ? `${anomalyReport.counts.anomaly} suppressed (Overdrafts, bursts, review)`
                      : 'Overdrafts, bursts, review'}
                  </div>
                </div>
              </div>

              {/* Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {filterTabs.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setAnomalyFilter(tab.id)}
                      className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                        anomalyFilter === tab.id
                          ? 'bg-[#1f7a4c] text-white'
                          : 'border border-[#dcd8ce] bg-[#efece4] text-[#4a463f] hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                {anomalyReport.counts.anomaly > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (showBalanceAnomalies) {
                        setShowBalanceAnomalies(false);
                        if (anomalyFilter === 'anomaly') setAnomalyFilter('all');
                      } else {
                        setShowBalanceAnomalies(true);
                      }
                    }}
                    className="rounded-xl border border-purple-500/40 bg-purple-500/10 px-3 py-1.5 text-xs font-semibold text-purple-800 hover:bg-purple-500/20 dark:text-purple-200"
                  >
                    {showBalanceAnomalies
                      ? 'Suppress Overdrafts, bursts, review'
                      : `Restore Overdrafts, bursts, review (${anomalyReport.counts.anomaly})`}
                  </button>
                )}
              </div>

              {/* Findings List */}
              {shown.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#dcd8ce] p-8 text-center text-xs text-[#6b675e] dark:border-slate-700 dark:text-slate-400">
                  No findings in this category for the current scan.
                </div>
              ) : (
                <div className="max-h-[55vh] space-y-2.5 overflow-y-auto pr-1">
                  {shown.map((f) => {
                    const sevBadge =
                      f.severity === 'high'
                        ? 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        : f.severity === 'medium'
                        ? 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                        : 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300';
                    return (
                      <div
                        key={f.id}
                        className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[#e3dfd4] bg-[#faf8f4] p-3 text-xs dark:border-slate-800 dark:bg-slate-900/70"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-bold uppercase ${sevBadge}`}>
                              {f.severity}
                            </span>
                            <span className="rounded-full bg-[#edeae2] px-2 py-0.5 text-[10.5px] font-semibold text-[#3a3834] dark:bg-slate-800 dark:text-slate-200">
                              {f.subType}
                            </span>
                            <span className="font-semibold text-[#5c5953] dark:text-slate-400">
                              {formatDateNY(f.tx.date)}
                            </span>
                            <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-300">
                              {f.category}
                            </span>
                          </div>
                          <div className="truncate font-bold text-[#1a1917] dark:text-slate-100">
                            {f.tx.description}
                          </div>
                          <div className="text-[11px] leading-relaxed text-[#4a463f] dark:text-slate-300">
                            {f.reason}
                          </div>
                          {f.relatedTx && (
                            <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">
                              Matched row: {formatDateNY(f.relatedTx.date)} · {f.relatedTx.description}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1.5">
                          <div className="text-right tabular-nums">
                            <div className="text-sm font-bold text-rose-600 dark:text-rose-400">
                              {formatUSD(f.amount)}
                            </div>
                            {f.tx.balance !== null && f.tx.balance !== undefined && (
                              <div
                                className={`text-[10.5px] font-semibold ${
                                  toNum(f.tx.balance) < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-[#6b675e] dark:text-slate-400'
                                }`}
                              >
                                Bal: {formatUSD(f.tx.balance)}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setSearch(f.filterTerm);
                              setCatFilter('ALL');
                              setDescFilter('ALL');
                              setAnomalyReport(null);
                            }}
                            className="rounded-lg border border-[#dcd8ce] bg-[#efece4] px-2.5 py-1 text-[11px] font-semibold text-[#1a1917] hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                          >
                            Filter in Grid
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </Modal>
    </Modal>
  );
};
