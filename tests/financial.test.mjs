import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeBillPayoffOptions,
  applyBillFieldPatch,
  applyRecurringObligationsForMonth,
  buildIndexedBalanceSeries,
  buildMonthlyPayoffScenario,
  buildPaymentAnalysis,
  buildPayoffPathSeries,
  buildPortfolioAnalyticsSeries,
  buildTwoYearPayoffPlan,
  calculateBillRowMetrics,
  calculateMonthSummary,
  copyMonthForward,
  filterUpToCurrentMonth,
  formatBillTicker,
  isBillPaymentComplete,
  resolveEndLabelPositions,
  shouldDefaultHidden,
  sortBillsByDueDate,
} from '../src/utils/billMath.ts';
import { escapeCSVCell, escapeHTML } from '../src/utils/money.ts';
import { nextSortState, sortArrow, sortByColumn } from '../src/utils/tableSort.ts';
import {
  analyzeGaugeZoneProgression,
  analyzeOilReadings,
  buildGaugeCycleSnapshots,
  buildTankProjectionAndYearReport,
  computeAnnualDeliveries,
  computeHDD,
  computeLiveGaugeProjection,
  computeMonthlyUseEstimates,
  computeOilUseIntervals7Day,
  describeDialReading,
  percentToGallons,
} from '../src/utils/oilMath.ts';
import {
  analyzeSpendingAnomalies,
  classifyBankTransaction,
  findNewHospitalPaymentsFromTransactions,
  matchesCompoundSearch,
  summarizeCreditCardProgress,
  summarizeIrregularPlan,
  summarizeSpending,
} from '../src/utils/spendingMath.ts';
import { summarizeSqliteQueryOutcome } from '../src/utils/querySummary.ts';

test('Admin month summary handles hidden bills, Paid Off, externally paid $0, and cash flow', () => {
  const month = {
    month: '2026-12',
    monthlyBudgetFund: 5000,
    monthlyCashUsed: 1000,
    bills: [
      {
        id: '1',
        name: 'Citi Simplicity',
        type: 'Credit Card',
        apr: '18',
        amount: 120,
        previousBalance: 4900,
        currentBalance: 4797.3,
        proposedAmount: 0,
        creditLimit: 10000,
        paidAmount: 120,
        transactionNumber: 'TX1',
        due: '2026-12-02',
        paidDate: '2026-12-02',
        status: 'Paid',
        statusTracksPaidDate: true,
        notes: '',
        specialNote: '',
        observation: '',
        hidden: false,
      },
      {
        id: '2',
        name: 'YouTube TV',
        type: 'Other',
        apr: '',
        amount: 89.99,
        previousBalance: 0,
        currentBalance: 0,
        proposedAmount: 0,
        creditLimit: 0,
        paidAmount: 0,
        transactionNumber: '',
        due: '2026-12-01',
        paidDate: '',
        status: 'Unpaid',
        statusTracksPaidDate: true,
        notes: '',
        specialNote: '',
        observation: '',
        hidden: true, // hidden bills remain in overall totals
      },
      {
        id: '3',
        name: "BJ's Club",
        type: 'Other',
        apr: '',
        amount: 80,
        previousBalance: 0,
        currentBalance: 0,
        proposedAmount: 0,
        creditLimit: 0,
        paidAmount: 0,
        transactionNumber: '',
        due: '2026-12-02',
        paidDate: '',
        status: 'Paid Off', // Paid Off is not active monthly due
        statusTracksPaidDate: true,
        notes: '',
        specialNote: '',
        observation: '',
        hidden: true,
      },
      {
        id: '4',
        name: 'Home Insurance (Annual Dec 14)',
        type: 'Taxes',
        apr: '',
        amount: 0,
        previousBalance: 0,
        currentBalance: 0,
        proposedAmount: 0,
        creditLimit: 0,
        paidAmount: 0,
        transactionNumber: '',
        due: '2026-12-14',
        paidDate: '2026-12-14',
        status: 'Paid',
        statusTracksPaidDate: true,
        notes: 'Paid from another fund',
        specialNote: '',
        observation: '',
        hidden: false,
        externallyPaid: true,
      },
    ],
  };

  const sum = calculateMonthSummary(month, '2026-12-16');
  assert.equal(sum.totalBills, 209.99); // 120 + 89.99 + 0 (Paid Off excluded)
  assert.equal(sum.paidBills, 120);
  assert.equal(sum.notMarkedPaid, 89.99);
  assert.equal(sum.cashFlow, 3790.01); // 5000 - 209.99 - 1000
  assert.equal(sum.covered, true);
  assert.equal(sum.fundingGap, 0);
  assert.equal(sum.pastDueCount, 1); // YouTube TV due 12-01 < 12-16

  const extMetrics = calculateBillRowMetrics(month.bills[3]);
  assert.equal(extMetrics.payMoreLabel, 'Paid');
});

test('Revolving interest, principal allocation, credit utilization, and zero-balance guard', () => {
  const card = {
    id: 'c1',
    name: 'Amex',
    type: 'Credit Card',
    apr: '24',
    amount: 300,
    previousBalance: 6000,
    currentBalance: 5820,
    proposedAmount: 0,
    creditLimit: 10000,
    paidAmount: 300,
    transactionNumber: '',
    due: '2026-12-20',
    paidDate: '2026-12-15',
    status: 'Paid',
    statusTracksPaidDate: true,
    notes: '',
    specialNote: '',
    observation: '',
    hidden: false,
  };
  const m = calculateBillRowMetrics(card, 'previous');
  // 6000 * 24 / 100 / 12 = 120.00
  assert.equal(m.estimatedInterest, 120);
  assert.equal(m.estimatedPrincipal, 180); // 300 - 120
  assert.equal(m.projectedRemainingBalance, 5820); // 6000 - 180
  assert.equal(m.availableCredit, 4180); // 10000 - 5820
  assert.equal(m.utilization, 58.2);
  assert.equal(m.diff, -180);

  // Zero balance & no credit limit
  const zeroBill = { ...card, previousBalance: 0, currentBalance: 0, creditLimit: 0, paidAmount: 0, amount: 0, status: 'Unpaid' };
  const zm = calculateBillRowMetrics(zeroBill);
  assert.equal(zm.estimatedInterest, 0);
  assert.equal(zm.availableCredit, 0);
  assert.equal(zm.utilization, 0);
});

test('Pre-July 2026 default hidden bills, recurring Yorktown & Insurance, and Copy Forward', () => {
  assert.equal(shouldDefaultHidden({ name: 'YouTube TV', hidden: false }, '2026-06'), true);
  assert.equal(shouldDefaultHidden({ name: 'YouTube TV', hidden: false }, '2026-07'), false);

  const dec2026 = applyRecurringObligationsForMonth([], '2026-12');
  assert.equal(dec2026.length, 1);
  assert.equal(dec2026[0].amount, 0);
  assert.equal(dec2026[0].status, 'Paid');

  const dec2027 = applyRecurringObligationsForMonth([], '2027-12');
  assert.equal(dec2027[0].amount, 3600.72);
  assert.equal(dec2027[0].status, 'Unpaid');

  const jan2027 = applyRecurringObligationsForMonth([], '2027-01');
  assert.equal(jan2027[0].amount, 4275.12);
  assert.equal(jan2027[0].due, '2027-01-31');

  const apr2027 = applyRecurringObligationsForMonth([], '2027-04');
  assert.equal(apr2027[0].amount, 5032.19);
  assert.equal(apr2027[0].due, '2027-04-30');

  const sep2027 = applyRecurringObligationsForMonth([], '2027-09');
  assert.equal(sep2027[0].amount, 4275.11);
  assert.equal(sep2027[0].due, '2027-09-15');

  const copied = copyMonthForward(
    {
      month: '2026-12',
      monthlyBudgetFund: 5000,
      monthlyCashUsed: 1000,
      bills: [
        {
          id: 'b1',
          templateKey: 'seed:chase',
          name: 'Chase',
          type: 'Credit Card',
          apr: '20',
          amount: 200,
          previousBalance: 2000,
          currentBalance: 1850,
          proposedAmount: 50,
          creditLimit: 5000,
          paidAmount: 200,
          transactionNumber: 'TX99',
          due: '2026-12-20',
          paidDate: '2026-12-15',
          status: 'Paid',
          statusTracksPaidDate: true,
          notes: '',
          specialNote: '',
          observation: '',
          hidden: false,
        },
      ],
    },
    '2027-01'
  );
  const chaseJan = copied.bills.find((b) => b.name === 'Chase');
  assert.equal(chaseJan.previousBalance, 1850);
  assert.equal(chaseJan.currentBalance, 1850);
  assert.equal(chaseJan.paidAmount, 0);
  assert.equal(chaseJan.paidDate, '');
  assert.equal(chaseJan.status, 'Unpaid');
  assert.equal(chaseJan.due, '2027-01-20');

  assert.deepEqual(
    filterUpToCurrentMonth(['2026-10', '2026-12', '2027-01', '2027-02'], '2026-12'),
    ['2026-10', '2026-12']
  );
});

test('Indexed Balance Progress uses 100 baseline and respects exclusions', () => {
  const months = {
    '2026-10': {
      month: '2026-10',
      monthlyBudgetFund: 5000,
      monthlyCashUsed: 1000,
      bills: [
        { id: '1', name: 'Amex', type: 'Credit Card', currentBalance: 1000 },
        { id: '2', name: 'Third Federal', type: 'Loan', currentBalance: 5000 },
      ],
    },
    '2026-11': {
      month: '2026-11',
      monthlyBudgetFund: 5000,
      monthlyCashUsed: 1000,
      bills: [
        { id: '1', name: 'Amex', type: 'Credit Card', currentBalance: 800 },
        { id: '2', name: 'Third Federal', type: 'Loan', currentBalance: 4900 },
      ],
    },
  };
  const ser = buildIndexedBalanceSeries(months, ['2026-10', '2026-11'], {
    excludeThirdFederal: true,
    excludeYorktownTaxes: true,
  });
  assert.equal(ser.length, 1);
  assert.equal(ser[0].name, 'Amex');
  assert.equal(ser[0].points[0].index, 100);
  assert.equal(ser[0].points[1].index, 80);
});

test('Heating Oil formulas: 275-gal conversion, Dec 5 to Dec 12 ~30.3 gal drop anomaly, HDD base 65', () => {
  assert.equal(percentToGallons(23.5, 275), 64.63);
  assert.equal(percentToGallons(12.5, 275), 34.38);
  assert.equal(computeHDD(40), 25);
  assert.equal(computeHDD(70), 0);

  const oilAnalysis = analyzeOilReadings({
    capacity: 275,
    deliveries: [],
    readings: [
      { id: 'r1', date: '2026-12-05', time: '08:47', percent: 23.5, note: 'Below 1/4' },
      { id: 'r2', date: '2026-12-12', time: '09:30', percent: 12.5, note: '1/8 mark' },
    ],
    weeklyEstimates: [],
    maintenance: [],
    heatingSystem: {},
    investment: {},
  });
  // Newest first
  const dec12 = oilAnalysis.intervals[0];
  assert.equal(dec12.gallonsUsed, 30.25); // 64.63 - 34.38 = 30.25 (~30.3 gal)
  assert.equal(dec12.isAnomaly, true);
});

test('Heating Oil overview helpers compute 7-day rates, monthly estimates, annual totals, and daily live gauge decay', () => {
  const state = {
    capacity: 275,
    deliveries: [
      { id: 'd1', date: '2025-11-15', gallons: 150, price: 3.2, amount: 480, company: 'Economy' },
      { id: 'd2', date: '2025-12-30', gallons: 135, price: 3.4, amount: 459, company: 'Economy' },
      { id: 'd3', date: '2026-12-15', gallons: 150, price: 3.5, amount: 525, company: 'Economy' },
    ],
    readings: [
      { id: 'r1', date: '2026-11-28', time: '09:00', percent: 26.8, note: '' },
      { id: 'r2', date: '2026-12-05', time: '09:00', percent: 23.5, note: '' },
      { id: 'r3', date: '2026-12-12', time: '09:00', percent: 12.5, note: '' },
      { id: 'r4', date: '2026-12-15', time: '11:30', percent: 60.0, note: '' },
    ],
    weeklyEstimates: [],
    maintenance: [],
    heatingSystem: {},
    investment: {},
  };

  const analysis = analyzeOilReadings(state);
  const bars7d = computeOilUseIntervals7Day(analysis.intervals, 6);
  assert.equal(bars7d.bars.length, 3);
  assert.equal(bars7d.latestInterval?.label, '12-15');
  assert.equal(bars7d.latestInterval?.elapsedDays, 3);

  const monthlyDefault = computeMonthlyUseEstimates(state.deliveries);
  assert.equal(monthlyDefault.year, 2026);
  const monthly2025 = computeMonthlyUseEstimates(state.deliveries, 2025);
  assert.equal(monthly2025.year, 2025);
  const dec2025 = monthly2025.months.find((m) => m.label === 'Dec');
  assert.equal(dec2025?.galPerDay, 2.8); // 29 days at 3.0 gal/day + Dec 30-31 at 0.43 gal/day => 2.8 gal/day

  const annual = computeAnnualDeliveries(state.deliveries, 2026);
  assert.equal(annual.completedYears.length, 1);
  assert.equal(annual.completedYears[0].gallons, 285);
  assert.equal(annual.completedYears[0].cost, 939);
  assert.equal(annual.allYears[0].year, 2026);
  assert.equal(annual.allYears[0].gallons, 150);
  assert.equal(annual.allYears[1].year, 2025);

  const projDay0 = computeLiveGaugeProjection(state, analysis, '2026-12-15');
  const projDay3 = computeLiveGaugeProjection(state, analysis, '2026-12-18');
  assert.equal(projDay0.estimatedGallons, 165);
  assert.equal(projDay0.estimatedPercent, 60);
  assert.ok(projDay3.estimatedGallons < projDay0.estimatedGallons);
  assert.equal(projDay3.daysSinceLastGauge, 3);
  assert.ok(projDay3.reserve25DateISO && projDay3.reserve25DateISO > '2026-12-18');

  // Add Dec 19 reading (~60.0%, 165 gal, range 160-170) and confirm 1/4 -> 1/8 anomaly isolation vs steady upper zone
  const stateWithDec19 = {
    ...state,
    readings: [
      { id: 'r0', date: '2026-11-14', time: '09:30', percent: 37.5, note: '' },
      { id: 'r0b', date: '2026-11-21', time: '08:33', percent: 32.5, note: '' },
      ...state.readings,
      { id: 'r5', date: '2026-12-19', time: '10:03', percent: 60.0, note: '' },
    ],
  };
  const analysisDec19 = analyzeOilReadings(stateWithDec19);
  const zoneProg = analyzeGaugeZoneProgression(analysisDec19.intervals);
  assert.equal(zoneProg.latestDate, '2026-12-19');
  assert.equal(zoneProg.latestPercent, 60);
  assert.equal(zoneProg.gallonsChanged, 0);
  assert.equal(zoneProg.elapsedDays, 4);
  assert.equal(zoneProg.lowerQuarterAnomaly?.date, '2026-12-12');
  assert.equal(zoneProg.recoveredToNormal, true);

  const dial60 = describeDialReading(60, 275);
  assert.equal(dial60.gallons, 165);
  assert.equal(dial60.rangeMin, 160);
  assert.equal(dial60.rangeMax, 170);
  assert.match(dial60.summaryText, /between the 1\/2 mark.*5\/8 mark.*closer to 5\/8/);

  // Weather-aware Dec 15 anomaly calculation metadata for tooltip
  const stateWithWeather = {
    ...state,
    weatherDays: [
      { date: '2026-12-06', meanTempF: 41.9, hdd: 23.1 },
      { date: '2026-12-12', meanTempF: 38.9, hdd: 26.1 },
      { date: '2026-12-13', meanTempF: 40.6, hdd: 24.4 },
      { date: '2026-12-14', meanTempF: 51.7, hdd: 13.3 },
      { date: '2026-12-15', meanTempF: 58.6, hdd: 6.4 },
      { date: '2026-12-19', meanTempF: 33.1, hdd: 31.9 },
    ],
    readings: [
      { id: 'w1', date: '2026-12-05', time: '08:47', percent: 20, note: '' },
      { id: 'w2', date: '2026-12-12', time: '08:55', percent: 15, note: '' },
      { id: 'w3', date: '2026-12-15', time: '11:30', percent: 62, note: '' },
      { id: 'w4', date: '2026-12-19', time: '10:03', percent: 60, note: '' },
    ],
  };
  const weatherBars = computeOilUseIntervals7Day(analyzeOilReadings(stateWithWeather).intervals, 6);
  const dec15Bar = weatherBars.bars.find((b) => b.label === '12-15');
  assert.equal(dec15Bar?.prevGallons, 41.25);
  assert.equal(dec15Bar?.deliveredGallons, 150);
  assert.equal(dec15Bar?.currGallons, 170.5);
  assert.equal(dec15Bar?.gallonsUsed, 20.75);
  assert.equal(dec15Bar?.gallonsPer7Days, 48.4);
  assert.equal(dec15Bar?.avgTempF, 50.3);
  assert.equal(dec15Bar?.avgHDD, 14.7);
  assert.equal(dec15Bar?.unitPricePerGal, 3.5);
  assert.equal(dec15Bar?.dailyCost, 24.22); // 6.92 gal/day * $3.50/gal
  assert.equal(dec15Bar?.intervalCost, 72.63); // 20.75 gal * $3.50/gal
  assert.equal(dec15Bar?.isAnomaly, true);
  assert.match(dec15Bar?.anomalyReason || '', /50\.3°F weather/);

  // Circular snapshot cycling for Previous / Forward gauge buttons
  const sameDaySnapshots = buildGaugeCycleSnapshots(state.readings, 275, projDay0, '2026-12-15');
  assert.equal(sameDaySnapshots.length, 4); // avoids duplicate same-day live snapshot
  assert.equal(sameDaySnapshots[0].isLive, true);
  assert.equal(sameDaySnapshots[0].date, '2026-12-15');
  assert.equal(sameDaySnapshots[1].date, '2026-12-12'); // 1 click Previous moves directly to 12/12

  const laterDaySnapshots = buildGaugeCycleSnapshots(state.readings, 275, projDay3, '2026-12-18');
  assert.equal(laterDaySnapshots.length, 5); // includes auto-adjusted live day + all 4 physical readings
  assert.equal(laterDaySnapshots[0].id, '__live__');
  assert.equal(laterDaySnapshots[1].date, '2026-12-15');

  // Tank projection chart series: dates to 1/4 tank & zero + yearly summary
  const report = buildTankProjectionAndYearReport(state, analysis, projDay0, '2026-12-15', 2026);
  assert.ok(report.quarterTankDateISO && report.quarterTankDateISO > '2026-12-15');
  assert.ok(report.zeroTankDateISO && report.zeroTankDateISO > report.quarterTankDateISO);
  assert.equal(report.selectedYear, 2026);
  assert.equal(report.yearDeliveredGallons, 150);
  assert.ok(report.timelinePoints.some((p) => p.milestone === 'quarter' && p.percent === 25));
  assert.ok(report.timelinePoints.some((p) => p.milestone === 'zero' && p.percent === 0));
});

test('Spending classification excludes debt & transfers from direct spending and escapes CSV/HTML', () => {
  const txs = [
    { id: 't1', date: '2026-12-02', description: 'WHOLEFDS', deposit: null, deduct: -150, balance: 850, category: 'Groceries', kind: 'spending' },
    { id: 't2', date: '2026-12-03', description: 'CHASE CREDIT CRD', deposit: null, deduct: -400, balance: 450, category: 'Credit-card and loan payments', kind: 'debt' },
    { id: 't3', date: '2026-12-04', description: 'ONLINE TRANSFER', deposit: null, deduct: -200, balance: 250, category: 'Own-account transfer', kind: 'transfer' },
  ];
  const s = summarizeSpending(txs, ['Groceries', 'Custom Unused'], {});
  assert.equal(s.directSpending, 150);
  assert.equal(s.debtPayments, 400);
  assert.equal(s.ownAccountTransfers, 200);
  assert.equal(s.totalBankOutflow, 750);
  assert.deepEqual(s.zeroSpendingCategories, ['Custom Unused']);

  const plan = summarizeIrregularPlan([{ name: 'Oil', amount: 500 }], 5000, s.directSpending);
  assert.equal(plan.plannedTotal, 500);
  assert.equal(plan.budgetAfterPlanned, 4500);
  assert.equal(plan.bankDirectSpendingToDate, 150);

  assert.equal(escapeCSVCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeHTML('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(matchesCompoundSearch('ZELLE TO THEODORE A GLANVILLE ON 12/18 REF # W', 'Zelle & Theo'), true);
  assert.equal(matchesCompoundSearch('ZELLE TO PATRICK GLANVILLE', 'Zelle & Theo'), false);
  assert.equal(matchesCompoundSearch('BEST BUY PAYMENT 261217', 'Zelle & Theo | Best Buy'), true);

  assert.deepEqual(classifyBankTransaction('SSA TREAS 310 XXSOC SEC 120926 SSA DERICK GLANVILLE', 2368, null), {
    kind: 'other',
    category: 'Social Security Payment',
  });
  assert.deepEqual(classifyBankTransaction('ATM WITHDRAWAL AUTHORIZED ON 12/15 1342 E Main St NY', null, -600), {
    kind: 'spending',
    category: 'ATM Withdrawal',
  });
  assert.deepEqual(classifyBankTransaction('HOMEGOODS #204 MOHEGAN LAKE NY', null, -70.43), {
    kind: 'spending',
    category: 'Shopping and home',
  });
  assert.deepEqual(classifyBankTransaction('GOLDEN HOUSE RESTA JEFFERSON VAL NY', null, -85.3), {
    kind: 'spending',
    category: 'Dining',
  });
  assert.deepEqual(classifyBankTransaction('DECICCO FAMILY MARKETS JEFFERSON VAL NY', null, -8.89), {
    kind: 'spending',
    category: 'Groceries',
  });
  assert.deepEqual(classifyBankTransaction('PURCHASE NYP MYCHART NEW YORK NY', null, -75), {
    kind: 'spending',
    category: 'Medical',
  });
  assert.deepEqual(classifyBankTransaction('RECURRING PAYMENT NYTIMES DISC* NY', null, -4.07), {
    kind: 'spending',
    category: 'Subscription',
  });
  assert.deepEqual(classifyBankTransaction('Sunrun PURCHASE Derick Glanville', null, -153.19), {
    kind: 'spending',
    category: 'Utilities and subscriptions',
  });
  assert.deepEqual(classifyBankTransaction('BEST BUY PAYMENT 261217 DERICK GLANVILLE', null, -150), {
    kind: 'debt',
    category: 'Credit-card and loan payments',
  });
  assert.deepEqual(classifyBankTransaction('CITIZENSBANK NA CARD PYMT 261221 011500120005', null, -160), {
    kind: 'debt',
    category: 'Credit-card and loan payments',
  });
  assert.deepEqual(classifyBankTransaction('KEY BANK Payment GLANVILLE', null, -150), {
    kind: 'debt',
    category: 'Credit-card and loan payments',
  });

  const wfSync = findNewHospitalPaymentsFromTransactions(
    [
      { id: 'tx-dec', date: '2026-12-22', description: 'WPHospital 9146811026 261221', deposit: null, deduct: -77, balance: 326.27, category: 'Medical', kind: 'spending' },
      { id: 'tx-nyp', date: '2026-12-21', description: 'PURCHASE AUTHORIZED ON 12/19 NYP MYCHART SBO', deposit: null, deduct: -75, balance: 528.82, category: 'Medical', kind: 'spending' },
      { id: 'tx-nov', date: '2026-11-23', description: 'WPHospital 9146811026 261121 Derick Glanville', deposit: null, deduct: -77, balance: 400, category: 'Medical', kind: 'spending' },
      { id: 'tx-jul', date: '2026-07-22', description: 'WPHospital 9146811026 260721 Derick Glanville', deposit: null, deduct: -68.75, balance: 500, category: 'Medical', kind: 'spending' },
    ],
    [
      { id: 'hosp-pmt-oct', date: '2026-10-21', type: 'payment', amount: 77, method: 'Checking x9616', description: 'Automatic payment processed', affectsBalance: true },
      { id: 'hosp-pmt-nov', date: '2026-11-24', type: 'payment', amount: 77, method: 'Withdrawal from checking', description: 'Automatic payment processed', affectsBalance: true },
    ],
    'Checking x9616'
  );
  assert.equal(wfSync.newRecords.length, 1);
  assert.equal(wfSync.newRecords[0].date, '2026-12-22');
  assert.equal(wfSync.newRecords[0].amount, 77);
  assert.equal(wfSync.latestMatchedTx?.id, 'tx-dec');

  const baseline = [
    { id: 'b1', date: '2026-10-05', description: 'PURCHASE AUTHORIZED ON 10/04 HOMESENSE #0018 MOHEGAN LAKE NY', deposit: null, deduct: -22, balance: 900, category: 'Shopping and home', kind: 'spending' },
    { id: 'b2', date: '2026-11-05', description: 'PURCHASE AUTHORIZED ON 11/04 HOMESENSE #0018 MOHEGAN LAKE NY', deposit: null, deduct: -24, balance: 850, category: 'Shopping and home', kind: 'spending' },
    { id: 'b3', date: '2026-11-12', description: 'PURCHASE AUTHORIZED ON 11/11 SHOPRITE MOHEGAN LAKE NY', deposit: null, deduct: -30, balance: 800, category: 'Groceries', kind: 'spending' },
  ];
  const target = [
    { id: 't-dup-1', date: '2026-12-20', description: 'PURCHASE AUTHORIZED ON 12/19 MCDONALD S MOHEGAN NY', deposit: null, deduct: -18.39, balance: 400, category: 'Dining', kind: 'spending' },
    { id: 't-dup-2', date: '2026-12-20', description: 'PURCHASE AUTHORIZED ON 12/20 MCDONALD S MOHEGAN NY', deposit: null, deduct: -18.39, balance: 381.61, category: 'Dining', kind: 'spending' },
    { id: 't-spike', date: '2026-12-21', description: 'PURCHASE AUTHORIZED ON 12/21 HOMESENSE #0018 MOHEGAN LAKE NY', deposit: null, deduct: -373.89, balance: 133.27, category: 'Shopping and home', kind: 'spending' },
    { id: 't-neg', date: '2026-12-21', description: 'CAPITAL ONE ONLINE PMT DERICK GLANVILLE', deposit: null, deduct: -160, balance: -126.73, category: 'Credit-card and loan payments', kind: 'debt' },
    { id: 't-uncat', date: '2026-12-22', description: 'SOME UNKNOWN MERCHANT NY', deposit: null, deduct: -145, balance: 200, category: 'Other / review', kind: 'spending' },
  ];
  const report = analyzeSpendingAnomalies(target, [...baseline, ...target], {});
  assert.equal(report.counts.duplicate >= 1, true);
  assert.equal(report.findings.some((f) => f.subType === 'Merchant Spike' && f.tx.id === 't-spike'), true);
  assert.equal(report.findings.some((f) => f.subType === 'Negative Balance' && f.tx.id === 't-neg'), true);
  assert.equal(report.findings.some((f) => f.subType === 'Uncategorized High Spend' && f.tx.id === 't-uncat'), true);
});

test('summarizeCreditCardProgress computes balance totals, previous-month change, and Admin Diff', () => {
  const prevMonth = {
    month: '2026-11',
    bills: [
      { id: '1', name: 'American Express', type: 'Credit Card', previousBalance: 9000, currentBalance: 8847.96, status: 'Paid', hidden: false },
      { id: '2', name: 'Barclay Uber', type: 'Credit Card', previousBalance: 2600, currentBalance: 2532.11, status: 'Paid', hidden: false },
      { id: '3', name: 'Green Sky', type: 'Loan', previousBalance: 36897, currentBalance: 36612.98, status: 'Paid', hidden: false },
    ],
  };
  const curMonth = {
    month: '2026-12',
    bills: [
      { id: '1', name: 'American Express', type: 'Credit Card', previousBalance: 8845.97, currentBalance: 8182.72, status: 'Paid', hidden: false },
      { id: '2', name: 'Barclay Uber', type: 'Credit Card', previousBalance: 59.81, currentBalance: 55.4, status: 'Paid', hidden: false },
      { id: '3', name: 'Green Sky', type: 'Loan', previousBalance: 36605.59, currentBalance: 36319.33, status: 'Paid', hidden: false },
    ],
  };

  const prog = summarizeCreditCardProgress(curMonth, prevMonth);
  assert.equal(prog.cardsWithBalance, 2);
  assert.equal(prog.recordedBalance, 8238.12); // 8182.72 + 55.40
  assert.equal(prog.changeFromPrevious, -3141.95); // 8238.12 - (8847.96 + 2532.11)
  assert.equal(prog.adminBillDiff, -953.92); // (8182.72 - 8845.97) + (55.40 - 59.81) + (36319.33 - 36605.59)
  assert.equal(prog.rows[0].name, 'American Express');
  assert.equal(prog.rows[0].change, -665.24);
});

test('sortBillsByDueDate orders chronologically and applyBillFieldPatch updates Cur Bal, Diff, and Notes', () => {
  const base = [
    { id: 'b', name: 'Late', due: '2026-12-25' },
    { id: 'c', name: 'No Due', due: '' },
    { id: 'a', name: 'Early', due: '2026-12-03' },
  ];
  const sorted = sortBillsByDueDate(base);
  assert.deepEqual(
    sorted.map((b) => b.id),
    ['a', 'b', 'c']
  );

  // 4906 * 26.49 / 100 / 12 = 108.30 estimated interest
  const citi = {
    id: 'citi',
    name: 'Citi Simplicity',
    type: 'Credit Card',
    apr: '26.49',
    amount: 120,
    previousBalance: 4906,
    currentBalance: 4906,
    proposedAmount: 0,
    creditLimit: 10000,
    paidAmount: 0,
    transactionNumber: '',
    due: '2026-12-02',
    paidDate: '',
    status: 'Unpaid',
    statusTracksPaidDate: true,
    notes: '',
    specialNote: '',
    observation: '',
    hidden: false,
  };

  // Paying 115 (< 108.30 * 1.10 = 119.13) with Trans # and Paid Dt -> Cur Bal = 4906 - 115 + 108.30 = 4899.30, Diff = -6.70, Notes = Pay More
  let updated = applyBillFieldPatch(citi, { paidAmount: 115 });
  assert.equal(updated.currentBalance, 4899.3);
  assert.equal(calculateBillRowMetrics(updated, 'previous').diff, -6.7);
  updated = applyBillFieldPatch(updated, { transactionNumber: 'TX100' });
  assert.equal(updated.notes, ''); // Paid Dt not entered yet
  updated = applyBillFieldPatch(updated, { paidDate: '2026-12-02' });
  assert.equal(updated.status, 'Paid');
  assert.equal(updated.notes, 'Pay More');

  // Paying 217 (>= 119.13) -> Cur Bal = 4906 - 217 + 108.30 = 4797.30, Diff = -108.70, Notes = Good Payment
  const good = applyBillFieldPatch(updated, { paidAmount: 217 });
  assert.equal(good.currentBalance, 4797.3);
  assert.equal(calculateBillRowMetrics(good, 'previous').diff, -108.7);
  assert.equal(good.notes, 'Good Payment');

  // Editing Int. directly recalculates Cur Bal, Diff, effectiveInterest, and Prin Paid
  const manualInt = applyBillFieldPatch(good, { interestPaid: 95 });
  assert.equal(manualInt.currentBalance, 4784); // 4906 - 217 + 95
  const intMetrics = calculateBillRowMetrics(manualInt, 'previous');
  assert.equal(intMetrics.effectiveInterest, 95);
  assert.equal(intMetrics.interestIsEstimate, false);
  assert.equal(intMetrics.effectivePrincipal, 122); // 217 - 95
});

test('isBillPaymentComplete and buildPaymentAnalysis compute exact principal, interest %, and balance reduction', () => {
  const bestBuy = {
    id: 'bb',
    name: 'Best Buy',
    type: 'Credit Card',
    apr: '28.99',
    amount: 100,
    previousBalance: 2281.77,
    currentBalance: 2281.77,
    proposedAmount: 0,
    creditLimit: 5000,
    paidAmount: 0,
    transactionNumber: '',
    due: '2026-12-20',
    paidDate: '',
    status: 'Unpaid',
    statusTracksPaidDate: true,
    notes: '',
    specialNote: '',
    observation: '',
    hidden: false,
  };

  let step1 = applyBillFieldPatch(bestBuy, { paidAmount: 150 });
  assert.equal(isBillPaymentComplete(step1), false);
  let step2 = applyBillFieldPatch(step1, { transactionNumber: 'TX-8821' });
  assert.equal(isBillPaymentComplete(step2), false);
  let step3 = applyBillFieldPatch(step2, { paidDate: '2026-12-16' });
  assert.equal(isBillPaymentComplete(step3), true);

  const analysis = buildPaymentAnalysis(step3);
  assert.equal(analysis.title, 'Payment recorded for Best Buy.');
  assert.equal(analysis.interestAmount, 55.12);
  assert.equal(analysis.interestPercentOfPayment, 37);
  assert.equal(analysis.principalAmount, 94.88);
  assert.equal(analysis.newBalance, 2186.89);
  assert.equal(analysis.balanceReduced, 94.88);
  assert.equal(analysis.meetsTarget, true);
  assert.ok(analysis.narrative.includes('an estimated $55.12 (37%) covers interest at 28.99% APR, leaving $94.88 to reduce principal.'));
  assert.ok(analysis.narrative.includes('Balance: $2,281.77 to $2,186.89 ($94.88 reduced).'));
  assert.ok(analysis.narrative.includes('This payment meets or exceeds that target.'));
});

test('buildPayoffPathSeries and buildPortfolioAnalyticsSeries compute APR and <= 24-month path to zero when applicable', () => {
  const bestBuyPath = buildPayoffPathSeries(
    {
      currentBalance: 2186.89,
      apr: '28.99',
      amount: 100,
      paidAmount: 150,
      proposedAmount: 0,
    },
    '2026-12',
    24
  );

  assert.equal(bestBuyPath.applicable, true);
  assert.equal(bestBuyPath.reason, 'ok');
  assert.equal(bestBuyPath.payoffMonths, 19);
  assert.equal(bestBuyPath.payoffMonth, '2028-07');
  assert.equal(bestBuyPath.points[0].balance, 2186.89);
  assert.equal(bestBuyPath.points[bestBuyPath.points.length - 1].balance, 0);

  // Loan taking > 24 months is marked not applicable
  const longLoan = buildPayoffPathSeries(
    {
      currentBalance: 36319.33,
      apr: '9.99',
      amount: 589,
      paidAmount: 591,
      proposedAmount: 0,
    },
    '2026-12',
    24
  );
  assert.equal(longLoan.applicable, false);
  assert.equal(longLoan.reason, 'exceeds-24-months');
  assert.equal(longLoan.points.length, 0);
  assert.ok(longLoan.required24MonthPayment > 1600);

  // Portfolio analytics across 2 short-term cards computes weighted APR and reaches $0 in <= 24 months
  const months = {
    '2026-11': {
      month: '2026-11',
      monthlyBudgetFund: 5000,
      monthlyCashUsed: 1000,
      bills: [
        { id: '1', name: 'Card A', type: 'Credit Card', apr: '20', currentBalance: 400, amount: 150, paidAmount: 150 },
        { id: '2', name: 'Card B', type: 'Credit Card', apr: '30', currentBalance: 400, amount: 150, paidAmount: 150 },
      ],
    },
    '2026-12': {
      month: '2026-12',
      monthlyBudgetFund: 5000,
      monthlyCashUsed: 1000,
      bills: [
        { id: '1', name: 'Card A', type: 'Credit Card', apr: '20', currentBalance: 256.67, amount: 150, paidAmount: 150 },
        { id: '2', name: 'Card B', type: 'Credit Card', apr: '30', currentBalance: 260, amount: 150, paidAmount: 150 },
      ],
    },
  };

  const analytics = buildPortfolioAnalyticsSeries(months, ['2026-11', '2026-12'], {}, '2026-12');
  assert.equal(analytics.weightedAprByMonth[0].weightedApr, 25);
  assert.equal(analytics.shortTermPayoffCount, 2);
  assert.equal(analytics.portfolioZeroPath.applicable, true);
  assert.equal(analytics.portfolioZeroPath.payoffMonths, 2);
  assert.equal(analytics.portfolioZeroPath.payoffMonth, '2027-02');
});

test('analyzeBillPayoffOptions and buildTwoYearPayoffPlan recommend 2-year targets and minimum-others order', () => {
  // Bank of America $6,896.28 @ 21.74% APR, paying $256 ($220 min)
  const boaOptions = analyzeBillPayoffOptions(
    {
      currentBalance: 6896.28,
      apr: '21.74',
      amount: 220,
      paidAmount: 256,
      proposedAmount: 0,
    },
    '2026-12'
  );
  const tgt24 = boaOptions.targets.find((t) => t.months === 24);
  assert.ok(tgt24);
  assert.equal(tgt24.requiredMonthlyPayment, 356.9);
  assert.equal(tgt24.extraOverCurrent, 100.9);
  assert.equal(tgt24.interestSavedVsCurrent, 981.37);
  assert.equal(tgt24.interestSavedVsMinimum, 1716.88);
  // Guarantee clicking Plot Path for 24-month target strictly qualifies within 24 months
  const plotted24 = buildPayoffPathSeries(
    { currentBalance: 6896.28, apr: '21.74', amount: 220, paidAmount: 256, proposedAmount: tgt24.requiredMonthlyPayment },
    '2026-12',
    24
  );
  assert.equal(plotted24.applicable, true);
  assert.equal(plotted24.payoffMonths, 24);

  // Portfolio plan with surplus cash flow paying minimums on all other bills
  const monthBudget = {
    month: '2026-12',
    monthlyBudgetFund: 5000,
    monthlyCashUsed: 1000,
    bills: [
      { id: 'c1', name: 'Amex Centurion', type: 'Credit Card', apr: '28.74', currentBalance: 142, amount: 50, paidAmount: 16 },
      { id: 'c2', name: 'Lowes', type: 'Merchant Card', apr: '31.99', currentBalance: 1800, amount: 180, paidAmount: 225 },
      { id: 'c3', name: 'Bank of America', type: 'Credit Card', apr: '21.74', currentBalance: 6896.28, amount: 220, paidAmount: 256 },
      { id: 'l1', name: 'Third Federal', type: 'Loan', apr: '5.5', currentBalance: 59590.75, amount: 0, paidAmount: 0 },
    ],
  };

  const avalanche = buildTwoYearPayoffPlan(monthBudget, {
    strategy: 'avalanche',
    extraMonthlyBudget: 500,
    rollFreedMinimums: true,
    excludeLowAprLoans: true,
  });
  assert.equal(avalanche.allocations[0].name, 'Lowes'); // 31.99% highest APR first
  assert.equal(avalanche.allocations[1].name, 'Amex Centurion'); // 28.74% next
  assert.equal(avalanche.billsPaidOffCount, 3);
  assert.ok(avalanche.freedMonthlyCashAt24 >= 450);
  assert.ok(avalanche.interestSaved24 > 500);

  const snowball = buildTwoYearPayoffPlan(monthBudget, {
    strategy: 'snowball',
    extraMonthlyBudget: 500,
    rollFreedMinimums: true,
    excludeLowAprLoans: true,
  });
  assert.equal(snowball.allocations[0].name, 'Amex Centurion'); // $142 smallest balance first -> Quick Win

  const oneYearPlan = buildTwoYearPayoffPlan(monthBudget, {
    strategy: 'avalanche',
    extraMonthlyBudget: 500,
    rollFreedMinimums: true,
    excludeLowAprLoans: true,
    horizonMonths: 12,
  });
  assert.equal(oneYearPlan.horizonMonths, 12);
  assert.equal(oneYearPlan.trajectory.length, 13); // Mo 0 .. Mo 12
  assert.equal(oneYearPlan.trajectory[12].monthOffset, 12);
  assert.equal(oneYearPlan.allocations[0].verdict, 'Quick Win (<= 3 mo)');
  assert.equal(oneYearPlan.allocations[2].verdict, '1-Yr Payoff Target');
  assert.equal(snowball.allocations[0].verdict, 'Quick Win (<= 3 mo)');
});

test('formatBillTicker and resolveEndLabelPositions produce non-overlapping stock-style ticker labels', () => {
  assert.equal(formatBillTicker('Bank of America'), 'BOA');
  assert.equal(formatBillTicker('American Express'), 'AMEX');
  assert.equal(formatBillTicker('Amex Centurion'), 'ACEN');
  assert.equal(formatBillTicker('Amazon - Chase'), 'AMZN');
  assert.equal(formatBillTicker('Apple Card'), 'AAPL');
  assert.equal(formatBillTicker('Citi Simplicity'), 'CITI-S');
  assert.equal(formatBillTicker('Green Sky - Power Siding ($49,145.93)'), 'GSKY');

  const placed = resolveEndLabelPositions(
    [
      { id: 'a', idealY: 120 },
      { id: 'b', idealY: 121 },
      { id: 'c', idealY: 123 },
      { id: 'd', idealY: 25 },
    ],
    20,
    20,
    260
  );
  assert.equal(placed.get('d'), 25);
  assert.ok((placed.get('b') ?? 0) - (placed.get('a') ?? 0) >= 20);
  assert.ok((placed.get('c') ?? 0) - (placed.get('b') ?? 0) >= 20);
});

test('calculateBillRowMetrics computes trueMinimum and trueMinAfterDue and copyMonthForward preserves trueMinimum', () => {
  const unset = calculateBillRowMetrics({
    id: 'u1',
    name: 'Test Card',
    type: 'Credit Card',
    apr: '21.74',
    amount: 220,
    previousBalance: 7025.01,
    currentBalance: 6896.28,
    proposedAmount: 0,
    creditLimit: 17000,
    paidAmount: 256,
    transactionNumber: '',
    due: '2026-12-02',
    paidDate: '2026-12-02',
    status: 'Paid',
    statusTracksPaidDate: true,
    notes: '',
    specialNote: '',
    observation: '',
    hidden: false,
  });
  assert.equal(unset.trueMinimum, null);
  assert.equal(unset.trueMinAfterDue, null);

  const aboveMin = calculateBillRowMetrics({
    id: 'u2',
    name: 'Bank of America',
    type: 'Credit Card',
    apr: '21.74',
    amount: 220,
    trueMinimum: 197,
    previousBalance: 7025.01,
    currentBalance: 6896.28,
    proposedAmount: 0,
    creditLimit: 17000,
    paidAmount: 256,
    transactionNumber: '',
    due: '2026-12-02',
    paidDate: '2026-12-02',
    status: 'Paid',
    statusTracksPaidDate: true,
    notes: '',
    specialNote: '',
    observation: '',
    hidden: false,
  });
  assert.equal(aboveMin.trueMinimum, 197);
  assert.equal(aboveMin.trueMinAfterDue, -23);

  const shortOfMin = calculateBillRowMetrics({
    id: 'u3',
    name: 'High Min Card',
    type: 'Credit Card',
    apr: '28.99',
    amount: 100,
    trueMinimum: 135.5,
    previousBalance: 3000,
    currentBalance: 3000,
    proposedAmount: 0,
    creditLimit: 5000,
    paidAmount: 0,
    transactionNumber: '',
    due: '2026-12-16',
    paidDate: '',
    status: 'Unpaid',
    statusTracksPaidDate: true,
    notes: '',
    specialNote: '',
    observation: '',
    hidden: false,
  });
  assert.equal(shortOfMin.trueMinimum, 135.5);
  assert.equal(shortOfMin.trueMinAfterDue, 35.5);

  const nextMonth = copyMonthForward(
    {
      month: '2026-12',
      monthlyBudgetFund: 5000,
      monthlyCashUsed: 1000,
      bills: [
        {
          id: 'u2',
          name: 'Bank of America',
          type: 'Credit Card',
          apr: '21.74',
          amount: 220,
          trueMinimum: 197,
          previousBalance: 7025.01,
          currentBalance: 6896.28,
          proposedAmount: 0,
          creditLimit: 17000,
          paidAmount: 256,
          transactionNumber: 'TX1',
          due: '2026-12-02',
          paidDate: '2026-12-02',
          status: 'Paid',
          statusTracksPaidDate: true,
          notes: '',
          specialNote: '',
          observation: '',
          hidden: false,
        },
      ],
    },
    '2027-01'
  );
  assert.equal(nextMonth.bills.find((b) => b.name === 'Bank of America')?.trueMinimum, 197);
});

test('buildMonthlyPayoffScenario uses other cards True Min $ and separates Cash Flow / Cash Used unexpected reserves', () => {
  const sampleMonth = {
    month: '2026-12',
    monthlyBudgetFund: 5000,
    monthlyCashUsed: 1000,
    bills: [
      { id: 'c1', name: 'Best Buy', type: 'Merchant Card', apr: '28.99', currentBalance: 900, amount: 100, trueMinimum: 100, paidAmount: 0, status: 'Unpaid' },
      { id: 'c2', name: 'American Express', type: 'Credit Card', apr: '25.74', currentBalance: 8182.72, amount: 422, trueMinimum: 267.19, paidAmount: 0, status: 'Unpaid' },
      { id: 'c3', name: 'Wells Fargo Credit', type: 'Credit Card', apr: '28.74', currentBalance: 2665.56, amount: 160, trueMinimum: 96, paidAmount: 0, status: 'Unpaid' },
      { id: 'c4', name: 'Citi Simplicity', type: 'Credit Card', apr: '26.49', currentBalance: 4797.3, amount: 120, trueMinimum: 154.24, paidAmount: 0, status: 'Unpaid' },
      { id: 'l1', name: 'Green Sky', type: 'Loan', apr: '9.99', currentBalance: 36319.33, amount: 589, trueMinimum: 591, paidAmount: 0, status: 'Unpaid' },
    ],
  };

  // Other cards freed = (422 - 267.19) + (160 - 96) + (120 - 154.24) = 154.81 + 64 - 34.24 = 184.57
  // Base payable for Best Buy = 100 + 184.57 = 284.57 (leaves Cash Used 1000 & Cash Flow 2609 untouched)
  const safeScenario = buildMonthlyPayoffScenario(sampleMonth, 'c1');
  assert.equal(safeScenario.selectedCard?.name, 'Best Buy');
  assert.equal(safeScenario.otherCardsDueTotal, 702);
  assert.equal(safeScenario.otherCardsTrueMinTotal, 517.43);
  assert.equal(safeScenario.freedFromOtherCards, 184.57);
  assert.equal(safeScenario.basePayableForSelectedCard, 284.57);
  assert.equal(safeScenario.maxPayableForSelectedCard, 284.57);
  assert.equal(safeScenario.extraBufferAdded, 0);
  assert.equal(safeScenario.cashFlowReserve, 2609);
  assert.equal(safeScenario.cashUsedReserve, 1000);
  assert.equal(safeScenario.canPayOffInFullThisMonth, false);

  // Including Cash Flow reserve with $500 held back for unexpected bills -> adds 2109 -> pays off $900 Best Buy in 1 mo
  const withReserve = buildMonthlyPayoffScenario(sampleMonth, 'c1', {
    includeCashFlowReserve: true,
    includeCashUsedReserve: false,
    unexpectedHoldback: 500,
  });
  assert.equal(withReserve.extraBufferAdded, 2109);
  assert.equal(withReserve.maxPayableForSelectedCard, 2393.57);
  assert.equal(withReserve.canPayOffInFullThisMonth, true);
  assert.equal(withReserve.projectedBalanceAfterPayment, 0);
  assert.ok(withReserve.unusedSurplusAfterPayoff > 1400);
});

test('summarizeSqliteQueryOutcome computes KPI stats, status breakdown, and visual bars for SQLite query dialog', () => {
  const outcome = summarizeSqliteQueryOutcome({
    columns: ['bill_name', 'type', 'amount', 'apr', 'current_balance', 'status'],
    rows: [
      { bill_name: 'Bank of America', type: 'Credit Card', amount: 220, apr: 21.74, current_balance: 6896.28, status: 'Paid' },
      { bill_name: 'American Express', type: 'Credit Card', amount: 422, apr: 25.74, current_balance: 8182.72, status: 'Paid' },
      { bill_name: 'QuickSilver-CapOne', type: 'Credit Card', amount: 160, apr: 26.74, current_balance: 2734.88, status: 'Unpaid' },
    ],
    rowCount: 3,
    maxRows: 250,
    truncated: false,
    elapsedMs: 4,
  });

  assert.equal(outcome.rowCount, 3);
  assert.equal(outcome.primaryMetricCol, 'current_balance');
  assert.equal(outcome.visualBars.length, 3);
  assert.equal(outcome.visualBars[0].label, 'American Express');
  assert.equal(outcome.visualBars[0].pctOfMax, 100);
  assert.equal(outcome.statusBreakdown?.column, 'Status');
  assert.equal(outcome.statusBreakdown?.segments[0].value, 'Paid');
  assert.equal(outcome.statusBreakdown?.segments[0].count, 2);
  assert.match(outcome.narrative, /Returned 3 rows across 6 columns in 4 ms/);
  assert.match(outcome.narrative, /\$17,813\.88/);
});

test('tableSort nextSortState, sortByColumn, and sortArrow sort asc/desc with blanks last', () => {
  const initial = { key: 'due', dir: 'asc' };
  assert.deepEqual(nextSortState(initial, 'due'), { key: 'due', dir: 'desc' });
  assert.deepEqual(nextSortState(initial, 'apr'), { key: 'apr', dir: 'asc' });
  assert.equal(sortArrow(initial, 'due'), ' ▴');
  assert.equal(sortArrow({ key: 'due', dir: 'desc' }, 'due'), ' ▾');
  assert.equal(sortArrow(initial, 'apr'), '');

  const rows = [
    { name: 'Lowe\'s', apr: 31.99, bal: 4009.01, paidDate: '2026-12-02' },
    { name: 'Third Federal', apr: null, bal: 18500, paidDate: '' },
    { name: 'Citizen Bank', apr: 18.49, bal: 4920.09, paidDate: '2026-12-05' },
  ];

  const byAprAsc = sortByColumn(rows, { key: 'apr', dir: 'asc' }, (r) => r.apr);
  assert.deepEqual(
    byAprAsc.map((r) => r.name),
    ['Citizen Bank', 'Lowe\'s', 'Third Federal']
  );

  const byAprDesc = sortByColumn(rows, { key: 'apr', dir: 'desc' }, (r) => r.apr);
  assert.deepEqual(
    byAprDesc.map((r) => r.name),
    ['Lowe\'s', 'Citizen Bank', 'Third Federal']
  );

  const byPaidDesc = sortByColumn(rows, { key: 'paidDate', dir: 'desc' }, (r) => r.paidDate);
  assert.deepEqual(
    byPaidDesc.map((r) => r.name),
    ['Citizen Bank', 'Lowe\'s', 'Third Federal']
  );
});
