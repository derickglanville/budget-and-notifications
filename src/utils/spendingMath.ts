import type { BankTransaction, BillRecord, HospitalRecord, MonthlyBudget, SpendingPlanItem } from '../types/index.ts';
import { getBillIdentityKey, shouldDefaultHidden } from './billMath.ts';
import { addDaysISO, compareISODesc, diffDaysISO } from './dates.ts';
import { fromCents, round2, toCents, toNum } from './money.ts';
import spendingRules from './spendingRules.json' with { type: 'json' };

export function classifyBankTransaction(
  description: string,
  deposit: number | null,
  deduct: number | null
): { kind: BankTransaction['kind']; category: string } {
  const desc = String(description || '').toUpperCase();
  const isOutflow = deduct !== null && deduct !== undefined && Number(deduct) < 0;
  const isInflow = deposit !== null && deposit !== undefined && Number(deposit) > 0;

  if (spendingRules.transferKeywords.some((kw) => desc.includes(kw))) {
    return { kind: 'transfer', category: 'Own-account transfer' };
  }
  if (spendingRules.debtKeywords.some((kw) => desc.includes(kw))) {
    return { kind: 'debt', category: 'Credit-card and loan payments' };
  }
  if (spendingRules.socialSecurityKeywords.some((kw) => desc.includes(kw))) {
    return { kind: 'other', category: 'Social Security Payment' };
  }
  if (desc.includes('ZELLE')) {
    if (isInflow && !isOutflow) return { kind: 'other', category: 'Deposit / other' };
    if (spendingRules.familyZelleKeywords.some((kw) => desc.includes(kw))) {
      return { kind: 'transfer', category: 'Own-account transfer' };
    }
    return { kind: 'spending', category: 'Zelle' };
  }
  if (isInflow && !isOutflow) {
    return { kind: 'other', category: 'Deposit / other' };
  }
  if (isOutflow) {
    for (const rule of spendingRules.rules) {
      if (rule.keywords.some((kw) => desc.includes(kw))) {
        return { kind: rule.kind as BankTransaction['kind'], category: rule.category };
      }
    }
    return { kind: 'spending', category: 'Other / review' };
  }
  return { kind: 'other', category: 'Deposit / other' };
}

export interface CategoryDetail {
  category: string;
  directAmount: number;
  directCount: number;
  depositAmount: number;
  depositCount: number;
  debtAmount: number;
  debtCount: number;
  transferAmount: number;
  transferCount: number;
  percentOfDirect: number;
}

export interface SpendingSummary {
  directSpending: number;
  debtPayments: number;
  ownAccountTransfers: number;
  totalBankOutflow: number;
  totalDeposits: number;
  categoryBreakdown: { category: string; amount: number; count: number; percent: number }[];
  zeroSpendingCategories: string[];
  categoryDetails: Record<string, CategoryDetail>;
}

export function getEffectiveCategory(
  tx: BankTransaction,
  overrides: Record<string, string> = {}
): string {
  if (tx.id && overrides[tx.id]) return overrides[tx.id];
  return tx.overrideCategory || tx.category || 'Other / review';
}

export function getEffectiveKind(tx: BankTransaction, effectiveCategory: string): string {
  const catLower = effectiveCategory.toLowerCase();
  if (catLower.includes('credit-card') || catLower.includes('loan payment')) return 'debt';
  if (catLower.includes('own-account') || catLower.includes('transfer')) return 'transfer';
  if (catLower.includes('deposit') || catLower.includes('social security')) return 'other';
  const hasExplicitOverride = Boolean(tx.overrideCategory && tx.overrideCategory === effectiveCategory);
  if (!hasExplicitOverride && (tx.kind === 'debt' || tx.kind === 'transfer')) return tx.kind;
  if (tx.deduct !== null && tx.deduct !== undefined && toNum(tx.deduct) < 0) return 'spending';
  return tx.kind || 'other';
}

export function summarizeSpending(
  transactions: BankTransaction[],
  savedCategories: string[] = [],
  overrides: Record<string, string> = {}
): SpendingSummary {
  let directCents = 0;
  let debtCents = 0;
  let transferCents = 0;
  let depositCents = 0;

  const byCategory = new Map<string, { cents: number; count: number }>();
  const detailCents = new Map<
    string,
    {
      directCents: number;
      directCount: number;
      depositCents: number;
      depositCount: number;
      debtCents: number;
      debtCount: number;
      transferCents: number;
      transferCount: number;
    }
  >();

  const getDetailBucket = (cat: string) => {
    let b = detailCents.get(cat);
    if (!b) {
      b = {
        directCents: 0,
        directCount: 0,
        depositCents: 0,
        depositCount: 0,
        debtCents: 0,
        debtCount: 0,
        transferCents: 0,
        transferCount: 0,
      };
      detailCents.set(cat, b);
    }
    return b;
  };

  for (const tx of transactions) {
    const cat = getEffectiveCategory(tx, overrides);
    const kind = getEffectiveKind(tx, cat);
    const depCents = tx.deposit ? Math.max(0, toCents(tx.deposit)) : 0;
    const dedCents = tx.deduct ? Math.abs(toCents(tx.deduct)) : 0;
    const bucket = getDetailBucket(cat);

    depositCents += depCents;
    if (depCents > 0) {
      bucket.depositCents += depCents;
      bucket.depositCount += 1;
    }

    if (dedCents > 0) {
      if (kind === 'debt') {
        debtCents += dedCents;
        bucket.debtCents += dedCents;
        bucket.debtCount += 1;
      } else if (kind === 'transfer') {
        transferCents += dedCents;
        bucket.transferCents += dedCents;
        bucket.transferCount += 1;
      } else if (kind === 'spending') {
        directCents += dedCents;
        bucket.directCents += dedCents;
        bucket.directCount += 1;
        const cur = byCategory.get(cat) || { cents: 0, count: 0 };
        cur.cents += dedCents;
        cur.count += 1;
        byCategory.set(cat, cur);
      }
    }
  }

  const totalOutflowCents = directCents + debtCents + transferCents;
  const categoryBreakdown = Array.from(byCategory.entries())
    .map(([category, info]) => ({
      category,
      amount: fromCents(info.cents),
      count: info.count,
      percent: directCents > 0 ? round2((info.cents / directCents) * 100) : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  const activeSet = new Set(categoryBreakdown.map((c) => c.category));
  const zeroSpendingCategories = savedCategories.filter((c) => !activeSet.has(c));

  const categoryDetails: Record<string, CategoryDetail> = {};
  for (const cat of new Set([...savedCategories, ...detailCents.keys()])) {
    const b = detailCents.get(cat);
    categoryDetails[cat] = {
      category: cat,
      directAmount: b ? fromCents(b.directCents) : 0,
      directCount: b?.directCount ?? 0,
      depositAmount: b ? fromCents(b.depositCents) : 0,
      depositCount: b?.depositCount ?? 0,
      debtAmount: b ? fromCents(b.debtCents) : 0,
      debtCount: b?.debtCount ?? 0,
      transferAmount: b ? fromCents(b.transferCents) : 0,
      transferCount: b?.transferCount ?? 0,
      percentOfDirect: b && directCents > 0 ? round2((b.directCents / directCents) * 100) : 0,
    };
  }

  return {
    directSpending: fromCents(directCents),
    debtPayments: fromCents(debtCents),
    ownAccountTransfers: fromCents(transferCents),
    totalBankOutflow: fromCents(totalOutflowCents),
    totalDeposits: fromCents(depositCents),
    categoryBreakdown,
    zeroSpendingCategories,
    categoryDetails,
  };
}

export function summarizeIrregularPlan(
  items: SpendingPlanItem[],
  monthlyBudgetFund: number,
  bankDirectSpendingToDate: number
) {
  const plannedTotalCents = items.reduce((s, it) => s + Math.max(0, toCents(it.amount)), 0);
  const mbfCents = toCents(monthlyBudgetFund);
  return {
    plannedTotal: fromCents(plannedTotalCents),
    monthlyBudgetFund: fromCents(mbfCents),
    budgetAfterPlanned: fromCents(mbfCents - plannedTotalCents),
    bankDirectSpendingToDate: round2(bankDirectSpendingToDate),
  };
}

export interface CreditCardProgressRow {
  key: string;
  name: string;
  type: string;
  prevBalance: number;
  curBalance: number;
  change: number;
  status: string;
  hidden: boolean;
}

export interface CreditCardProgressSummary {
  cardsWithBalance: number;
  recordedBalance: number;
  previousTotalBalance: number;
  changeFromPrevious: number;
  adminBillDiff: number;
  rows: CreditCardProgressRow[];
}

function isCreditCardAccount(bill: Pick<BillRecord, 'type'>): boolean {
  return bill.type === 'Credit Card' || bill.type === 'Merchant Card';
}

export function summarizeCreditCardProgress(
  curMonth: Pick<MonthlyBudget, 'month' | 'bills'> | null | undefined,
  prevMonth: Pick<MonthlyBudget, 'month' | 'bills'> | null | undefined
): CreditCardProgressSummary {
  const curBills = curMonth?.bills || [];
  const prevBills = prevMonth?.bills || [];

  const prevByKey = new Map<string, BillRecord>();
  for (const b of prevBills) {
    if (!isCreditCardAccount(b)) continue;
    prevByKey.set(getBillIdentityKey(b), b);
  }

  const curByKey = new Map<string, BillRecord>();
  for (const b of curBills) {
    if (!isCreditCardAccount(b)) continue;
    curByKey.set(getBillIdentityKey(b), b);
  }

  const allKeys = new Set([...curByKey.keys(), ...prevByKey.keys()]);
  const rows: CreditCardProgressRow[] = [];

  for (const key of allKeys) {
    const cur = curByKey.get(key);
    const prev = prevByKey.get(key);
    const curBal = round2(Math.max(0, toNum(cur?.currentBalance)));
    const prevBal = round2(Math.max(0, toNum(prev?.currentBalance)));
    if (curBal <= 0 && prevBal <= 0) continue;

    const status = !cur
      ? 'Missing'
      : cur.status === 'Paid Off'
      ? 'Paid Off'
      : 'Tracked';

    rows.push({
      key,
      name: cur?.name || prev?.name || key,
      type: cur?.type || prev?.type || 'Credit Card',
      prevBalance: prevBal,
      curBalance: curBal,
      change: round2(curBal - prevBal),
      status,
      hidden: Boolean(cur?.hidden),
    });
  }

  rows.sort((a, b) => b.curBalance - a.curBalance || b.prevBalance - a.prevBalance || a.name.localeCompare(b.name));

  const cardsWithBalance = rows.filter((r) => r.curBalance > 0).length;
  const recordedBalance = round2(rows.reduce((s, r) => s + r.curBalance, 0));
  const previousTotalBalance = round2(rows.reduce((s, r) => s + r.prevBalance, 0));
  const changeFromPrevious = round2(recordedBalance - previousTotalBalance);

  const adminBillDiff = round2(
    curBills
      .filter((b) => !shouldDefaultHidden(b, curMonth?.month || ''))
      .reduce((s, b) => s + (toNum(b.currentBalance) - toNum(b.previousBalance)), 0)
  );

  return {
    cardsWithBalance,
    recordedBalance,
    previousTotalBalance,
    changeFromPrevious,
    adminBillDiff,
    rows,
  };
}

/**
 * Matches compound search queries supporting AND (`&`, `&&`, `AND`, `+`, `,`, or spaces)
 * and OR (`|`, `||`, or `OR`), e.g. `"Zelle & Theo"` or `"Zelle & Theo | Best Buy"`.
 */
export function matchesCompoundSearch(haystack: string, query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed) return true;
  const hayLower = haystack.toLowerCase();

  const orGroups = trimmed
    .split(/\s*\|\|\s*|\s*\|\s*|\s+OR\s+/i)
    .map((g) => g.trim())
    .filter(Boolean);

  if (orGroups.length === 0) return true;

  return orGroups.some((group) => {
    const andTerms = group
      .split(/\s*(?:&&|&|\+|,)\s*|\s+AND\s+|\s+/i)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    if (andTerms.length === 0) return false;
    return andTerms.every((term) => hayLower.includes(term));
  });
}

/**
 * Matches new White Plains Hospital payment plan outflows (`WPHospital` / `White Plains Hosp`)
 * from Wells Fargo bank transactions without duplicating payments already entered around the same
 * settlement window (±5 days, same dollar amount) or importing pre-plan historical payments.
 */
export function findNewHospitalPaymentsFromTransactions(
  transactions: BankTransaction[],
  existingRecords: HospitalRecord[],
  fallbackMethod = 'Checking x9616'
): { newRecords: HospitalRecord[]; latestMatchedTx: BankTransaction | null } {
  const planPattern = /\bwphospital\b|white\s*plains\s*hosp/i;
  const planTxs = [...transactions]
    .filter((tx) => toNum(tx.deduct) < 0 && planPattern.test(tx.description || ''))
    .sort((a, b) => compareISODesc(a.date, b.date));

  if (planTxs.length === 0) {
    return { newRecords: [], latestMatchedTx: null };
  }

  const latestMatchedTx = planTxs[0];
  const existingPayments = existingRecords
    .filter((r) => r.type === 'payment' && Boolean(r.date))
    .sort((a, b) => compareISODesc(a.date, b.date));
  const latestExistingDate = existingPayments[0]?.date || '';
  const windowFloor = latestExistingDate ? addDaysISO(latestExistingDate, -5) : '';

  const newRecords: HospitalRecord[] = [];
  for (const tx of planTxs) {
    if (!tx.date) continue;
    if (windowFloor && tx.date < windowFloor) continue;
    const amt = round2(Math.abs(toNum(tx.deduct)));
    if (amt <= 0) continue;

    const wfId = `hosp-wf-${tx.id}`;
    const alreadyRecorded = existingRecords.some((r) => {
      if (r.id === wfId) return true;
      if (Math.abs(round2(toNum(r.amount)) - amt) > 0.01) return false;
      return Math.abs(diffDaysISO(r.date, tx.date)) <= 5;
    });

    if (alreadyRecorded) continue;

    newRecords.push({
      id: wfId,
      date: tx.date,
      type: 'payment',
      amount: amt,
      method: fallbackMethod,
      description: `${tx.description.trim()} (from Wells Fargo)`,
      affectsBalance: true,
      paidDate: tx.date,
    });
  }

  return { newRecords, latestMatchedTx };
}
