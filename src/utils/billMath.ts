import type { BillRecord, MonthlyBudget } from '../types/index.ts';
import { advanceDueDateToMonth, diffDaysISO, getTodayNY } from './dates.ts';
import { fromCents, round2, toCents, toNum } from './money.ts';

export const DEFAULT_ADMIN_MBF = 5000;
export const DEFAULT_ADMIN_CASH_USED = 1000;

const PRE_JULY_2026_HIDDEN = new Set([
  'youtube tv',
  'fios internet',
  'verizon cellphone',
  "bj's club",
  'third federal',
]);

export function shouldDefaultHidden(bill: Pick<BillRecord, 'name' | 'hidden'>, ym: string): boolean {
  if (bill.hidden) return true;
  if (ym < '2026-07' && PRE_JULY_2026_HIDDEN.has(bill.name.trim().toLowerCase())) {
    return true;
  }
  return false;
}

/**
 * Excludes future months (> current NY YYYY-MM) from saved historical charts and tables.
 */
export function filterUpToCurrentMonth(
  monthKeys: string[],
  asOfYM: string = getTodayNY().slice(0, 7)
): string[] {
  return [...monthKeys]
    .filter((ym) => /^\d{4}-\d{2}$/.test(ym) && ym <= asOfYM)
    .sort();
}

export function isExternallyPaidZeroBill(bill: BillRecord): boolean {
  return (
    bill.status === 'Paid' &&
    toCents(bill.amount) === 0 &&
    toCents(bill.paidAmount) === 0 &&
    (bill.externallyPaid === true || /another fund|external/i.test(`${bill.notes} ${bill.specialNote}`))
  );
}

export function getEffectiveMonthlyAmount(bill: BillRecord): number {
  if (bill.status === 'Paid Off') return 0;
  return round2(toNum(bill.amount));
}

export interface MonthFinancialSummary {
  month: string;
  monthlyBudgetFund: number;
  cashUsed: number;
  totalBills: number;
  paidBills: number;
  notMarkedPaid: number;
  cashFlow: number;
  covered: boolean;
  fundingGap: number;
  pastDueCount: number;
  dueSoonCount: number;
  activeCount: number;
  paidCount: number;
  unpaidCount: number;
  hiddenCount: number;
  totalCurrentBalance: number;
  totalPreviousBalance: number;
  netBalanceChange: number;
  totalCreditLimit: number;
  overallUtilization: number;
}

export function calculateMonthSummary(
  monthData: Pick<MonthlyBudget, 'month' | 'monthlyBudgetFund' | 'monthlyCashUsed' | 'bills'>,
  todayISO: string = getTodayNY()
): MonthFinancialSummary {
  const bills = monthData.bills || [];
  const mbfCents = toCents(monthData.monthlyBudgetFund ?? DEFAULT_ADMIN_MBF);
  const cashUsedCents = toCents(monthData.monthlyCashUsed ?? DEFAULT_ADMIN_CASH_USED);

  let totalBillsCents = 0;
  let paidBillsCents = 0;
  let pastDueCount = 0;
  let dueSoonCount = 0;
  let activeCount = 0;
  let paidCount = 0;
  let unpaidCount = 0;
  let hiddenCount = 0;
  let curBalCents = 0;
  let prevBalCents = 0;
  let limitCents = 0;

  for (const bill of bills) {
    if (bill.hidden) hiddenCount++;
    curBalCents += Math.max(0, toCents(bill.currentBalance));
    prevBalCents += Math.max(0, toCents(bill.previousBalance));
    limitCents += Math.max(0, toCents(bill.creditLimit));

    if (bill.status === 'Paid Off') continue;
    activeCount++;

    const amtCents = toCents(bill.amount);
    totalBillsCents += amtCents;

    if (bill.status === 'Paid') {
      paidBillsCents += amtCents;
      paidCount++;
    } else {
      unpaidCount++;
      if (bill.due && /^\d{4}-\d{2}-\d{2}$/.test(bill.due)) {
        const daysUntil = diffDaysISO(todayISO, bill.due);
        if (daysUntil < 0) pastDueCount++;
        else if (daysUntil <= 7) dueSoonCount++;
      }
    }
  }

  const notMarkedPaidCents = Math.max(0, totalBillsCents - paidBillsCents);
  const cashFlowCents = mbfCents - totalBillsCents - cashUsedCents;
  const covered = cashFlowCents >= 0;
  const fundingGapCents = Math.max(0, -cashFlowCents);

  return {
    month: monthData.month,
    monthlyBudgetFund: fromCents(mbfCents),
    cashUsed: fromCents(cashUsedCents),
    totalBills: fromCents(totalBillsCents),
    paidBills: fromCents(paidBillsCents),
    notMarkedPaid: fromCents(notMarkedPaidCents),
    cashFlow: fromCents(cashFlowCents),
    covered,
    fundingGap: fromCents(fundingGapCents),
    pastDueCount,
    dueSoonCount,
    activeCount,
    paidCount,
    unpaidCount,
    hiddenCount,
    totalCurrentBalance: fromCents(curBalCents),
    totalPreviousBalance: fromCents(prevBalCents),
    netBalanceChange: fromCents(curBalCents - prevBalCents),
    totalCreditLimit: fromCents(limitCents),
    overallUtilization: limitCents > 0 ? round2((curBalCents / limitCents) * 100) : 0,
  };
}

export interface BillRowMetrics {
  apr: number;
  isRevolving: boolean;
  estimatedInterest: number;
  effectiveInterest: number;
  interestIsEstimate: boolean;
  interestAllocatedFromPayment: number;
  estimatedPrincipal: number;
  effectivePrincipal: number;
  principalIsEstimate: boolean;
  projectedRemainingBalance: number;
  availableCredit: number;
  utilization: number;
  recommendedAmount: number;
  withDueAmount: number;
  trueMinimum: number | null;
  trueMinAfterDue: number | null;
  diff: number;
  payMoreLabel: string;
  payMoreTone: 'paid' | 'met' | 'principal' | 'interest-heavy' | 'neutral';
  expectedPayoffMonths: number | null;
  expectedPaidOffDate: string;
}

export function calculateBillRowMetrics(
  bill: BillRecord,
  contextBalanceSource: 'previous' | 'current' = 'previous'
): BillRowMetrics {
  const apr = toNum(bill.apr);
  const isRevolving =
    bill.type === 'Credit Card' || bill.type === 'Merchant Card' || bill.type === 'Loan';
  const prevBal = Math.max(0, toNum(bill.previousBalance));
  const curBal = Math.max(0, toNum(bill.currentBalance));
  const baseBal = contextBalanceSource === 'current' ? curBal : prevBal || curBal;

  // Section 5: monthly estimated interest = balance * APR / 100 / 12
  const estimatedInterest =
    isRevolving && apr > 0 && baseBal > 0 ? round2((baseBal * apr) / 100 / 12) : 0;

  const hasActualInterest =
    bill.interestPaid !== undefined && bill.interestPaid !== null && String(bill.interestPaid) !== '';
  const effectiveInterest = hasActualInterest ? Math.max(0, toNum(bill.interestPaid)) : estimatedInterest;

  const payment = Math.max(0, toNum(bill.paidAmount));
  // Interest allocated from a payment is no more than the paid amount
  const interestAllocatedFromPayment = round2(Math.min(payment, effectiveInterest));
  const estimatedPrincipal = round2(Math.max(0, payment - interestAllocatedFromPayment));

  const hasActualPrincipal =
    bill.principalPaid !== undefined && bill.principalPaid !== null && String(bill.principalPaid) !== '';
  const effectivePrincipal = hasActualPrincipal ? Math.max(0, toNum(bill.principalPaid)) : estimatedPrincipal;

  const projectedRemainingBalance = round2(Math.max(0, prevBal - effectivePrincipal));

  const limit = Math.max(0, toNum(bill.creditLimit));
  const availableCredit = limit > 0 ? round2(Math.max(0, limit - curBal)) : 0;
  const utilization = limit > 0 ? round2((curBal / limit) * 100) : 0;

  const dueAmount = Math.max(0, toNum(bill.amount));
  const recommendedAmount =
    bill.recommendedAmount && bill.recommendedAmount > 0
      ? round2(bill.recommendedAmount)
      : isRevolving && curBal > 0
      ? round2(Math.max(dueAmount, effectiveInterest + curBal * 0.02))
      : dueAmount;

  const withDueAmount = round2(Math.max(0, curBal - dueAmount));
  const hasTrueMinimum =
    bill.trueMinimum !== undefined &&
    bill.trueMinimum !== null &&
    String(bill.trueMinimum).trim() !== '' &&
    toNum(bill.trueMinimum) > 0;
  const trueMinimum = hasTrueMinimum ? round2(toNum(bill.trueMinimum)) : null;
  const trueMinAfterDue = trueMinimum !== null ? round2(trueMinimum - dueAmount) : null;
  const diff = round2(curBal - prevBal);

  // Pay More guidance
  let payMoreLabel = '—';
  let payMoreTone: BillRowMetrics['payMoreTone'] = 'neutral';
  if (isExternallyPaidZeroBill(bill) || (bill.status === 'Paid' && dueAmount === 0 && payment === 0)) {
    payMoreLabel = 'Paid';
    payMoreTone = 'paid';
  } else if (bill.status === 'Paid Off') {
    payMoreLabel = 'Paid Off';
    payMoreTone = 'paid';
  } else if (payment > 0 && recommendedAmount > 0 && payment >= recommendedAmount) {
    payMoreLabel = 'Recommended met';
    payMoreTone = 'met';
  } else if (payment > 0 && payment > effectiveInterest) {
    payMoreLabel = 'Reduces principal';
    payMoreTone = 'principal';
  } else if (payment > 0 && effectiveInterest > 0 && payment <= effectiveInterest) {
    payMoreLabel = 'Interest-heavy';
    payMoreTone = 'interest-heavy';
  } else if (isRevolving && curBal > 0 && dueAmount <= effectiveInterest && effectiveInterest > 0) {
    payMoreLabel = `Pay > ${effectiveInterest.toFixed(2)}`;
    payMoreTone = 'interest-heavy';
  }

  // Expected Paid Off Date estimation
  let expectedPayoffMonths: number | null = null;
  let expectedPaidOffDate = bill.expectedPaidOffDate || '';
  if (!expectedPaidOffDate && isRevolving && curBal > 0) {
    const monthlyPmt = payment > 0 ? payment : dueAmount;
    const r = apr / 100 / 12;
    if (monthlyPmt > curBal * r && monthlyPmt > 0) {
      let bal = curBal;
      let m = 0;
      while (bal > 0.01 && m < 360) {
        bal = bal * (1 + r) - monthlyPmt;
        m++;
      }
      if (bal <= 0.01) {
        expectedPayoffMonths = m;
        const dt = new Date();
        dt.setMonth(dt.getMonth() + m);
        expectedPaidOffDate = dt.toISOString().slice(0, 7);
      }
    }
  }

  return {
    apr,
    isRevolving,
    estimatedInterest,
    effectiveInterest,
    interestIsEstimate: !hasActualInterest,
    interestAllocatedFromPayment,
    estimatedPrincipal,
    effectivePrincipal,
    principalIsEstimate: !hasActualPrincipal,
    projectedRemainingBalance,
    availableCredit,
    utilization,
    recommendedAmount,
    withDueAmount,
    trueMinimum,
    trueMinAfterDue,
    diff,
    payMoreLabel,
    payMoreTone,
    expectedPayoffMonths,
    expectedPaidOffDate,
  };
}

export function getBillIdentityKey(bill: BillRecord): string {
  return (bill.templateKey || bill.name || bill.id).trim().toLowerCase();
}

/**
 * Section 6: Recurring annual schedule for Yorktown Taxes & Home Insurance
 */
export function applyRecurringObligationsForMonth(bills: BillRecord[], targetYM: string): BillRecord[] {
  const [yStr, mStr] = targetYM.split('-');
  const year = Number(yStr);
  const monthNum = Number(mStr);
  const result = [...bills];

  const ensureOccurrence = (templateKey: string, name: string, type: string, amount: number, due: string, notes: string, externallyPaidZero = false) => {
    const exists = result.some(
      (b) => getBillIdentityKey(b) === templateKey || (b.name.toLowerCase().includes(name.toLowerCase()) && b.due === due)
    );
    if (exists) return;
    result.push({
      id: `${templateKey.replace(/[^a-z0-9]/gi, '-')}-${targetYM}`,
      templateKey,
      name,
      type,
      apr: '',
      amount: externallyPaidZero ? 0 : amount,
      previousBalance: 0,
      currentBalance: 0,
      proposedAmount: 0,
      creditLimit: 0,
      paidAmount: 0,
      transactionNumber: '',
      due,
      paidDate: externallyPaidZero ? due : '',
      status: externallyPaidZero ? 'Paid' : 'Unpaid',
      statusTracksPaidDate: true,
      notes,
      specialNote: externallyPaidZero ? 'Paid from another fund ($0 Admin obligation)' : '',
      observation: '',
      hidden: false,
      externallyPaid: externallyPaidZero,
    });
  };

  if (monthNum === 1 && year >= 2027) {
    ensureOccurrence('recurring:yorktown-school-tax-jan', 'Yorktown School Tax (Jan)', 'Taxes', 4275.12, `${year}-01-31`, 'Annual January 31 School Tax installment');
  }
  if (monthNum === 4 && year >= 2027) {
    ensureOccurrence('recurring:yorktown-property-tax-apr', 'Yorktown Property Tax (Apr)', 'Taxes', 5032.19, `${year}-04-30`, 'Annual April 30 Property Tax installment');
  }
  if (monthNum === 9 && year >= 2027) {
    ensureOccurrence('recurring:yorktown-school-tax-sep', 'Yorktown School Tax (Sep)', 'Taxes', 4275.11, `${year}-09-15`, 'Annual September 15 School Tax installment');
  }
  if (monthNum === 12 && year >= 2026) {
    const is2026Exception = year === 2026;
    ensureOccurrence(
      'recurring:home-insurance-dec',
      'Home Insurance (Annual Dec 14)',
      'Taxes',
      3600.72,
      `${year}-12-14`,
      is2026Exception ? 'December 14, 2026 paid from another fund ($0 Admin due).' : 'Annual December 14 Home Insurance',
      is2026Exception
    );
  }

  return result;
}

/**
 * Section 4 & 17: Copy-forward carries prior closing balance to next month's opening balance,
 * advances recurring due dates, resets payment fields/status, and skips deleted templates.
 */
export function copyMonthForward(source: MonthlyBudget, targetYM: string): MonthlyBudget {
  const deletedKeys = new Set((source.deletedBillKeys || []).map((k) => k.toLowerCase()));
  const deletedNames = new Set((source.deletedBillNames || []).map((n) => n.toLowerCase()));

  const copiedBills: BillRecord[] = [];
  for (const bill of source.bills || []) {
    const key = getBillIdentityKey(bill);
    if (deletedKeys.has(key) || deletedNames.has(bill.name.trim().toLowerCase())) {
      continue;
    }
    const isPaidOffZero = bill.status === 'Paid Off' && toCents(bill.currentBalance) === 0;
    const isOneTimeAnnual = /yorktown|school tax|property tax|home insurance/i.test(bill.name);
    if (isOneTimeAnnual) {
      // Annual obligations are inserted by applyRecurringObligationsForMonth on their matching month
      continue;
    }
    copiedBills.push({
      ...bill,
      id: crypto.randomUUID ? crypto.randomUUID() : `${key}-${targetYM}`,
      previousBalance: round2(toNum(bill.currentBalance)),
      currentBalance: round2(toNum(bill.currentBalance)),
      paidAmount: 0,
      paidDate: '',
      transactionNumber: '',
      proposedAmount: 0,
      interestPaid: undefined,
      principalPaid: undefined,
      status: isPaidOffZero ? 'Paid Off' : 'Unpaid',
      due: advanceDueDateToMonth(bill.due, targetYM),
      externallyPaid: false,
    });
  }

  const withRecurring = applyRecurringObligationsForMonth(copiedBills, targetYM);

  return {
    month: targetYM,
    monthlyBudgetFund: source.monthlyBudgetFund ?? DEFAULT_ADMIN_MBF,
    monthlyCashUsed: source.monthlyCashUsed ?? DEFAULT_ADMIN_CASH_USED,
    bills: withRecurring,
    copiedForwardFrom: source.month,
    deletedBillKeys: [...(source.deletedBillKeys || [])],
    deletedBillNames: [...(source.deletedBillNames || [])],
  };
}

/**
 * Section 5: Indexed Balance Progress (100 at first nonzero saved balance; 80 = 20% lower).
 * Compares only matching bill identities and optionally excludes Third Federal & Yorktown Taxes.
 */
export interface IndexedBillSeries {
  key: string;
  name: string;
  type: string;
  points: { month: string; balance: number; index: number | null }[];
  baselineBalance: number;
  latestBalance: number;
  latestIndex: number | null;
  changeDollar: number;
  changePercent: number | null;
}

export function buildIndexedBalanceSeries(
  monthlyBudgets: Record<string, MonthlyBudget>,
  monthsAsc: string[],
  options: { excludeThirdFederal?: boolean; excludeYorktownTaxes?: boolean } = {
    excludeThirdFederal: true,
    excludeYorktownTaxes: true,
  }
): IndexedBillSeries[] {
  const byKey = new Map<string, { name: string; type: string; byMonth: Map<string, number> }>();

  for (const ym of monthsAsc) {
    const mb = monthlyBudgets[ym];
    if (!mb) continue;
    for (const bill of mb.bills || []) {
      const nameLower = bill.name.trim().toLowerCase();
      if (options.excludeThirdFederal && nameLower.includes('third federal')) continue;
      if (options.excludeYorktownTaxes && (nameLower.includes('yorktown') || bill.type === 'Taxes')) continue;

      const key = getBillIdentityKey(bill);
      if (!byKey.has(key)) {
        byKey.set(key, { name: bill.name, type: bill.type, byMonth: new Map() });
      }
      byKey.get(key)!.byMonth.set(ym, round2(toNum(bill.currentBalance)));
    }
  }

  const series: IndexedBillSeries[] = [];
  for (const [key, entry] of byKey.entries()) {
    let baseline: number | null = null;
    const points: { month: string; balance: number; index: number | null }[] = [];

    for (const ym of monthsAsc) {
      if (!entry.byMonth.has(ym)) continue;
      const bal = entry.byMonth.get(ym)!;
      if (baseline === null && bal > 0) {
        baseline = bal;
      }
      const index = baseline && baseline > 0 ? round2((bal / baseline) * 100) : null;
      points.push({ month: ym, balance: bal, index });
    }

    if (points.length === 0 || baseline === null) continue;
    const first = points[0];
    const last = points[points.length - 1];
    const changeDollar = round2(last.balance - baseline);
    const changePercent = baseline > 0 ? round2(((last.balance - baseline) / baseline) * 100) : null;

    series.push({
      key,
      name: entry.name,
      type: entry.type,
      points,
      baselineBalance: baseline,
      latestBalance: last.balance,
      latestIndex: last.index,
      changeDollar,
      changePercent,
    });
  }

  return series.sort((a, b) => b.latestBalance - a.latestBalance);
}

/**
 * Sort bills chronologically by due date ascending (empty due dates last, tie-broken by name).
 */
export function sortBillsByDueDate(bills: BillRecord[]): BillRecord[] {
  return [...bills].sort((a, b) => {
    const da = a.due && /^\d{4}-\d{2}-\d{2}$/.test(a.due) ? a.due : '9999-99-99';
    const db = b.due && /^\d{4}-\d{2}-\d{2}$/.test(b.due) ? b.due : '9999-99-99';
    if (da !== db) return da.localeCompare(db);
    return a.name.localeCompare(b.name);
  });
}

/**
 * Apply an inline bill edit and recalculate dependent fields:
 * - Recalculates currentBalance = max(0, prevBal - paidAmount + interest) when paidAmount or previousBalance changes
 * - Auto-tracks status from paidDate when statusTracksPaidDate is enabled
 * - Auto-updates notes ('Good Payment' vs 'Pay More') once Paid $, Trans #, and Paid Dt are all entered
 */
export function applyBillFieldPatch(bill: BillRecord, patch: Partial<BillRecord>): BillRecord {
  const next: BillRecord = {
    ...bill,
    ...patch,
    updatedAt: new Date().toISOString(),
  };

  if (patch.paidDate !== undefined && bill.statusTracksPaidDate && !patch.status) {
    next.status = patch.paidDate ? 'Paid' : 'Unpaid';
  }

  const metrics = calculateBillRowMetrics(next, 'previous');

  if (
    patch.currentBalance === undefined &&
    (patch.paidAmount !== undefined || patch.previousBalance !== undefined || patch.interestPaid !== undefined)
  ) {
    const prevBal = Math.max(0, toNum(next.previousBalance));
    const paidAmt = Math.max(0, toNum(next.paidAmount));
    if (paidAmt > 0) {
      next.currentBalance = Math.max(0, round2(prevBal - paidAmt + metrics.effectiveInterest));
    } else if (
      patch.paidAmount !== undefined ||
      toNum(bill.currentBalance) === Math.max(0, toNum(bill.previousBalance))
    ) {
      next.currentBalance = round2(prevBal);
    }
  }

  const paymentFieldChanged =
    patch.paidAmount !== undefined ||
    patch.transactionNumber !== undefined ||
    patch.paidDate !== undefined ||
    patch.interestPaid !== undefined;

  if (paymentFieldChanged && patch.notes === undefined) {
    const paidAmt = toNum(next.paidAmount);
    const hasTrans = Boolean(String(next.transactionNumber || '').trim());
    const hasPaidDate = Boolean(String(next.paidDate || '').trim());
    if (paidAmt > 0 && hasTrans && hasPaidDate) {
      const threshold = round2(metrics.effectiveInterest * 1.1);
      next.notes = paidAmt >= threshold ? 'Good Payment' : 'Pay More';
    }
  }

  return next;
}

export function isBillPaymentComplete(bill: BillRecord): boolean {
  const paidAmt = toNum(bill.paidAmount);
  const hasTrans = Boolean(String(bill.transactionNumber || '').trim());
  const hasPaidDate = Boolean(String(bill.paidDate || '').trim());
  const isPaidStatus = bill.status === 'Paid' || bill.status === 'Paid Off';
  return paidAmt > 0 && hasTrans && hasPaidDate && isPaidStatus;
}

export interface PaymentAnalysis {
  billId: string;
  billName: string;
  title: string;
  paidAmount: number;
  apr: number;
  interestAmount: number;
  interestPercentOfPayment: number;
  principalAmount: number;
  principalPercentOfPayment: number;
  previousBalance: number;
  newBalance: number;
  balanceReduced: number;
  recommendedAmount: number;
  meetsTarget: boolean;
  extraToBeatInterest: number;
  totalToBeatInterest: number;
  shortfallToTarget: number;
  narrative: string;
}

function fmtMoney(val: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(val);
}

/**
 * Generates post-payment balance & interest reduction analysis matching the
 * household financial rules and dialog narrative.
 */
export function buildPaymentAnalysis(bill: BillRecord): PaymentAnalysis {
  const metrics = calculateBillRowMetrics(bill, 'previous');
  const paidAmount = round2(Math.max(0, toNum(bill.paidAmount)));
  const prevBal = round2(Math.max(0, toNum(bill.previousBalance)));
  const newBal = round2(Math.max(0, toNum(bill.currentBalance)));
  const apr = metrics.apr;
  const interestAmount = round2(metrics.interestAllocatedFromPayment);
  const principalAmount = round2(Math.max(0, paidAmount - interestAmount));
  const interestPercentOfPayment = paidAmount > 0 ? Math.round((interestAmount / paidAmount) * 100) : 0;
  const principalPercentOfPayment = paidAmount > 0 ? Math.max(0, 100 - interestPercentOfPayment) : 0;
  const balanceReduced = round2(Math.max(0, prevBal - newBal));

  // Recommended payment target: cover interest + meaningful principal (>= 2.58% of balance or due amount)
  const calcTarget =
    metrics.isRevolving && prevBal > 0
      ? round2(Math.max(toNum(bill.amount), metrics.effectiveInterest + prevBal * 0.025785))
      : round2(metrics.recommendedAmount);
  const recommendedAmount =
    bill.recommendedAmount && bill.recommendedAmount > 0 ? round2(bill.recommendedAmount) : calcTarget;

  const meetsTarget = paidAmount >= recommendedAmount && recommendedAmount > 0;
  const shortfallToTarget = round2(Math.max(0, recommendedAmount - paidAmount));
  const extraToBeatInterest =
    metrics.effectiveInterest > 0 && paidAmount <= metrics.effectiveInterest
      ? round2(metrics.effectiveInterest - paidAmount + 0.01)
      : 0;
  const totalToBeatInterest = extraToBeatInterest > 0 ? round2(paidAmount + extraToBeatInterest) : 0;

  const aprText = apr > 0 ? `${apr}%` : '0%';
  const parts: string[] = [];
  if (paidAmount > 0) {
    parts.push(
      `This bill is paid. Of the ${fmtMoney(paidAmount)} payment, an estimated ${fmtMoney(interestAmount)} (${interestPercentOfPayment}%) covers interest at ${aprText} APR, leaving ${fmtMoney(principalAmount)} to reduce principal.`
    );
  } else {
    parts.push(
      `This bill is paid. The $0.00 payment covers no principal at ${aprText} APR; the balance remains ${fmtMoney(newBal)}.`
    );
  }

  parts.push(
    `Balance: ${fmtMoney(prevBal)} to ${fmtMoney(newBal)} (${fmtMoney(balanceReduced)} reduced).`
  );

  if (extraToBeatInterest > 0) {
    parts.push(
      `Pay ${fmtMoney(extraToBeatInterest)} more (total ${fmtMoney(totalToBeatInterest)}) for more of the payment to reduce principal than to cover interest.`
    );
  }

  if (recommendedAmount > 0) {
    if (meetsTarget) {
      parts.push(`Recommended payment: ${fmtMoney(recommendedAmount)}. This payment meets or exceeds that target.`);
    } else {
      parts.push(
        `Recommended payment: ${fmtMoney(recommendedAmount)} (${fmtMoney(shortfallToTarget)} more than paid). If the full target is not possible, any extra directed to this bill still reduces principal sooner.`
      );
    }
  }

  return {
    billId: bill.id,
    billName: bill.name,
    title: `Payment recorded for ${bill.name}.`,
    paidAmount,
    apr,
    interestAmount,
    interestPercentOfPayment,
    principalAmount,
    principalPercentOfPayment,
    previousBalance: prevBal,
    newBalance: newBal,
    balanceReduced,
    recommendedAmount,
    meetsTarget,
    extraToBeatInterest,
    totalToBeatInterest,
    shortfallToTarget,
    narrative: parts.join(' '),
  };
}

/**
 * Adds a whole-month offset to a YYYY-MM string without timezone drift.
 */
export function addMonthsYM(ym: string, offset: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(String(ym || '').trim());
  if (!match) return ym;
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1 + Math.trunc(offset);
  const nextYear = year + Math.floor(monthIdx / 12);
  const nextMonth = (((monthIdx % 12) + 12) % 12) + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`;
}

export interface PayoffPathPoint {
  month: string;
  monthOffset: number;
  balance: number;
  monthlyInterest: number;
  principalPaid: number;
  apr: number;
}

export type PayoffPathReason =
  | 'ok'
  | 'zero-balance'
  | 'no-payment'
  | 'interest-exceeds-payment'
  | 'exceeds-24-months';

export interface PayoffPathResult {
  applicable: boolean;
  reason: PayoffPathReason;
  startMonth: string;
  startBalance: number;
  apr: number;
  monthlyPayment: number;
  payoffMonths: number | null;
  payoffMonth: string | null;
  required24MonthPayment: number;
  points: PayoffPathPoint[];
}

/**
 * Projects a bill's month-by-month amortization path to $0 balance over a <= 24 month window.
 * Marks `applicable: false` when balance is $0, payment does not cover interest, or payoff exceeds 24 months.
 */
export function buildPayoffPathSeries(
  bill: Pick<BillRecord, 'currentBalance' | 'apr' | 'amount' | 'paidAmount' | 'proposedAmount'>,
  startMonth: string,
  maxMonths: number = 24
): PayoffPathResult {
  const startBalance = round2(Math.max(0, toNum(bill.currentBalance)));
  const apr = Math.max(0, toNum(bill.apr));
  const monthlyRate = apr / 100 / 12;
  const proposed = round2(Math.max(0, toNum(bill.proposedAmount)));
  const paid = round2(Math.max(0, toNum(bill.paidAmount)));
  const due = round2(Math.max(0, toNum(bill.amount)));
  const monthlyPayment = proposed > 0 ? proposed : paid > 0 ? paid : due;

  const required24MonthPayment =
    startBalance <= 0
      ? 0
      : monthlyRate === 0
      ? round2(startBalance / maxMonths)
      : round2((startBalance * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -maxMonths)));

  const baseResult: PayoffPathResult = {
    applicable: false,
    reason: 'zero-balance',
    startMonth,
    startBalance,
    apr,
    monthlyPayment,
    payoffMonths: null,
    payoffMonth: null,
    required24MonthPayment,
    points: [],
  };

  if (startBalance <= 0) return baseResult;
  if (monthlyPayment <= 0) return { ...baseResult, reason: 'no-payment' };

  const firstInterest = round2(startBalance * monthlyRate);
  if (monthlyPayment <= firstInterest) {
    return { ...baseResult, reason: 'interest-exceeds-payment' };
  }

  const points: PayoffPathPoint[] = [
    {
      month: startMonth,
      monthOffset: 0,
      balance: startBalance,
      monthlyInterest: firstInterest,
      principalPaid: 0,
      apr,
    },
  ];

  let bal = startBalance;
  for (let m = 1; m <= maxMonths; m++) {
    const interest = round2(bal * monthlyRate);
    if (bal + interest <= monthlyPayment) {
      const principalPaid = round2(bal);
      bal = 0;
      const month = addMonthsYM(startMonth, m);
      points.push({
        month,
        monthOffset: m,
        balance: 0,
        monthlyInterest: interest,
        principalPaid,
        apr,
      });
      return {
        applicable: true,
        reason: 'ok',
        startMonth,
        startBalance,
        apr,
        monthlyPayment,
        payoffMonths: m,
        payoffMonth: month,
        required24MonthPayment,
        points,
      };
    }

    const principalPaid = round2(monthlyPayment - interest);
    bal = round2(Math.max(0, bal - principalPaid));
    points.push({
      month: addMonthsYM(startMonth, m),
      monthOffset: m,
      balance: bal,
      monthlyInterest: interest,
      principalPaid,
      apr,
    });
  }

  return {
    ...baseResult,
    reason: 'exceeds-24-months',
    points: [],
  };
}

export interface PortfolioAnalyticsSeries {
  weightedAprByMonth: { month: string; weightedApr: number | null }[];
  portfolioIndexByMonth: { month: string; totalBalance: number; index: number | null; weightedApr: number | null }[];
  baselineTotalBalance: number;
  latestWeightedApr: number | null;
  eligiblePayoffBillsCount: number;
  shortTermPayoffCount: number;
  portfolioZeroPath: {
    applicable: boolean;
    payoffMonths: number | null;
    payoffMonth: string | null;
    points: { month: string; balance: number; index: number; weightedApr: number | null }[];
  };
}

/**
 * Computes balance-weighted interest rate (APR %) history and a <= 24 month portfolio path to zero
 * for active bills matching the exclusion toggles.
 */
export function buildPortfolioAnalyticsSeries(
  monthlyBudgets: Record<string, MonthlyBudget>,
  monthsAsc: string[],
  options: { excludeThirdFederal?: boolean; excludeYorktownTaxes?: boolean } = {
    excludeThirdFederal: true,
    excludeYorktownTaxes: true,
  },
  anchorMonth?: string
): PortfolioAnalyticsSeries {
  const isIncluded = (bill: BillRecord) => {
    const nameLower = bill.name.trim().toLowerCase();
    if (options.excludeThirdFederal && nameLower.includes('third federal')) return false;
    if (options.excludeYorktownTaxes && (nameLower.includes('yorktown') || bill.type === 'Taxes')) return false;
    return true;
  };

  let baselineTotalBalance = 0;
  const portfolioIndexByMonth: PortfolioAnalyticsSeries['portfolioIndexByMonth'] = [];
  const weightedAprByMonth: PortfolioAnalyticsSeries['weightedAprByMonth'] = [];

  for (const ym of monthsAsc) {
    const mb = monthlyBudgets[ym];
    const activeBills = (mb?.bills || []).filter(isIncluded);
    let totalBal = 0;
    let aprWeightedNumerator = 0;
    let aprWeightedDenominator = 0;
    let simpleAprSum = 0;
    let simpleAprCount = 0;

    for (const bill of activeBills) {
      const bal = Math.max(0, toNum(bill.currentBalance));
      const apr = Math.max(0, toNum(bill.apr));
      totalBal += bal;
      if (apr > 0) {
        simpleAprSum += apr;
        simpleAprCount++;
        if (bal > 0) {
          aprWeightedNumerator += bal * apr;
          aprWeightedDenominator += bal;
        }
      }
    }

    totalBal = round2(totalBal);
    if (baselineTotalBalance === 0 && totalBal > 0) {
      baselineTotalBalance = totalBal;
    }

    const weightedApr =
      aprWeightedDenominator > 0
        ? round2(aprWeightedNumerator / aprWeightedDenominator)
        : simpleAprCount > 0
        ? round2(simpleAprSum / simpleAprCount)
        : null;

    const index = baselineTotalBalance > 0 ? round2((totalBal / baselineTotalBalance) * 100) : null;
    weightedAprByMonth.push({ month: ym, weightedApr });
    portfolioIndexByMonth.push({ month: ym, totalBalance: totalBal, index, weightedApr });
  }

  const startYM =
    anchorMonth && monthlyBudgets[anchorMonth]
      ? anchorMonth
      : monthsAsc[monthsAsc.length - 1] || '';
  const anchorBills = (monthlyBudgets[startYM]?.bills || []).filter(
    (b) => isIncluded(b) && toNum(b.currentBalance) > 0
  );

  let shortTermPayoffCount = 0;
  const simAccounts = anchorBills.map((bill) => {
    const path = buildPayoffPathSeries(bill, startYM, 24);
    if (path.applicable) shortTermPayoffCount++;
    const proposed = round2(Math.max(0, toNum(bill.proposedAmount)));
    const paid = round2(Math.max(0, toNum(bill.paidAmount)));
    const due = round2(Math.max(0, toNum(bill.amount)));
    return {
      balance: round2(Math.max(0, toNum(bill.currentBalance))),
      apr: Math.max(0, toNum(bill.apr)),
      payment: proposed > 0 ? proposed : paid > 0 ? paid : due,
    };
  });

  // Check if combined filtered balances can reach $0 within 24 months under current payments
  const anchorTotal = round2(simAccounts.reduce((s, a) => s + a.balance, 0));
  const normBase = baselineTotalBalance > 0 ? baselineTotalBalance : anchorTotal || 1;
  const simPoints: { month: string; balance: number; index: number; weightedApr: number | null }[] = [];
  let applicable = false;
  let payoffMonths: number | null = null;
  let payoffMonth: string | null = null;

  if (anchorTotal > 0 && startYM) {
    const calcWeightedApr = () => {
      let num = 0;
      let den = 0;
      for (const a of simAccounts) {
        if (a.balance > 0 && a.apr > 0) {
          num += a.balance * a.apr;
          den += a.balance;
        }
      }
      return den > 0 ? round2(num / den) : 0;
    };

    simPoints.push({
      month: startYM,
      balance: anchorTotal,
      index: round2((anchorTotal / normBase) * 100),
      weightedApr: calcWeightedApr(),
    });

    for (let m = 1; m <= 24; m++) {
      let monthTotal = 0;
      for (const acc of simAccounts) {
        if (acc.balance <= 0) continue;
        const r = acc.apr / 100 / 12;
        const interest = round2(acc.balance * r);
        const pay = acc.payment > 0 ? acc.payment : 0;
        if (pay <= 0) {
          acc.balance = round2(acc.balance + interest);
        } else if (acc.balance + interest <= pay) {
          acc.balance = 0;
        } else {
          acc.balance = round2(Math.max(0, acc.balance + interest - pay));
        }
        monthTotal += acc.balance;
      }
      monthTotal = round2(monthTotal);
      const month = addMonthsYM(startYM, m);
      simPoints.push({
        month,
        balance: monthTotal,
        index: round2((monthTotal / normBase) * 100),
        weightedApr: calcWeightedApr(),
      });
      if (monthTotal <= 0.01) {
        applicable = true;
        payoffMonths = m;
        payoffMonth = month;
        break;
      }
    }
  }

  const latestWeightedApr =
    [...weightedAprByMonth].reverse().find((w) => w.weightedApr !== null)?.weightedApr ?? null;

  return {
    weightedAprByMonth,
    portfolioIndexByMonth,
    baselineTotalBalance,
    latestWeightedApr,
    eligiblePayoffBillsCount: anchorBills.length,
    shortTermPayoffCount,
    portfolioZeroPath: {
      applicable,
      payoffMonths,
      payoffMonth,
      points: applicable ? simPoints : [],
    },
  };
}

export interface FixedPaymentSchedule {
  payoffMonths: number | null;
  payoffMonth: string | null;
  totalInterest: number | null;
  totalPaid: number | null;
}

/**
 * Simulates paying a fixed monthly amount until $0 balance (capped at maxMonths).
 */
export function simulateFixedPaymentSchedule(
  balance: number,
  apr: number,
  monthlyPayment: number,
  startMonth: string,
  maxMonths: number = 360
): FixedPaymentSchedule {
  const startBal = round2(Math.max(0, balance));
  if (startBal <= 0) {
    return { payoffMonths: 0, payoffMonth: startMonth, totalInterest: 0, totalPaid: 0 };
  }
  const pmt = round2(Math.max(0, monthlyPayment));
  const r = Math.max(0, apr) / 100 / 12;
  const firstInt = round2(startBal * r);
  if (pmt <= 0 || pmt <= firstInt) {
    return { payoffMonths: null, payoffMonth: null, totalInterest: null, totalPaid: null };
  }

  let bal = startBal;
  let totalInterest = 0;
  let totalPaid = 0;
  for (let m = 1; m <= maxMonths; m++) {
    const interest = round2(bal * r);
    totalInterest = round2(totalInterest + interest);
    if (bal + interest <= pmt) {
      totalPaid = round2(totalPaid + bal + interest);
      return {
        payoffMonths: m,
        payoffMonth: addMonthsYM(startMonth, m),
        totalInterest,
        totalPaid,
      };
    }
    bal = round2(bal + interest - pmt);
    totalPaid = round2(totalPaid + pmt);
  }
  return { payoffMonths: null, payoffMonth: null, totalInterest: null, totalPaid: null };
}

/**
 * Exact monthly payment guaranteed to pay off a balance within `targetMonths`.
 */
export function computeRequiredPaymentForMonths(
  balance: number,
  apr: number,
  targetMonths: number
): number {
  const startBal = round2(Math.max(0, balance));
  if (startBal <= 0 || targetMonths <= 0) return 0;
  const r = Math.max(0, apr) / 100 / 12;
  let pmt =
    r === 0
      ? round2(startBal / targetMonths)
      : round2((startBal * r) / (1 - Math.pow(1 + r, -targetMonths)));
  // Ensure cent rounding never pushes payoff to targetMonths + 1
  const check = simulateFixedPaymentSchedule(startBal, apr, pmt, '2026-01', targetMonths);
  if (check.payoffMonths === null || check.payoffMonths > targetMonths) {
    pmt = round2(pmt + 0.02);
  }
  return pmt;
}

export interface PayoffTargetOption {
  months: number;
  payoffMonth: string;
  requiredMonthlyPayment: number;
  extraOverCurrent: number;
  extraOverMinimum: number;
  totalInterest: number;
  interestSavedVsCurrent: number | null;
  interestSavedVsMinimum: number | null;
}

export interface BillPayoffOptionsAnalysis {
  startMonth: string;
  balance: number;
  apr: number;
  monthlyInterest: number;
  minimumDue: number;
  currentPayment: number;
  minimumSchedule: FixedPaymentSchedule;
  currentSchedule: FixedPaymentSchedule;
  targets: PayoffTargetOption[];
}

/**
 * Breaks down how to pay off an individual bill in <= 24 months (24, 18, 12 month horizons)
 * alongside total interest and savings vs making minimum or current payments.
 */
export function analyzeBillPayoffOptions(
  bill: Pick<BillRecord, 'currentBalance' | 'apr' | 'amount' | 'paidAmount' | 'proposedAmount'>,
  startMonth: string
): BillPayoffOptionsAnalysis {
  const balance = round2(Math.max(0, toNum(bill.currentBalance)));
  const apr = Math.max(0, toNum(bill.apr));
  const monthlyInterest = round2((balance * apr) / 100 / 12);
  const minimumDue = round2(Math.max(0, toNum(bill.amount)));
  const proposed = round2(Math.max(0, toNum(bill.proposedAmount)));
  const paid = round2(Math.max(0, toNum(bill.paidAmount)));
  const currentPayment = proposed > 0 ? proposed : paid > 0 ? paid : minimumDue;

  const minimumSchedule = simulateFixedPaymentSchedule(balance, apr, minimumDue, startMonth);
  const currentSchedule = simulateFixedPaymentSchedule(balance, apr, currentPayment, startMonth);

  const targets: PayoffTargetOption[] = [24, 18, 12].map((months) => {
    const req = computeRequiredPaymentForMonths(balance, apr, months);
    const sched = simulateFixedPaymentSchedule(balance, apr, req, startMonth, months + 1);
    const totalInterest = sched.totalInterest ?? 0;
    return {
      months,
      payoffMonth: addMonthsYM(startMonth, months),
      requiredMonthlyPayment: req,
      extraOverCurrent: round2(Math.max(0, req - currentPayment)),
      extraOverMinimum: round2(Math.max(0, req - minimumDue)),
      totalInterest,
      interestSavedVsCurrent:
        currentSchedule.totalInterest !== null
          ? round2(Math.max(0, currentSchedule.totalInterest - totalInterest))
          : null,
      interestSavedVsMinimum:
        minimumSchedule.totalInterest !== null
          ? round2(Math.max(0, minimumSchedule.totalInterest - totalInterest))
          : null,
    };
  });

  return {
    startMonth,
    balance,
    apr,
    monthlyInterest,
    minimumDue,
    currentPayment,
    minimumSchedule,
    currentSchedule,
    targets,
  };
}

export type PayoffStrategyMode = 'avalanche' | 'snowball' | 'hybrid';

export interface TwoYearBillAllocation {
  id: string;
  name: string;
  type: string;
  apr: number;
  startingBalance: number;
  minimumDue: number;
  monthlyInterest: number;
  required24MoAlone: number;
  extra24MoOverMin: number;
  soloMinPayoffMonths: number | null;
  priorityRank: number;
  paidOffIn24Months: boolean;
  payoffMonths: number | null;
  payoffMonth: string | null;
  endingBalance24: number;
  totalInterestPaid24: number;
  interestSaved24: number;
  freedMinimumCash: number;
  verdict: 'Quick Win (<= 3 mo)' | '1-Yr Payoff Target' | '2-Yr Payoff Target' | 'Partial Paydown' | 'Hold at Minimum';
}

export interface TwoYearStrategyTrajectoryPoint {
  month: string;
  monthOffset: number;
  baselineTotalDebt: number;
  strategyTotalDebt: number;
  freedMinimums: number;
  activeFocusName: string;
}

export interface TwoYearPayoffPlanResult {
  startMonth: string;
  horizonMonths: 12 | 24;
  strategy: PayoffStrategyMode;
  extraMonthlyBudget: number;
  cashFlowAvailable: number;
  rollFreedMinimums: boolean;
  excludeLowAprLoans: boolean;
  startingTargetDebt: number;
  endingBaselineDebt24: number;
  endingStrategyDebt24: number;
  debtEliminated24: number;
  billsPaidOffCount: number;
  totalTargetBillsCount: number;
  freedMonthlyCashAt24: number;
  interestSaved24: number;
  allocations: TwoYearBillAllocation[];
  trajectory: TwoYearStrategyTrajectoryPoint[];
}

/**
 * Simulates paying minimum due on all bills while focusing 100% of available extra budget
 * (plus freed minimums as bills reach $0) on the highest-priority target over 24 months.
 */
export function buildTwoYearPayoffPlan(
  monthData: Pick<MonthlyBudget, 'month' | 'monthlyBudgetFund' | 'monthlyCashUsed' | 'bills'>,
  options: {
    strategy?: PayoffStrategyMode;
    extraMonthlyBudget?: number;
    rollFreedMinimums?: boolean;
    excludeLowAprLoans?: boolean;
    horizonMonths?: 12 | 24;
  } = {}
): TwoYearPayoffPlanResult {
  const startMonth = monthData.month || '2026-12';
  const horizonMonths: 12 | 24 = options.horizonMonths === 12 ? 12 : 24;
  const strategy: PayoffStrategyMode = options.strategy || 'avalanche';
  const rollFreedMinimums = options.rollFreedMinimums !== false;
  const excludeLowAprLoans = options.excludeLowAprLoans !== false;
  const summary = calculateMonthSummary(monthData);
  const cashFlowAvailable = round2(Math.max(0, summary.cashFlow));
  const extraMonthlyBudget =
    options.extraMonthlyBudget !== undefined
      ? round2(Math.max(0, options.extraMonthlyBudget))
      : cashFlowAvailable;

  const isLowAprLoan = (b: BillRecord) => b.type === 'Loan' && toNum(b.apr) > 0 && toNum(b.apr) <= 12;

  const rawDebts = (monthData.bills || []).filter((b) => {
    const bal = toNum(b.currentBalance);
    if (bal <= 0 || b.status === 'Paid Off') return false;
    if (excludeLowAprLoans && isLowAprLoan(b)) return false;
    return true;
  });

  // Sort according to user's payoff strategy preference
  const sorted = [...rawDebts].sort((a, b) => {
    const balA = toNum(a.currentBalance);
    const balB = toNum(b.currentBalance);
    const aprA = toNum(a.apr);
    const aprB = toNum(b.apr);
    if (strategy === 'snowball') {
      return balA - balB || aprB - aprA;
    }
    if (strategy === 'hybrid') {
      // Quick wins (balance <= $1,000) first sorted by smallest balance, then highest APR
      const aQuick = balA <= 1000 ? 0 : 1;
      const bQuick = balB <= 1000 ? 0 : 1;
      if (aQuick !== bQuick) return aQuick - bQuick;
      if (aQuick === 0) return balA - balB;
      return aprB - aprA || balA - balB;
    }
    // Avalanche: highest APR first, smallest balance breaks ties
    return aprB - aprA || balA - balB;
  });

  interface SimAccount {
    bill: BillRecord;
    rank: number;
    apr: number;
    minDue: number;
    startBal: number;
    baseBal: number;
    stratBal: number;
    baseInterest: number;
    stratInterest: number;
    paidOffMonth: number | null;
  }

  const accounts: SimAccount[] = sorted.map((bill, idx) => {
    const startBal = round2(Math.max(0, toNum(bill.currentBalance)));
    const apr = Math.max(0, toNum(bill.apr));
    const minDue = round2(Math.max(0, toNum(bill.amount)));
    return {
      bill,
      rank: idx + 1,
      apr,
      minDue,
      startBal,
      baseBal: startBal,
      stratBal: startBal,
      baseInterest: 0,
      stratInterest: 0,
      paidOffMonth: null,
    };
  });

  const startingTargetDebt = round2(accounts.reduce((s, a) => s + a.startBal, 0));
  const trajectory: TwoYearStrategyTrajectoryPoint[] = [
    {
      month: startMonth,
      monthOffset: 0,
      baselineTotalDebt: startingTargetDebt,
      strategyTotalDebt: startingTargetDebt,
      freedMinimums: 0,
      activeFocusName: accounts[0]?.bill.name || 'None',
    },
  ];

  for (let m = 1; m <= horizonMonths; m++) {
    // Step 1: Minimums-only baseline
    for (const acc of accounts) {
      if (acc.baseBal <= 0) continue;
      const r = acc.apr / 100 / 12;
      const interest = round2(acc.baseBal * r);
      acc.baseInterest = round2(acc.baseInterest + interest);
      const duePay = acc.minDue;
      if (acc.baseBal + interest <= duePay) {
        acc.baseBal = 0;
      } else {
        acc.baseBal = round2(Math.max(0, acc.baseBal + interest - duePay));
      }
    }

    // Step 2: Strategy minimums pass + compute freed minimums from previously cleared bills
    let freedThisMonth = 0;
    for (const acc of accounts) {
      if (acc.stratBal <= 0) {
        freedThisMonth = round2(freedThisMonth + acc.minDue);
        continue;
      }
      const r = acc.apr / 100 / 12;
      const interest = round2(acc.stratBal * r);
      acc.stratInterest = round2(acc.stratInterest + interest);
      if (acc.stratBal + interest <= acc.minDue) {
        freedThisMonth = round2(freedThisMonth + (acc.minDue - (acc.stratBal + interest)));
        acc.stratBal = 0;
        if (acc.paidOffMonth === null) acc.paidOffMonth = m;
      } else {
        acc.stratBal = round2(Math.max(0, acc.stratBal + interest - acc.minDue));
      }
    }

    // Step 3: Allocate extra pool + rolled minimums to priority targets in order
    let extraPool = round2(extraMonthlyBudget + (rollFreedMinimums ? freedThisMonth : 0));
    const activeTarget = accounts.find((a) => a.stratBal > 0)?.bill.name || 'All Clear!';

    for (const acc of accounts) {
      if (extraPool <= 0) break;
      if (acc.stratBal <= 0) continue;
      if (extraPool >= acc.stratBal) {
        extraPool = round2(extraPool - acc.stratBal);
        acc.stratBal = 0;
        if (acc.paidOffMonth === null) acc.paidOffMonth = m;
      } else {
        acc.stratBal = round2(acc.stratBal - extraPool);
        extraPool = 0;
      }
    }

    const totalBase = round2(accounts.reduce((s, a) => s + a.baseBal, 0));
    const totalStrat = round2(accounts.reduce((s, a) => s + a.stratBal, 0));
    const totalFreed = round2(
      accounts.filter((a) => a.stratBal <= 0).reduce((s, a) => s + a.minDue, 0)
    );

    trajectory.push({
      month: addMonthsYM(startMonth, m),
      monthOffset: m,
      baselineTotalDebt: totalBase,
      strategyTotalDebt: totalStrat,
      freedMinimums: totalFreed,
      activeFocusName: activeTarget,
    });
  }

  const allocations: TwoYearBillAllocation[] = accounts.map((acc) => {
    const monthlyInterest = round2((acc.startBal * acc.apr) / 100 / 12);
    const reqHorizon = computeRequiredPaymentForMonths(acc.startBal, acc.apr, horizonMonths);
    const soloMin = simulateFixedPaymentSchedule(acc.startBal, acc.apr, acc.minDue, startMonth);
    const paidOff = acc.paidOffMonth !== null;
    const targetLabel = horizonMonths === 12 ? '1-Yr Payoff Target' : '2-Yr Payoff Target';
    const verdict: TwoYearBillAllocation['verdict'] =
      paidOff && (acc.paidOffMonth || 99) <= 3
        ? 'Quick Win (<= 3 mo)'
        : paidOff
        ? targetLabel
        : acc.stratBal < acc.startBal * 0.85
        ? 'Partial Paydown'
        : 'Hold at Minimum';

    return {
      id: acc.bill.id,
      name: acc.bill.name,
      type: acc.bill.type,
      apr: acc.apr,
      startingBalance: acc.startBal,
      minimumDue: acc.minDue,
      monthlyInterest,
      required24MoAlone: reqHorizon,
      extra24MoOverMin: round2(Math.max(0, reqHorizon - acc.minDue)),
      soloMinPayoffMonths: soloMin.payoffMonths,
      priorityRank: acc.rank,
      paidOffIn24Months: paidOff,
      payoffMonths: acc.paidOffMonth,
      payoffMonth: acc.paidOffMonth !== null ? addMonthsYM(startMonth, acc.paidOffMonth) : null,
      endingBalance24: acc.stratBal,
      totalInterestPaid24: acc.stratInterest,
      interestSaved24: round2(Math.max(0, acc.baseInterest - acc.stratInterest)),
      freedMinimumCash: paidOff ? acc.minDue : 0,
      verdict,
    };
  });

  const endingBaselineDebt24 = trajectory[trajectory.length - 1]?.baselineTotalDebt ?? startingTargetDebt;
  const endingStrategyDebt24 = trajectory[trajectory.length - 1]?.strategyTotalDebt ?? startingTargetDebt;
  const totalBaseInterest = round2(accounts.reduce((s, a) => s + a.baseInterest, 0));
  const totalStratInterest = round2(accounts.reduce((s, a) => s + a.stratInterest, 0));

  return {
    startMonth,
    horizonMonths,
    strategy,
    extraMonthlyBudget,
    cashFlowAvailable,
    rollFreedMinimums,
    excludeLowAprLoans,
    startingTargetDebt,
    endingBaselineDebt24,
    endingStrategyDebt24,
    debtEliminated24: round2(Math.max(0, startingTargetDebt - endingStrategyDebt24)),
    billsPaidOffCount: allocations.filter((a) => a.paidOffIn24Months).length,
    totalTargetBillsCount: allocations.length,
    freedMonthlyCashAt24: round2(
      allocations.filter((a) => a.paidOffIn24Months).reduce((s, a) => s + a.minimumDue, 0)
    ),
    interestSaved24: round2(Math.max(0, totalBaseInterest - totalStratInterest)),
    allocations,
    trajectory,
  };
}

const KNOWN_TICKERS: [RegExp, string][] = [
  [/green\s*sky/i, 'GSKY'],
  [/amex\s*centurion/i, 'ACEN'],
  [/american\s*express/i, 'AMEX'],
  [/bank\s*of\s*america/i, 'BOA'],
  [/amazon/i, 'AMZN'],
  [/lowe/i, 'LOWE'],
  [/apple/i, 'AAPL'],
  [/citi\s*simplicity/i, 'CITI-S'],
  [/citi\s*bank/i, 'CITI-M'],
  [/key\s*bank/i, 'KEYB'],
  [/best\s*buy/i, 'BBY'],
  [/wells\s*fargo/i, 'WFC'],
  [/citizen/i, 'CFG'],
  [/quicksilver|capone/i, 'COF'],
  [/care\s*credit/i, 'CARE'],
  [/third\s*federal/i, 'TFED'],
  [/barclay/i, 'BARC'],
  [/bj/i, 'BJ'],
  [/fios/i, 'FIOS'],
  [/verizon/i, 'VZ'],
  [/youtube/i, 'YTTV'],
  [/yorktown/i, 'YTAX'],
];

/**
 * Maps a bill or card name into a concise uppercase stock-style ticker badge for chart end-labels.
 */
export function formatBillTicker(name: string): string {
  const clean = String(name || '').trim();
  for (const [pattern, ticker] of KNOWN_TICKERS) {
    if (pattern.test(clean)) return ticker;
  }
  const words = clean.replace(/[^a-z0-9\s]/gi, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return words.slice(0, 4).map((w) => w[0]).join('').toUpperCase();
  }
  return (words[0] || 'BILL').slice(0, 5).toUpperCase();
}

/**
 * De-overlaps vertical chart end-label Y coordinates so adjacent series tickers stay legible.
 */
export function resolveEndLabelPositions<T extends { id: string; idealY: number }>(
  items: T[],
  minGap: number = 19,
  minY: number = 18,
  maxY: number = 250
): Map<string, number> {
  const sorted = [...items].sort((a, b) => a.idealY - b.idealY);
  const ys = sorted.map((it) => Math.max(minY, Math.min(maxY, it.idealY)));

  for (let i = 1; i < ys.length; i++) {
    if (ys[i] - ys[i - 1] < minGap) {
      ys[i] = ys[i - 1] + minGap;
    }
  }

  if (ys.length > 0 && ys[ys.length - 1] > maxY) {
    ys[ys.length - 1] = maxY;
    for (let i = ys.length - 2; i >= 0; i--) {
      if (ys[i + 1] - ys[i] < minGap) {
        ys[i] = ys[i + 1] - minGap;
      }
    }
  }

  const out = new Map<string, number>();
  sorted.forEach((it, i) => {
    out.set(it.id, round2(Math.max(minY, Math.min(maxY, ys[i]))));
  });
  return out;
}

export interface ScenarioOtherCardRow {
  id: string;
  name: string;
  status: string;
  apr: number;
  currentBalance: number;
  dueAmount: number;
  trueMinimum: number;
  hasTrueMinEntry: boolean;
  paidAmount: number;
  freedAmount: number; // positive = Due $ > True Min $
  remainingMinToPay: number;
  hidden: boolean;
}

export interface MonthlyPayoffScenarioResult {
  month: string;
  selectedCard: {
    id: string;
    name: string;
    type: string;
    status: string;
    apr: number;
    currentBalance: number;
    dueAmount: number;
    trueMinimum: number;
    paidAmount: number;
    monthlyInterest: number;
  } | null;
  allCards: BillRecord[];
  otherCards: ScenarioOtherCardRow[];
  monthlyBudgetFund: number;
  cashUsedReserve: number;
  cashFlowReserve: number;
  unexpectedHoldback: number;
  includeCashFlowReserve: boolean;
  includeCashUsedReserve: boolean;
  nonCardBillsTotal: number;
  otherCardsDueTotal: number;
  otherCardsTrueMinTotal: number;
  freedFromOtherCards: number;
  basePayableForSelectedCard: number;
  extraBufferAdded: number;
  maxPayableForSelectedCard: number;
  remainingMonthPayable: number;
  canPayOffInFullThisMonth: boolean;
  payoffMonthsAtScenarioPace: number | null;
  payoffMonthAtScenarioPace: string | null;
  projectedBalanceAfterPayment: number;
  principalApplied: number;
  unusedSurplusAfterPayoff: number;
}

/**
 * Computes a single-month focused payoff scenario for a user-selected credit card:
 * - Other credit/merchant cards use their True Min $ (falling back to Due $ if unset)
 * - Redirects freed card budget (plus optional Cash Flow / Cash Used reserves intended for unexpected bills)
 *   into the selected credit card to determine the exact payable amount and payoff impact.
 */
export function buildMonthlyPayoffScenario(
  monthData: Pick<MonthlyBudget, 'month' | 'monthlyBudgetFund' | 'monthlyCashUsed' | 'bills'>,
  selectedCardId?: string,
  options: {
    includeCashFlowReserve?: boolean;
    includeCashUsedReserve?: boolean;
    unexpectedHoldback?: number;
  } = {}
): MonthlyPayoffScenarioResult {
  const month = monthData.month || '2026-12';
  const summary = calculateMonthSummary(monthData);
  const bills = monthData.bills || [];
  const allCards = bills
    .filter(
      (b) =>
        (b.type === 'Credit Card' || b.type === 'Merchant Card') &&
        toNum(b.currentBalance) > 0 &&
        b.status !== 'Paid Off'
    )
    .sort((a, b) => toNum(b.apr) - toNum(a.apr) || toNum(a.currentBalance) - toNum(b.currentBalance));

  const target =
    (selectedCardId ? allCards.find((c) => c.id === selectedCardId) : undefined) ||
    allCards[0] ||
    null;

  const cashUsedReserve = round2(Math.max(0, toNum(monthData.monthlyCashUsed ?? DEFAULT_ADMIN_CASH_USED)));
  const cashFlowReserve = round2(Math.max(0, summary.cashFlow));
  const includeCashFlowReserve = Boolean(options.includeCashFlowReserve);
  const includeCashUsedReserve = Boolean(options.includeCashUsedReserve);
  const unexpectedHoldback = round2(Math.max(0, toNum(options.unexpectedHoldback)));

  const otherCardsRaw = target ? allCards.filter((c) => c.id !== target.id) : allCards;
  const otherCards: ScenarioOtherCardRow[] = otherCardsRaw.map((c) => {
    const dueAmount = round2(Math.max(0, toNum(c.amount)));
    const hasTrueMinEntry =
      c.trueMinimum !== undefined &&
      c.trueMinimum !== null &&
      String(c.trueMinimum).trim() !== '' &&
      toNum(c.trueMinimum) > 0;
    const trueMinimum = hasTrueMinEntry ? round2(toNum(c.trueMinimum)) : dueAmount;
    const paidAmount = round2(Math.max(0, toNum(c.paidAmount)));
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      apr: Math.max(0, toNum(c.apr)),
      currentBalance: round2(Math.max(0, toNum(c.currentBalance))),
      dueAmount,
      trueMinimum,
      hasTrueMinEntry,
      paidAmount,
      freedAmount: round2(dueAmount - trueMinimum),
      remainingMinToPay: c.status === 'Paid' ? 0 : round2(Math.max(0, trueMinimum - paidAmount)),
      hidden: Boolean(c.hidden),
    };
  });

  const nonCardBillsTotal = round2(
    bills
      .filter((b) => b.type !== 'Credit Card' && b.type !== 'Merchant Card' && b.status !== 'Paid Off')
      .reduce((sum, b) => sum + toNum(b.amount), 0)
  );

  const otherCardsDueTotal = round2(otherCards.reduce((s, c) => s + c.dueAmount, 0));
  const otherCardsTrueMinTotal = round2(otherCards.reduce((s, c) => s + c.trueMinimum, 0));
  const freedFromOtherCards = round2(otherCardsDueTotal - otherCardsTrueMinTotal);

  const targetDue = target ? round2(Math.max(0, toNum(target.amount))) : 0;
  const basePayableForSelectedCard = round2(Math.max(0, targetDue + freedFromOtherCards));

  const optionalPoolRaw = round2(
    (includeCashFlowReserve ? cashFlowReserve : 0) + (includeCashUsedReserve ? cashUsedReserve : 0)
  );
  const extraBufferAdded = round2(Math.max(0, optionalPoolRaw - unexpectedHoldback));
  const maxPayableForSelectedCard = round2(basePayableForSelectedCard + extraBufferAdded);

  // Mid-month view: only unpaid cards still have Due $ / True Min $ remaining to reallocate right now
  const remainingUnpaidFreed = round2(
    otherCards
      .filter((c) => c.status !== 'Paid')
      .reduce((s, c) => s + round2(Math.max(0, c.dueAmount) - c.remainingMinToPay), 0)
  );
  const targetRemainingDue =
    target && target.status !== 'Paid'
      ? round2(Math.max(0, targetDue - toNum(target.paidAmount)))
      : 0;
  const remainingMonthPayable = round2(Math.max(0, targetRemainingDue + remainingUnpaidFreed) + extraBufferAdded);

  if (!target) {
    return {
      month,
      selectedCard: null,
      allCards,
      otherCards,
      monthlyBudgetFund: summary.monthlyBudgetFund,
      cashUsedReserve,
      cashFlowReserve,
      unexpectedHoldback,
      includeCashFlowReserve,
      includeCashUsedReserve,
      nonCardBillsTotal,
      otherCardsDueTotal,
      otherCardsTrueMinTotal,
      freedFromOtherCards,
      basePayableForSelectedCard: 0,
      extraBufferAdded,
      maxPayableForSelectedCard: 0,
      remainingMonthPayable: 0,
      canPayOffInFullThisMonth: false,
      payoffMonthsAtScenarioPace: null,
      payoffMonthAtScenarioPace: null,
      projectedBalanceAfterPayment: 0,
      principalApplied: 0,
      unusedSurplusAfterPayoff: 0,
    };
  }

  const targetBal = round2(Math.max(0, toNum(target.currentBalance)));
  const targetApr = Math.max(0, toNum(target.apr));
  const targetTrueMin =
    target.trueMinimum !== undefined && toNum(target.trueMinimum) > 0
      ? round2(toNum(target.trueMinimum))
      : targetDue;
  const monthlyInterest = round2((targetBal * targetApr) / 100 / 12);
  const principalApplied = round2(
    Math.min(targetBal, Math.max(0, maxPayableForSelectedCard - monthlyInterest))
  );
  const projectedBalanceAfterPayment = round2(Math.max(0, targetBal - principalApplied));
  const totalNeededForFullPayoff = round2(targetBal + monthlyInterest);
  const canPayOffInFullThisMonth = maxPayableForSelectedCard >= totalNeededForFullPayoff;
  const unusedSurplusAfterPayoff = canPayOffInFullThisMonth
    ? round2(maxPayableForSelectedCard - totalNeededForFullPayoff)
    : 0;

  const sched = simulateFixedPaymentSchedule(targetBal, targetApr, maxPayableForSelectedCard, month);

  return {
    month,
    selectedCard: {
      id: target.id,
      name: target.name,
      type: target.type,
      status: target.status,
      apr: targetApr,
      currentBalance: targetBal,
      dueAmount: targetDue,
      trueMinimum: targetTrueMin,
      paidAmount: round2(Math.max(0, toNum(target.paidAmount))),
      monthlyInterest,
    },
    allCards,
    otherCards,
    monthlyBudgetFund: summary.monthlyBudgetFund,
    cashUsedReserve,
    cashFlowReserve,
    unexpectedHoldback,
    includeCashFlowReserve,
    includeCashUsedReserve,
    nonCardBillsTotal,
    otherCardsDueTotal,
    otherCardsTrueMinTotal,
    freedFromOtherCards,
    basePayableForSelectedCard,
    extraBufferAdded,
    maxPayableForSelectedCard,
    remainingMonthPayable,
    canPayOffInFullThisMonth,
    payoffMonthsAtScenarioPace: sched.payoffMonths,
    payoffMonthAtScenarioPace: sched.payoffMonth,
    projectedBalanceAfterPayment,
    principalApplied,
    unusedSurplusAfterPayoff,
  };
}
