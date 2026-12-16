import type { BankTransaction, SpendingPlanItem } from '../types/index.ts';
import { fromCents, round2, toCents, toNum } from './money.ts';

export interface SpendingSummary {
  directSpending: number;
  debtPayments: number;
  ownAccountTransfers: number;
  totalBankOutflow: number;
  totalDeposits: number;
  categoryBreakdown: { category: string; amount: number; count: number; percent: number }[];
  zeroSpendingCategories: string[];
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
  if (tx.kind === 'debt' || tx.kind === 'transfer') return tx.kind;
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

  for (const tx of transactions) {
    const cat = getEffectiveCategory(tx, overrides);
    const kind = getEffectiveKind(tx, cat);
    const depCents = tx.deposit ? Math.max(0, toCents(tx.deposit)) : 0;
    const dedCents = tx.deduct ? Math.abs(toCents(tx.deduct)) : 0;

    depositCents += depCents;

    if (dedCents > 0) {
      if (kind === 'debt') {
        debtCents += dedCents;
      } else if (kind === 'transfer') {
        transferCents += dedCents;
      } else if (kind === 'spending') {
        directCents += dedCents;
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

  return {
    directSpending: fromCents(directCents),
    debtPayments: fromCents(debtCents),
    ownAccountTransfers: fromCents(transferCents),
    totalBankOutflow: fromCents(totalOutflowCents),
    totalDeposits: fromCents(depositCents),
    categoryBreakdown,
    zeroSpendingCategories,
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
