export type ClientId = 'patrick' | 'theodore' | 'admin';

export type TaskStatus =
  | 'N/A'
  | 'Not started'
  | 'In progress'
  | 'Waiting'
  | 'Blocked'
  | 'On-Hold'
  | 'Done';

export type TaskPriority = 'Urgent' | 'High' | 'Medium' | 'Low';

export interface TaskComment {
  id: string;
  author: string;
  authorEmail?: string;
  text: string;
  createdAt: string;
}

export interface TodoItem {
  id: string;
  title: string;
  status: string;
  notes?: string;
  order?: number;
  createdAt: string;
  updatedAt?: string;
  closedAt?: string;
}

export interface TaskRecord {
  id: string;
  seedKey?: string;
  title: string;
  category: string;
  owner: string;
  status: TaskStatus;
  priority: TaskPriority;
  due: string;
  percent: number;
  next: string;
  tag?: string;
  tagTone?: string;
  notes: string;
  comments: TaskComment[];
  todoView?: string;
  todoItems?: TodoItem[];
  createdAt: string;
  updatedAt?: string;
  completedAt?: string;
}

export interface HistoryEntry {
  id: string;
  itemType?: string;
  itemId?: string;
  taskId?: string;
  taskTitle?: string;
  status?: string;
  percent?: number;
  summary: string;
  userName: string;
  userEmail: string;
  createdAt: string;
}

export interface MedicationItem {
  id: string;
  medication: string;
  dosage: string;
  frequency: string;
  timeOfDay: string;
  condition: string;
  prescriber: string;
  notes: string;
}

export interface MomMedicationRefill {
  lastRefillDate: string;
  frequencyDays: number;
  updatedAt: string;
  medications: MedicationItem[];
}

export interface WorkScheduleEntry {
  day: string;
  date: string;
  shift: string;
  hours: number;
}

export interface WorkSchedule {
  id: string;
  weekStart: string;
  receivedOn?: string;
  hoursChange?: string;
  entries: WorkScheduleEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface LifeAdminNote {
  id: string;
  item: string;
  due: string;
  status: string;
  notes: string;
}

export type BillType = 'Credit Card' | 'Merchant Card' | 'Loan' | 'Taxes' | 'Other';
export type BillStatus = 'Unpaid' | 'Paid' | 'Paid Off' | 'Draft';

export interface BillRecord {
  id: string;
  templateKey?: string;
  name: string;
  type: BillType | string;
  apr: string | number;
  amount: number; // Due Amount / Monthly budget amount
  trueMinimum?: number; // Editable issuer statement minimum ($)
  previousBalance: number;
  currentBalance: number;
  proposedAmount: number;
  creditLimit: number;
  paidAmount: number;
  interestPaid?: number;
  principalPaid?: number;
  recommendedAmount?: number;
  expectedPaidOffDate?: string;
  transactionNumber: string;
  due: string; // ISO YYYY-MM-DD
  paidDate: string; // ISO YYYY-MM-DD or ''
  status: BillStatus | string;
  statusTracksPaidDate: boolean;
  notes: string;
  specialNote: string;
  observation: string;
  hidden: boolean;
  balanceTransferRequested?: boolean;
  externallyPaid?: boolean;
  updatedAt?: string;
}

export interface MonthlyBudget {
  month: string; // YYYY-MM
  monthlyBudgetFund: number;
  monthlyCashUsed: number;
  bills: BillRecord[];
  copiedForwardFrom?: string | null;
  deletedBillKeys?: string[];
  deletedBillNames?: string[];
  historicalImport?: boolean;
  savedAt?: string;
  updatedAt?: string;
}

export interface BudgetSnapshotSummary {
  id: string;
  month: string;
  monthlyBudgetFund: number;
  cashUsed: number;
  totalBills: number;
  paidBills: number;
  remainingBills: number;
  cashFlow: number;
  fundingGap: number;
  covered: boolean;
  pastDueCount: number;
  savedAt: string;
  updatedAt: string;
}

export interface BillSnapshot {
  id: string;
  month: string;
  reason: string;
  bills: BillRecord[];
  createdAt: string;
  createdByEmail: string;
  createdByName: string;
  clientId: string;
}

export interface BillAuditEntry {
  id: string;
  month: string;
  billId: string;
  billName: string;
  field: string;
  before: unknown;
  after: unknown;
  source: string;
  changedAt: string;
  changedByEmail: string;
  changedByName: string;
  clientId: string;
}

export interface YorktownTaxRecord {
  id: string;
  type: 'school' | 'property';
  description: string;
  amount: number;
  dueDate: string; // ISO YYYY-MM-DD
  paidDate: string; // ISO YYYY-MM-DD or ''
  status?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface InsuranceInstallment {
  id: string;
  date: string;
  amount: number;
  paidDate: string;
  status: 'Planned' | 'Paid' | 'Unpaid' | 'Cancelled' | string;
  note: string;
}

export interface InsurancePlan {
  provider: string;
  type: string;
  note: string;
  records: InsuranceInstallment[];
}

export interface InsurancePlansState {
  homesite: InsurancePlan;
  geico: InsurancePlan;
}

export interface HospitalRecord {
  id: string;
  date: string;
  type: string;
  amount: number;
  method: string;
  description: string;
  affectsBalance?: boolean;
  paidDate?: string;
}

export interface HospitalBillState {
  provider: string;
  account: string;
  paymentMethod: string;
  openingBalance: number;
  outsidePlanBalance: number;
  expectedPayment: number;
  dueDate: string;
  reminderEnabled: boolean;
  notes: string;
  records: HospitalRecord[];
}

export interface CarServiceRecord {
  id: string;
  date: string;
  work: string;
  provider: string;
  mileage: number | null;
  cost: number | null;
  notes: string;
  invoiceId?: string;
  photoAttached?: boolean;
  photoDataUrl?: string;
}

export interface VehicleProfile {
  id?: string;
  name?: string;
  year?: number | string;
  make?: string;
  model?: string;
  plate: string;
  vin?: string;
  inspectionDue?: string;
  registrationDue?: string;
  notes: string;
  records: CarServiceRecord[];
}

export interface CarServiceState {
  vehicles: VehicleProfile[];
}

export interface MaintenanceServiceRecord {
  id: string;
  date: string;
  work: string;
  provider: string;
  cost: number | null;
  hours?: number | null;
  notes: string;
  receiptUrl?: string;
  photoDataUrl?: string;
  updatedAt?: string;
}

export interface MaintenanceEquipment {
  id: string;
  name: string;
  make: string;
  model: string;
  serial: string;
  location: string;
  fuel: string;
  oil: string;
  sparkPlug: string;
  purchaseDate: string;
  nextServiceDue: string;
  reminderDays: number;
  notes: string;
  records: MaintenanceServiceRecord[];
}

export interface OilDelivery {
  id: string;
  date: string;
  gallons: number;
  price: number;
  amount: number | null;
  company: string;
  paidBy: string;
  levelNote: string;
  notes: string;
}

export interface OilGaugeReading {
  id: string;
  date: string;
  time: string;
  percent: number;
  note: string;
  sourcePhoto?: string;
  confidence?: string;
  verified?: boolean;
}

export interface OilWeatherDay {
  date: string;
  meanTempF: number;
  minTempF?: number;
  maxTempF?: number;
  hdd: number; // max(0, 65 - meanTempF)
  source?: string;
}

export interface HomeHeatingOilState {
  capacity: number; // default 275
  seedVersion?: number;
  deliveries: OilDelivery[];
  readings: OilGaugeReading[];
  weeklyEstimates: Record<string, unknown>[];
  weatherDays?: OilWeatherDay[];
  localPrices?: { id: string; vendor: string; price: number; date: string; notes?: string }[];
  maintenance: Record<string, unknown>[];
  heatingSystem: Record<string, unknown>;
  investment: Record<string, unknown>;
}

export type TransactionKind = 'spending' | 'debt' | 'transfer' | 'deposit' | 'other';

export interface BankTransaction {
  id?: string;
  date: string; // YYYY-MM-DD
  description: string;
  deposit: number | null;
  deduct: number | null;
  balance: number | null;
  category: string;
  kind: TransactionKind | string;
  sheetRow?: number;
  sourceFile?: string;
  importTime?: string;
  overrideCategory?: string;
}

export interface SpendingPlanItem {
  id?: string;
  name: string;
  amount: number;
}

export interface AdminNoteReminder {
  id: string;
  title: string;
  category: string;
  representative: string;
  date: string;
  dueDate: string;
  status: string;
  priority: string;
  objective: string;
  nextAction?: string;
  reminder?: string;
  recurring?: boolean;
  recurrenceInterval?: 'monthly' | 'quarterly' | 'yearly' | 'none';
  completedAt?: string;
  notes?: string;
  updatedAt: string;
}

export interface VerizonLineItem {
  number: string;
  device: string;
  plan: string;
  amount: number;
  devicePromoCredit: number;
  tradeInCredit: number;
  components: Record<string, number>;
  devicePayments: {
    key: string;
    device: string;
    paymentNumber: number;
    paymentTotal: number;
    remainingBalance: number;
  }[];
}

export interface VerizonBillAnalysis {
  month: string;
  fileName: string;
  previousFileName?: string;
  billDate: string;
  billingPeriod: string;
  dueDate: string;
  autoPayDate?: string;
  total: number;
  previousTotal?: number;
  change?: number;
  previousBalance?: number;
  currentCharges?: number;
  accountWide?: number;
  internationalMobile?: number;
  previousInternationalMobile?: number;
  talkRecords?: number;
  usageNote?: string;
  bucketReconciled?: boolean;
  buckets: Record<string, number>;
  bucketChanges?: Record<string, number>;
  lineItems: VerizonLineItem[];
  discounts: {
    name: string;
    kind: string;
    lines: number;
    monthlySavings: number;
    expires: string;
  }[];
  perks: { name: string; amount: number }[];
  monthlyDiscountSavings?: number;
  processedAt?: string;
}

export interface NotificationRuleConfig {
  id: string;
  name: string;
  ruleKey: string;
  daysBefore: number;
  enabled: boolean;
  runTimeLocal: string;
  recipient: string;
  description: string;
}

export interface NotificationDeliveryLog {
  id: string;
  dedupKey: string; // rule + record + dueDate + recipient
  ruleKey: string;
  recordId: string;
  recordTitle: string;
  dueDate: string;
  recipient: string;
  status: 'sent' | 'failed' | 'dry_run';
  message: string;
  error?: string;
  sentAt: string;
}

export type DeviceLayoutMode = 'auto' | 'desktop' | 'ipad' | 'iphone';
export type SyncSourceMode = 'server' | 'local-cache' | 'local-stale' | 'offline';

export interface DataStoreDiagnostics {
  appVersion: string;
  siteBuildVersion: string;
  source: SyncSourceMode;
  serverSaveTime: string;
  archiveManifestVersion: string;
  localEditTime: string;
  lastSuccessfulRefresh: string;
  pendingLocalEdits: number;
  helperAvailable: boolean;
  syncError: string | null;
}

export interface ClientState {
  clientId: ClientId;
  currentUser: string;
  updatedAt: string;
  updatedBy: string;
  billMonth: string;
  monthlyBudgetFund: number;
  bills: BillRecord[];
  monthlyBudgets: Record<string, MonthlyBudget>;
  budgetSnapshots: BudgetSnapshotSummary[];
  billSnapshots: BillSnapshot[];
  billAuditLog: BillAuditEntry[];
  tasks: TaskRecord[];
  history: HistoryEntry[];
  momMedicationRefill?: MomMedicationRefill;
  workSchedules?: WorkSchedule[];
  lifeAdminNotes?: LifeAdminNote[];
  adminNotesReminders?: AdminNoteReminder[];
  yorktownTaxes?: YorktownTaxRecord[];
  insurancePlans?: InsurancePlansState;
  hospitalBill?: HospitalBillState;
  carService?: CarServiceState;
  homeHeatingOil?: HomeHeatingOilState;
  verizonBillAnalysis?: VerizonBillAnalysis;
  verizonBillReviews?: Record<string, VerizonBillAnalysis>;
  verizonDeviceHistory?: {
    latestMonth: string;
    syncedAt: string;
    months: {
      month: string;
      fileName?: string;
      devices: {
        key: string;
        number: string;
        device: string;
        paymentNumber: number;
        paymentTotal: number;
        remainingBalance: number;
      }[];
    }[];
  };
  verizonDiscountReminders?: Record<string, unknown>;
  attCancellationTransactions?: { id: string; date: string; type: string; description: string; amount: number }[];
  attPhoneReturns?: Record<string, unknown>;
  verizonCellphoneNotes2?: string;
  monthlyExpenditures?: Record<string, unknown>;
  adminBillSimulation?: { projections?: Record<string, unknown> };
  billsCompactView?: boolean;
  adminTabletGridView?: boolean;
  billGroupView?: 'full' | 'early' | 'mid' | 'late';
  showPayoffDateColumns?: boolean;
  hiddenBillsExpanded?: boolean;
  hiddenPanels?: Record<string, boolean>;
  collapsedTaskGroups?: Record<string, boolean>;
  notes?: string;
}
