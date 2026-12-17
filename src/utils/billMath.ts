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
    (patch.paidAmount !== undefined || patch.previousBalance !== undefined)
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
    patch.paidDate !== undefined;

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
