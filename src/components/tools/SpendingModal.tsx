import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Download,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import {
  addSpendingCategory,
  fetchSpendingData,
  importBudgetWorkbook,
  importCheckingCsv,
  saveSpendingOverride,
  saveSpendingPlan,
} from '../../services/api.ts';
import type { BankTransaction, SpendingPlanItem } from '../../types/index.ts';
import { DEFAULT_ADMIN_MBF } from '../../utils/billMath.ts';
import { addMonthsYM, formatDateNY, formatDateTimeNY, formatMonthLabel } from '../../utils/dates.ts';
import { escapeCSVCell, formatUSD, toNum } from '../../utils/money.ts';
import {
  getEffectiveCategory,
  getEffectiveKind,
  summarizeIrregularPlan,
  summarizeSpending,
} from '../../utils/spendingMath.ts';
import { Modal } from '../layout/Modal.tsx';

export const SpendingModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { selectedMonth, currentMonthData, pushToast } = useApp();
  const [month, setMonth] = useState(selectedMonth || '2026-12');
  const [scope, setScope] = useState<'month' | '12m' | 'all'>('month');
  const [transactions, setTransactions] = useState<BankTransaction[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [planItems, setPlanItems] = useState<SpendingPlanItem[]>([]);
  const [lastImport, setLastImport] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('ALL');
  const [descFilter, setDescFilter] = useState('ALL');
  const [newCategoryName, setNewCategoryName] = useState('');
  const [showIrregular, setShowIrregular] = useState(false);

  useEffect(() => {
    if (open && selectedMonth) setMonth(selectedMonth);
  }, [open, selectedMonth]);

  const loadData = async (targetMonth = month, targetScope = scope) => {
    setLoading(true);
    try {
      const res = await fetchSpendingData(targetMonth, targetScope);
      setTransactions(res.transactions || []);
      setCategories(res.categories || []);
      setOverrides(res.overrides || {});
      setPlanItems(res.spendingPlan?.items || []);
      setLastImport(res.lastImport || null);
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
    const set = new Set<string>(categories);
    transactions.forEach((t) => set.add(getEffectiveCategory(t, overrides)));
    return Array.from(set).sort();
  }, [categories, overrides, transactions]);

  const descriptionOptions = useMemo(() => {
    const set = new Set<string>();
    transactions.forEach((t) => {
      if (t.description) set.add(t.description);
    });
    return Array.from(set).sort().slice(0, 120);
  }, [transactions]);

  const filteredTx = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((t) => {
      const effCat = getEffectiveCategory(t, overrides);
      if (catFilter !== 'ALL' && effCat !== catFilter) return false;
      if (descFilter !== 'ALL' && t.description !== descFilter) return false;
      if (q) {
        const hay = `${t.date} ${t.description} ${effCat} ${t.kind}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catFilter, descFilter, overrides, search, transactions]);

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

  const handleSavePlan = async () => {
    try {
      await saveSpendingPlan(month, planItems);
      pushToast({ tone: 'success', title: `Saved Irregular Spending plan for ${month}` });
    } catch (err) {
      pushToast({ tone: 'error', title: 'Plan save failed', detail: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const csvText = await file.text();
      const res = await importCheckingCsv(csvText, file.name);
      pushToast({
        tone: res.status === 'already_processed' ? 'info' : 'success',
        title: res.status === 'already_processed' ? 'CSV already processed' : 'Checking CSV imported',
        detail: res.message || `${res.insertedCount} new posted rows (${res.retainedCount} total retained).`,
      });
      await loadData(month, scope);
    } catch (err) {
      pushToast({ tone: 'error', title: 'Checking CSV import failed', detail: err instanceof Error ? err.message : String(err) });
    }
    e.target.value = '';
  };

  const handleXlsxUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const base64 = btoa(bin);
      const res = await importBudgetWorkbook(base64, file.name);
      pushToast({
        tone: res.status === 'already_processed' ? 'info' : 'success',
        title: res.status === 'already_processed' ? 'Workbook already processed' : 'Budget workbook imported',
        detail: res.message || `${res.insertedCount} new rows (${res.retainedCount} retained).`,
      });
      await loadData(month, scope);
    } catch (err) {
      pushToast({ tone: 'error', title: 'Workbook import failed', detail: err instanceof Error ? err.message : String(err) });
    }
    e.target.value = '';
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
            <label className="touch-target inline-flex cursor-pointer items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800">
              <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
              Import Budget (.xlsx)
              <input type="file" accept=".xlsx,.xls" onChange={handleXlsxUpload} className="hidden" />
            </label>
            <label className="touch-target inline-flex cursor-pointer items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800">
              <Upload className="h-3.5 w-3.5 text-[#1f7a4c]" />
              Import Checking CSV
              <input type="file" accept=".csv" onChange={handleCsvUpload} className="hidden" />
            </label>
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

        {/* Section 8 Separate Totals Cards */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <div className="rounded-lg border border-[#a7f3d0] bg-[#ecfdf5]/80 px-2.5 py-1.5 dark:border-teal-900 dark:bg-teal-950/30">
            <div className="flex items-center justify-between text-[10px] leading-tight text-[#065f46] dark:text-teal-300">
              <span className="font-medium">Direct Spending</span>
              <span className="opacity-80">Excl. debt</span>
            </div>
            <div className="text-sm leading-tight font-bold tabular-nums">{formatUSD(summary.directSpending)}</div>
          </div>
          <div className="rounded-lg border border-[#e3dfd4] bg-[#efece4] px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-800/50">
            <div className="flex items-center justify-between text-[10px] leading-tight text-[#6b675e]">
              <span className="font-medium">Card / Loan Pmts</span>
              <span>Outflow</span>
            </div>
            <div className="text-sm leading-tight font-bold tabular-nums">{formatUSD(summary.debtPayments)}</div>
          </div>
          <div className="rounded-lg border border-[#e3dfd4] bg-[#efece4] px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-800/50">
            <div className="text-[10px] leading-tight font-medium text-[#6b675e]">Transfers</div>
            <div className="text-sm leading-tight font-bold tabular-nums">{formatUSD(summary.ownAccountTransfers)}</div>
          </div>
          <div className="rounded-lg border border-[#e3dfd4] bg-[#efece4] px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-800/50">
            <div className="text-[10px] leading-tight font-medium text-[#6b675e]">Bank Outflow</div>
            <div className="text-sm leading-tight font-bold tabular-nums">{formatUSD(summary.totalBankOutflow)}</div>
          </div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 dark:border-emerald-900 dark:bg-emerald-950/30">
            <div className="text-[10px] leading-tight font-medium text-emerald-700 dark:text-emerald-300">Deposits</div>
            <div className="text-sm leading-tight font-bold tabular-nums text-emerald-800 dark:text-emerald-200">
              {formatUSD(summary.totalDeposits)}
            </div>
          </div>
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
                    onClick={() => setPlanItems((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded p-1.5 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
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

        {/* Where the direct spending went */}
        <div className="rounded-xl border border-[#e3dfd4] p-3.5 dark:border-slate-800">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wide text-[#5c5953] dark:text-slate-300">
              Where the Direct Spending Went
            </h3>
            <form onSubmit={handleAddCategory} className="flex items-center gap-1.5">
              <input
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                placeholder="New custom category..."
                className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
              <button
                type="submit"
                className="rounded-lg bg-[#1f7a4c] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#17613b]"
              >
                + Add Category
              </button>
            </form>
          </div>
          <div className="space-y-1.5">
            {summary.categoryBreakdown.map((c) => (
              <div key={c.category} className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setCatFilter(catFilter === c.category ? 'ALL' : c.category)}
                  className="w-44 truncate text-left font-medium hover:text-[#1f7a4c]"
                >
                  {c.category}
                </button>
                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[#edeae2] dark:bg-slate-800">
                  <div className="h-full rounded-full bg-[#1f7a4c]" style={{ width: `${Math.max(2, c.percent)}%` }} />
                </div>
                <span className="w-24 text-right font-semibold tabular-nums">{formatUSD(c.amount)}</span>
                <span className="w-12 text-right tabular-nums text-[#6b675e]">{c.percent.toFixed(0)}%</span>
              </div>
            ))}
          </div>
          {summary.zeroSpendingCategories.length > 0 && (
            <div className="mt-2.5 text-[11px] text-[#6b675e]">
              Saved categories with $0 direct spending: {summary.zeroSpendingCategories.join(', ')}
            </div>
          )}
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search description, category, date..."
              className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] py-2 pl-9 pr-3 text-xs dark:border-slate-700 dark:bg-slate-800"
            />
          </div>
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            aria-label="Filter by category"
            className="rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
          >
            <option value="ALL">All Categories ({allCategoryOptions.length})</option>
            {allCategoryOptions.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <select
            value={descFilter}
            onChange={(e) => setDescFilter(e.target.value)}
            aria-label="Filter by description"
            className="max-w-[220px] rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
          >
            <option value="ALL">All Descriptions</option>
            {descriptionOptions.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </div>

        {/* Transactions Grid */}
        <div className="grid-scroll max-h-[62vh] overflow-auto rounded-xl border border-[#dcd8ce] dark:border-slate-800">
          <table className="spreadsheet-table text-left text-xs">
            <thead className="sticky top-0 z-10">
              <tr>
                <th>Date</th>
                <th>Description</th>
                <th className="text-right">Deposit</th>
                <th className="text-right">Deduct</th>
                <th className="text-right">Balance</th>
                <th>Category (Editable)</th>
                <th>Kind</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {filteredTx.slice(0, 400).map((tx, i) => {
                const effCat = getEffectiveCategory(tx, overrides);
                const effKind = getEffectiveKind(tx, effCat);
                return (
                  <tr key={tx.id || i}>
                    <td className="whitespace-nowrap">{formatDateNY(tx.date)}</td>
                    <td className="max-w-[360px] truncate font-medium" title={tx.description}>
                      {tx.description}
                    </td>
                    <td className="text-right text-emerald-700 dark:text-emerald-300">
                      {tx.deposit ? formatUSD(tx.deposit) : '—'}
                    </td>
                    <td className="text-right text-rose-700 dark:text-rose-300">
                      {tx.deduct ? formatUSD(tx.deduct) : '—'}
                    </td>
                    <td className="text-right">{tx.balance !== null ? formatUSD(tx.balance) : '—'}</td>
                    <td>
                      <select
                        value={effCat}
                        onChange={(e) => handleOverrideCategory(tx, e.target.value)}
                        className="rounded border border-[#dcd8ce] bg-[#faf8f4] px-1.5 py-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-800"
                      >
                        {allCategoryOptions.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <span className="rounded bg-[#edeae2] px-1.5 py-0.5 text-[10px] font-semibold uppercase dark:bg-slate-800">
                        {effKind}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
};
