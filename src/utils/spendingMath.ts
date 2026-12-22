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

export type SpendingAnomalyKind = 'duplicate' | 'unusual_spend' | 'anomaly';
export type SpendingAnomalySeverity = 'high' | 'medium' | 'watch';

export interface SpendingAnomalyFinding {
  id: string;
  kind: SpendingAnomalyKind;
  subType:
    | 'Duplicate Charge'
    | 'Merchant Spike'
    | 'Large Outlier'
    | 'Negative Balance'
    | 'Fee / Charge'
    | 'Frequency Burst'
    | 'Uncategorized High Spend';
  severity: SpendingAnomalySeverity;
  tx: BankTransaction;
  relatedTx?: BankTransaction;
  category: string;
  amount: number;
  merchantKey: string;
  reason: string;
  filterTerm: string;
}

export interface SpendingAnomalyReport {
  scannedCount: number;
  baselineCount: number;
  findings: SpendingAnomalyFinding[];
  counts: {
    total: number;
    high: number;
    medium: number;
    watch: number;
    duplicate: number;
    unusual_spend: number;
    anomaly: number;
  };
  duplicateAmount: number;
  unusualAmount: number;
}

export function normalizeMerchantKey(description: string): string {
  let s = String(description || '').toUpperCase().trim();
  s = s
    .replace(/^(?:RECURRING PAYMENT |PURCHASE |ATM WITHDRAWAL )?AUTHORIZED ON \d{1,2}\/\d{1,2}\s+/i, '')
    .replace(/^PURCHASE\s+/i, '')
    .replace(/\s+CARD\s*\d{3,4}.*$/i, '')
    .replace(/\s+[PS]\d{10,}.*$/i, '')
    .replace(/\s+REF\s*#[A-Z0-9]+.*$/i, '')
    .replace(/\s+#\s*\d+\b/g, '')
    .replace(/\s+\d{6}\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = s.split(' ').filter(Boolean);
  return tokens.slice(0, 3).join(' ');
}

function medianOf(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : round2((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Scans Wells Fargo transactions for potential duplicates, unusual spending spikes/outliers,
 * negative running balances, bank fees, frequency bursts, and high-dollar uncategorized items.
 */
export function analyzeSpendingAnomalies(
  targetTransactions: BankTransaction[],
  baselineTransactions: BankTransaction[] = targetTransactions,
  overrides: Record<string, string> = {}
): SpendingAnomalyReport {
  const baselinePool = baselineTransactions.length > 0 ? baselineTransactions : targetTransactions;
  const findings: SpendingAnomalyFinding[] = [];
  const seenKeys = new Set<string>();

  const addFinding = (f: SpendingAnomalyFinding) => {
    if (seenKeys.has(f.id)) return;
    seenKeys.add(f.id);
    findings.push(f);
  };

  // Build baseline medians per merchant & overall direct-spending median
  const merchantAmounts = new Map<string, number[]>();
  const allDirectAmounts: number[] = [];
  for (const tx of baselinePool) {
    const cat = getEffectiveCategory(tx, overrides);
    const kind = getEffectiveKind(tx, cat);
    const amt = tx.deduct !== null && tx.deduct !== undefined && toNum(tx.deduct) < 0 ? round2(Math.abs(toNum(tx.deduct))) : 0;
    if (kind === 'spending' && amt > 0) {
      allDirectAmounts.push(amt);
      const mk = normalizeMerchantKey(tx.description);
      if (mk) {
        const arr = merchantAmounts.get(mk) || [];
        arr.push(amt);
        merchantAmounts.set(mk, arr);
      }
    }
  }
  const overallMedian = medianOf(allDirectAmounts);
  const largeOutlierThreshold = Math.max(300, round2(overallMedian * 4));

  const targetSorted = [...targetTransactions].sort((a, b) => compareISODesc(a.date, b.date));

  // 1. Potential duplicates (exact amount & same merchant within 0..3 days for non-transfer outflows)
  const nonTransferOutflows = targetSorted.filter((tx) => {
    const cat = getEffectiveCategory(tx, overrides);
    const kind = getEffectiveKind(tx, cat);
    return (kind === 'spending' || kind === 'debt') && toNum(tx.deduct) < 0;
  });

  const duplicatePairs = new Set<string>();
  for (let i = 0; i < nonTransferOutflows.length; i++) {
    const a = nonTransferOutflows[i];
    const amtA = round2(Math.abs(toNum(a.deduct)));
    const mkA = normalizeMerchantKey(a.description);
    if (!mkA || amtA <= 0) continue;

    for (let j = i + 1; j < nonTransferOutflows.length; j++) {
      const b = nonTransferOutflows[j];
      const dayGap = Math.abs(diffDaysISO(a.date, b.date));
      if (dayGap > 3) continue;
      const amtB = round2(Math.abs(toNum(b.deduct)));
      if (Math.abs(amtA - amtB) > 0.01) continue;
      const mkB = normalizeMerchantKey(b.description);
      if (mkA !== mkB) continue;

      const pairKey = [a.id, b.id].sort().join('|');
      if (duplicatePairs.has(pairKey)) continue;
      duplicatePairs.add(pairKey);

      const cat = getEffectiveCategory(a, overrides);
      addFinding({
        id: `dup-${pairKey}`,
        kind: 'duplicate',
        subType: 'Duplicate Charge',
        severity: dayGap === 0 ? 'high' : 'medium',
        tx: a,
        relatedTx: b,
        category: cat,
        amount: amtA,
        merchantKey: mkA,
        reason:
          dayGap === 0
            ? `Same-day matching charge of $${amtA.toFixed(2)} at ${mkA} on ${a.date}.`
            : `Matching charge of $${amtA.toFixed(2)} at ${mkA} within ${dayGap} day${dayGap === 1 ? '' : 's'} (${b.date} and ${a.date}).`,
        filterTerm: mkA,
      });
    }
  }

  // 2. Frequency bursts (4+ spending charges at same merchant in any 7-day window)
  const byMerchantTarget = new Map<string, BankTransaction[]>();
  for (const tx of nonTransferOutflows) {
    const cat = getEffectiveCategory(tx, overrides);
    if (getEffectiveKind(tx, cat) !== 'spending') continue;
    const mk = normalizeMerchantKey(tx.description);
    if (!mk) continue;
    const list = byMerchantTarget.get(mk) || [];
    list.push(tx);
    byMerchantTarget.set(mk, list);
  }
  for (const [mk, list] of byMerchantTarget.entries()) {
    if (list.length < 4) continue;
    const asc = [...list].sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 0; i < asc.length; i++) {
      const windowEnd = asc[i];
      const in7Days = asc.filter((item) => {
        const d = diffDaysISO(item.date, windowEnd.date);
        return d >= 0 && d <= 7;
      });
      if (in7Days.length >= 4) {
        const total = round2(in7Days.reduce((s, item) => s + Math.abs(toNum(item.deduct)), 0));
        addFinding({
          id: `freq-${windowEnd.id}`,
          kind: 'anomaly',
          subType: 'Frequency Burst',
          severity: 'medium',
          tx: windowEnd,
          category: getEffectiveCategory(windowEnd, overrides),
          amount: total,
          merchantKey: mk,
          reason: `${in7Days.length} charges totaling $${total.toFixed(2)} at ${mk} within 7 days ending ${windowEnd.date}.`,
          filterTerm: mk,
        });
        break;
      }
    }
  }

  // 3. Per-transaction spikes, large outliers, negative balances, bank fees, and high uncategorized spend
  const feePattern = /\b(OVERDRAFT|NSF|RETURN(?:ED)?\s+ITEM|LATE\s+FEE|FINANCE\s+CHARGE|SERVICE\s+FEE|MAINTENANCE\s+FEE|PENALTY|FOREIGN\s+TRANS(?:ACTION)?\s+FEE)\b/i;

  for (const tx of targetSorted) {
    const cat = getEffectiveCategory(tx, overrides);
    const kind = getEffectiveKind(tx, cat);
    const amt = tx.deduct !== null && tx.deduct !== undefined && toNum(tx.deduct) < 0 ? round2(Math.abs(toNum(tx.deduct))) : 0;
    const mk = normalizeMerchantKey(tx.description) || cat;

    if (tx.balance !== null && tx.balance !== undefined && toNum(tx.balance) < 0) {
      addFinding({
        id: `negbal-${tx.id}`,
        kind: 'anomaly',
        subType: 'Negative Balance',
        severity: 'high',
        tx,
        category: cat,
        amount: amt || toNum(tx.deposit),
        merchantKey: mk,
        reason: `Running checking balance went negative (${tx.balance < 0 ? '-' : ''}$${Math.abs(toNum(tx.balance)).toFixed(2)}) after this transaction.`,
        filterTerm: mk,
      });
    }

    if (amt > 0 && feePattern.test(tx.description || '')) {
      addFinding({
        id: `fee-${tx.id}`,
        kind: 'anomaly',
        subType: 'Fee / Charge',
        severity: 'high',
        tx,
        category: cat,
        amount: amt,
        merchantKey: mk,
        reason: `Potential bank fee or penalty charge ($${amt.toFixed(2)}).`,
        filterTerm: mk,
      });
    }

    if (kind === 'spending' && amt > 0) {
      const history = merchantAmounts.get(mk) || [];
      const merchantMedian = history.length >= 2 ? medianOf(history) : 0;
      const isSpike = merchantMedian > 0 && amt >= Math.max(merchantMedian * 2.2, merchantMedian + 50);

      if (isSpike) {
        const ratio = round2(amt / merchantMedian);
        addFinding({
          id: `spike-${tx.id}`,
          kind: 'unusual_spend',
          subType: 'Merchant Spike',
          severity: ratio >= 3 || amt - merchantMedian >= 200 ? 'high' : 'medium',
          tx,
          category: cat,
          amount: amt,
          merchantKey: mk,
          reason: `$${amt.toFixed(2)} is ${ratio.toFixed(1)}× your usual $${merchantMedian.toFixed(2)} median at ${mk} (${history.length} past charges).`,
          filterTerm: mk,
        });
      } else if (amt >= largeOutlierThreshold) {
        addFinding({
          id: `outlier-${tx.id}`,
          kind: 'unusual_spend',
          subType: 'Large Outlier',
          severity: amt >= 750 ? 'high' : 'medium',
          tx,
          category: cat,
          amount: amt,
          merchantKey: mk,
          reason: `$${amt.toFixed(2)} direct spending is well above your $${overallMedian.toFixed(2)} typical purchase median.`,
          filterTerm: mk,
        });
      }

      if (cat === 'Other / review' && amt >= 100) {
        addFinding({
          id: `uncat-${tx.id}`,
          kind: 'anomaly',
          subType: 'Uncategorized High Spend',
          severity: 'watch',
          tx,
          category: cat,
          amount: amt,
          merchantKey: mk,
          reason: `$${amt.toFixed(2)} is still in "Other / review" — assign a specific category so totals stay accurate.`,
          filterTerm: mk,
        });
      }
    }
  }

  const severityRank: Record<SpendingAnomalySeverity, number> = { high: 0, medium: 1, watch: 2 };
  findings.sort(
    (a, b) =>
      severityRank[a.severity] - severityRank[b.severity] ||
      compareISODesc(a.tx.date, b.tx.date) ||
      b.amount - a.amount
  );

  const counts = {
    total: findings.length,
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    watch: findings.filter((f) => f.severity === 'watch').length,
    duplicate: findings.filter((f) => f.kind === 'duplicate').length,
    unusual_spend: findings.filter((f) => f.kind === 'unusual_spend').length,
    anomaly: findings.filter((f) => f.kind === 'anomaly').length,
  };

  return {
    scannedCount: targetTransactions.length,
    baselineCount: baselinePool.length,
    findings,
    counts,
    duplicateAmount: round2(
      findings.filter((f) => f.kind === 'duplicate').reduce((s, f) => s + f.amount, 0)
    ),
    unusualAmount: round2(
      findings.filter((f) => f.kind === 'unusual_spend').reduce((s, f) => s + f.amount, 0)
    ),
  };
}
