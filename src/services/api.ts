import type {
  BankTransaction,
  BillAuditEntry,
  BillSnapshot,
  ClientId,
  ClientState,
  HistoryEntry,
  MonthlyBudget,
  NotificationDeliveryLog,
  NotificationRuleConfig,
  SpendingPlanItem,
} from '../types/index.ts';
import { idbGet, idbSet, enqueueOfflineMutation, getQueuedMutations, clearQueuedMutation } from '../utils/idb.ts';
import {
  getLocalBrowserSpendingData,
  parseAndStoreBudgetXlsxLocally,
  parseAndStoreCheckingCsvLocally,
  saveLocalBrowserSpendingTransactions,
} from '../utils/spendingImport.ts';
import { classifyBankTransaction } from '../utils/spendingMath.ts';
import { getFirebaseClients } from './firebaseClient.ts';
import {
  firestoreFetchAdminMonth,
  firestoreFetchAllAdminMonths,
  firestoreFetchArchives,
  firestoreFetchClientWorkspace,
  firestoreFetchMediaBlob,
  firestoreFetchSpendingMeta,
  firestoreFetchSpendingTransactions,
  firestoreSaveAdminMonth,
  firestoreSaveClientWorkspace,
  firestoreSaveSpendingCategories,
  firestoreSaveSpendingPlan,
  firestoreSaveSpendingTransactions,
} from './firestoreSync.ts';

const API_BASE = '/api';

export class ApiError extends Error {
  status: number;
  code: string;
  data?: unknown;
  constructor(message: string, status = 0, code = 'UNKNOWN', data?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export function isCloudSignedIn(): boolean {
  const fb = getFirebaseClients();
  return Boolean(fb && fb.auth.currentUser);
}

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${url}`, {
      headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
      ...options,
    });
  } catch (err) {
    throw new ApiError(
      'Home server / local helper unreachable. Your cached data remains usable offline; check server connection and retry.',
      0,
      'CONNECTION_REFUSED',
      err
    );
  }

  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    throw new ApiError(
      'Local API server is not active on this host (running static / GitHub Pages build).',
      res.status || 404,
      'CONNECTION_REFUSED'
    );
  }

  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (!res.ok) {
    const code = res.status === 409 ? 'CONFLICT' : res.status === 401 ? 'UNAUTHORIZED' : 'HTTP_ERROR';
    throw new ApiError(body?.error || `Request failed (${res.status})`, res.status, code, body);
  }
  return body as T;
}

export interface HealthResponse {
  ok: boolean;
  appVersion: string;
  siteBuildVersion: string;
  serverTime: string;
  serverSaveTime: string | null;
  archiveManifestVersion: string;
  helperAvailable: boolean;
  cloudMode?: boolean;
  cloudProjectId?: string;
}

export async function fetchHealth(): Promise<HealthResponse> {
  try {
    return await requestJson<HealthResponse>('/health');
  } catch (err) {
    const fb = getFirebaseClients();
    if (fb && fb.auth.currentUser) {
      return {
        ok: true,
        appVersion: '2.0.0',
        siteBuildVersion: '2026.12.16-v4',
        serverTime: new Date().toISOString(),
        serverSaveTime: new Date().toISOString(),
        archiveManifestVersion: 'firestore-live',
        helperAvailable: false,
        cloudMode: true,
        cloudProjectId: fb.config.projectId,
      };
    }
    throw err;
  }
}

export async function verifyClientPin(clientId: ClientId, pin: string): Promise<boolean> {
  try {
    const res = await requestJson<{ verified: boolean }>('/auth/verify-pin', {
      method: 'POST',
      body: JSON.stringify({ clientId, pin }),
    });
    return res.verified;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED' && isCloudSignedIn()) {
      // On Firebase-authenticated mobile/GitHub Pages session, server rules enforce access;
      // allow local PIN verification fallback matching configured workspace PINs.
      const expected = clientId === 'theodore' ? '1999' : clientId === 'admin' ? '2026' : '';
      return !expected || expected === pin.trim();
    }
    throw err;
  }
}

export async function fetchClientWorkspace(clientId: ClientId): Promise<{
  clientId: ClientId;
  updatedAt: string;
  updatedBy: string;
  archiveVersion: string;
  requiresPin: boolean;
  state: ClientState;
  fromCache?: boolean;
}> {
  const cacheKey = `client:${clientId}`;
  try {
    const serverRes = await requestJson<{
      clientId: ClientId;
      updatedAt: string;
      updatedBy: string;
      archiveVersion: string;
      requiresPin: boolean;
      state: ClientState;
    }>(`/clients/${clientId}`);
    await idbSet(cacheKey, serverRes);
    return { ...serverRes, fromCache: false };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED' && isCloudSignedIn()) {
      const cloudRes = await firestoreFetchClientWorkspace(clientId);
      await idbSet(cacheKey, cloudRes);
      return { ...cloudRes, fromCache: false };
    }
    const cached = await idbGet<any>(cacheKey);
    if (cached) {
      return { ...cached, fromCache: true };
    }
    throw err;
  }
}

export async function saveClientWorkspace(
  clientId: ClientId,
  state: ClientState,
  expectedUpdatedAt: string | null,
  updatedBy: string,
  forceOverwrite = false
): Promise<{ ok: boolean; updatedAt: string; updatedBy: string; queuedOffline?: boolean; cloudSynced?: boolean; cloudSyncError?: string }> {
  const cacheKey = `client:${clientId}`;
  try {
    const res = await requestJson<{ ok: boolean; updatedAt: string; updatedBy: string }>(`/clients/${clientId}`, {
      method: 'PUT',
      body: JSON.stringify({ state, expectedUpdatedAt, updatedBy, forceOverwrite }),
    });
    await idbSet(cacheKey, { clientId, updatedAt: res.updatedAt, updatedBy: res.updatedBy, state });
    let cloudSynced = false;
    let cloudSyncError: string | undefined;
    if (isCloudSignedIn()) {
      try {
        await firestoreSaveClientWorkspace(clientId, state, null, updatedBy, true);
        cloudSynced = true;
      } catch (fbErr: any) {
        cloudSyncError = fbErr?.message || 'Cloud mirror failed';
      }
    }
    return { ...res, cloudSynced, cloudSyncError };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED') {
      if (isCloudSignedIn()) {
        try {
          const cloudRes = await firestoreSaveClientWorkspace(clientId, state, expectedUpdatedAt, updatedBy, forceOverwrite);
          await idbSet(cacheKey, { clientId, updatedAt: cloudRes.updatedAt, updatedBy: cloudRes.updatedBy, state });
          return cloudRes;
        } catch (fbErr: any) {
          if (fbErr?.code === 'CONFLICT') {
            throw new ApiError(fbErr.message, 409, 'CONFLICT', fbErr.data);
          }
          // Fall through to offline queue if network is down
        }
      }
      const nowIso = new Date().toISOString();
      await idbSet(cacheKey, { clientId, updatedAt: nowIso, updatedBy, state });
      await enqueueOfflineMutation({
        id: `${clientId}-${Date.now()}`,
        clientId,
        target: 'client',
        payload: { state, expectedUpdatedAt, updatedBy },
        createdAt: nowIso,
      });
      return { ok: true, updatedAt: nowIso, updatedBy, queuedOffline: true };
    }
    throw err;
  }
}

export async function fetchAdminMonthsList() {
  try {
    return await requestJson<{
      months: {
        month: string;
        monthlyBudgetFund: number;
        monthlyCashUsed: number;
        billCount: number;
        paidCount: number;
        totalBills: number;
        paidBills: number;
        updatedAt: string;
      }[];
    }>('/admin/months');
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED' && isCloudSignedIn()) {
      const all = await firestoreFetchAllAdminMonths();
      const months = Object.values(all)
        .sort((a, b) => b.month.localeCompare(a.month))
        .map((mb) => {
          const active = (mb.bills || []).filter((b) => b.status !== 'Paid Off');
          return {
            month: mb.month,
            monthlyBudgetFund: mb.monthlyBudgetFund ?? 5000,
            monthlyCashUsed: mb.monthlyCashUsed ?? 1000,
            billCount: (mb.bills || []).length,
            paidCount: (mb.bills || []).filter((b) => b.status === 'Paid').length,
            totalBills: active.reduce((s, b) => s + Number(b.amount || 0), 0),
            paidBills: active.filter((b) => b.status === 'Paid').reduce((s, b) => s + Number(b.amount || 0), 0),
            updatedAt: mb.updatedAt || '',
          };
        });
      return { months };
    }
    throw err;
  }
}

export async function fetchAdminMonth(month: string): Promise<MonthlyBudget & { fromCache?: boolean }> {
  const cacheKey = `admin:month:${month}`;
  try {
    const res = await requestJson<MonthlyBudget>(`/admin/months/${month}`);
    await idbSet(cacheKey, res);
    return { ...res, fromCache: false };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED' && isCloudSignedIn()) {
      const mb = await firestoreFetchAdminMonth(month);
      await idbSet(cacheKey, mb);
      return { ...mb, fromCache: false };
    }
    const cached = await idbGet<MonthlyBudget>(cacheKey);
    if (cached) return { ...cached, fromCache: true };
    throw err;
  }
}

export async function fetchAllAdminMonths(): Promise<Record<string, MonthlyBudget>> {
  try {
    const res = await requestJson<{ monthlyBudgets: Record<string, MonthlyBudget> }>('/admin/months-all');
    return res.monthlyBudgets;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED' && isCloudSignedIn()) {
      return firestoreFetchAllAdminMonths();
    }
    throw err;
  }
}

export async function saveAdminMonth(
  month: string,
  payload: {
    monthlyBudgetFund: number;
    monthlyCashUsed: number;
    bills: MonthlyBudget['bills'];
    copiedForwardFrom?: string | null;
    deletedBillKeys?: string[];
    deletedBillNames?: string[];
    expectedUpdatedAt?: string | null;
    forceOverwrite?: boolean;
    updatedBy?: string;
    auditEntries?: BillAuditEntry[];
    snapshotReason?: string;
  }
): Promise<{
  ok: boolean;
  month: string;
  billCount: number;
  updatedAt: string;
  archiveVersion: string;
  queuedOffline?: boolean;
  cloudSynced?: boolean;
  cloudSyncError?: string;
}> {
  const cacheKey = `admin:month:${month}`;
  try {
    const res = await requestJson<{
      ok: boolean;
      month: string;
      billCount: number;
      updatedAt: string;
      archiveVersion: string;
    }>(`/admin/months/${month}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    await idbSet(cacheKey, {
      month,
      monthlyBudgetFund: payload.monthlyBudgetFund,
      monthlyCashUsed: payload.monthlyCashUsed,
      bills: payload.bills,
      copiedForwardFrom: payload.copiedForwardFrom,
      deletedBillKeys: payload.deletedBillKeys,
      deletedBillNames: payload.deletedBillNames,
      updatedAt: res.updatedAt,
    });
    let cloudSynced = false;
    let cloudSyncError: string | undefined;
    if (isCloudSignedIn()) {
      try {
        await firestoreSaveAdminMonth(month, { ...payload, expectedUpdatedAt: null, forceOverwrite: true });
        cloudSynced = true;
      } catch (fbErr: any) {
        cloudSyncError = fbErr?.message || 'Cloud mirror failed';
      }
    }
    return { ...res, cloudSynced, cloudSyncError };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED') {
      if (isCloudSignedIn()) {
        try {
          const cloudRes = await firestoreSaveAdminMonth(month, payload);
          await idbSet(cacheKey, { month, ...payload, updatedAt: cloudRes.updatedAt });
          return cloudRes;
        } catch (fbErr: any) {
          if (fbErr?.code === 'CONFLICT') {
            throw new ApiError(fbErr.message, 409, 'CONFLICT', fbErr.data);
          }
        }
      }
      const nowIso = new Date().toISOString();
      await idbSet(cacheKey, { month, ...payload, updatedAt: nowIso });
      await enqueueOfflineMutation({
        id: `month-${month}-${Date.now()}`,
        clientId: 'admin',
        target: `month:${month}`,
        payload,
        createdAt: nowIso,
      });
      return { ok: true, month, billCount: payload.bills.length, updatedAt: nowIso, archiveVersion: 'offline-local', queuedOffline: true };
    }
    throw err;
  }
}

export async function deleteAdminMonth(month: string) {
  return requestJson<{ ok: boolean; deletedMonth: string }>(`/admin/months/${month}`, { method: 'DELETE' });
}

export async function fetchAdminArchives<T = BillSnapshot | BillAuditEntry | HistoryEntry>(
  kind: 'billSnapshots' | 'billAuditLog' | 'history',
  limit = 200
) {
  try {
    return await requestJson<{ items: T[] }>(`/admin/archives/${kind}?limit=${limit}`);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED' && isCloudSignedIn()) {
      const items = await firestoreFetchArchives<T>(kind);
      return { items: items.slice(0, limit) };
    }
    throw err;
  }
}

let lastCloudSpendingSyncAt = 0;

export async function syncSpendingToCloud(
  payload: {
    transactions?: BankTransaction[];
    categories?: string[];
    overrides?: Record<string, string>;
    spendingPlan?: { month: string; items: SpendingPlanItem[] };
  },
  force = false
) {
  if (!isCloudSignedIn()) return;
  const now = Date.now();
  if (!force && now - lastCloudSpendingSyncAt < 60_000) return;
  lastCloudSpendingSyncAt = now;
  try {
    if (payload.categories || payload.overrides) {
      await firestoreSaveSpendingCategories(payload.categories || [], payload.overrides || {});
    }
    if (payload.spendingPlan?.month && Array.isArray(payload.spendingPlan.items)) {
      await firestoreSaveSpendingPlan(payload.spendingPlan.month, payload.spendingPlan.items);
    }
    if (payload.transactions && payload.transactions.length > 0) {
      await firestoreSaveSpendingTransactions(payload.transactions);
    }
  } catch {
    // non-fatal cloud background sync failure
  }
}

export async function fetchSpendingData(month: string, scope: 'month' | '12m' | 'all' = 'month') {
  try {
    const res = await requestJson<{
      transactions: BankTransaction[];
      categories: string[];
      overrides: Record<string, string>;
      spendingPlan: { month: string; items: SpendingPlanItem[]; updatedAt?: string };
      lastImport: { job_name: string; finished_at: string; message: string; source_signature: string; record_count: number } | null;
    }>(`/admin/spending?month=${encodeURIComponent(month)}&scope=${scope}`);

    if (res.transactions.length > 0) {
      void saveLocalBrowserSpendingTransactions(res.transactions).catch(() => {});
    }
    if (isCloudSignedIn() && scope === 'all' && res.transactions.length > 0) {
      void syncSpendingToCloud({
        transactions: res.transactions,
        categories: res.categories,
        overrides: res.overrides,
        spendingPlan: res.spendingPlan,
      });
    } else if (isCloudSignedIn() && res.transactions.length > 0 && Date.now() - lastCloudSpendingSyncAt >= 60_000) {
      // Also mirror full SQLite spending history to cloud in background so mobile/iPad always has transactions
      void requestJson<{
        transactions: BankTransaction[];
        categories: string[];
        overrides: Record<string, string>;
        spendingPlan: { month: string; items: SpendingPlanItem[] };
      }>(`/admin/spending?month=${encodeURIComponent(month)}&scope=all`)
        .then((full) =>
          syncSpendingToCloud({
            transactions: full.transactions,
            categories: full.categories,
            overrides: full.overrides,
            spendingPlan: res.spendingPlan,
          })
        )
        .catch(() => {});
    }
    return res;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED') {
      const [localAll, cloudMeta, cloudTx] = await Promise.all([
        getLocalBrowserSpendingData(month, 'all'),
        isCloudSignedIn()
          ? firestoreFetchSpendingMeta(month).catch(() => ({
              categories: [] as string[],
              overrides: {} as Record<string, string>,
              spendingPlan: { month, items: [] as SpendingPlanItem[] },
            }))
          : Promise.resolve({
              categories: [] as string[],
              overrides: {} as Record<string, string>,
              spendingPlan: { month, items: [] as SpendingPlanItem[] },
            }),
        isCloudSignedIn()
          ? firestoreFetchSpendingTransactions(month, 'all').catch(() => ({ transactions: [] as BankTransaction[], updatedAt: null }))
          : Promise.resolve({ transactions: [] as BankTransaction[], updatedAt: null as string | null }),
      ]);

      const merged = new Map<string, BankTransaction>();
      for (const tx of cloudTx.transactions) {
        if (tx.id) merged.set(tx.id, tx);
      }
      for (const tx of localAll.transactions) {
        if (tx.id) merged.set(tx.id, tx);
      }

      const ovr: Record<string, string> = cloudMeta.overrides || {};
      const normalized = Array.from(merged.values())
        .map((tx) => {
          const fallbackCat = !tx.category || tx.category === 'Other / review' || tx.category === 'Deposit / other';
          const autoCls = fallbackCat ? classifyBankTransaction(tx.description, tx.deposit, tx.deduct) : null;
          const cat = (tx.id ? ovr[tx.id] : '') || tx.overrideCategory || (autoCls ? autoCls.category : tx.category) || 'Other / review';
          const kind = autoCls ? autoCls.kind : tx.kind;
          return { ...tx, category: cat, kind };
        })
        .sort((a, b) => (b.date || '').localeCompare(a.date || '') || Number(a.sheetRow || 0) - Number(b.sheetRow || 0));

      if (normalized.length > 0) {
        void saveLocalBrowserSpendingTransactions(normalized).catch(() => {});
      }

      const scopedTx =
        scope === 'month' && month
          ? normalized.filter((t) => (t.date || '').startsWith(month))
          : scope === '12m'
          ? normalized.slice(0, 1500)
          : normalized;

      return {
        transactions: scopedTx,
        categories: cloudMeta.categories,
        overrides: ovr,
        spendingPlan: cloudMeta.spendingPlan,
        lastImport:
          localAll.lastImport ||
          (cloudTx.updatedAt
            ? {
                job_name: 'firestore-cloud-sync',
                finished_at: cloudTx.updatedAt,
                message: `Loaded ${normalized.length} transactions from Firebase Cloud`,
                source_signature: 'firestore',
                record_count: normalized.length,
              }
            : null),
      };
    }
    throw err;
  }
}

export async function saveSpendingOverride(id: string, category: string, kind?: string) {
  try {
    const res = await requestJson<{ ok: boolean }>('/admin/spending/override', {
      method: 'PUT',
      body: JSON.stringify({ id, category, kind }),
    });
    if (isCloudSignedIn()) {
      void fetchSpendingData('2026-12', 'month')
        .then((d) => firestoreSaveSpendingCategories(d.categories, d.overrides))
        .catch(() => {});
    }
    return res;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED') {
      const local = await getLocalBrowserSpendingData('', 'all');
      const updated = local.transactions.map((tx) =>
        tx.id === id ? { ...tx, category, overrideCategory: category, ...(kind ? { kind: kind as BankTransaction['kind'] } : {}) } : tx
      );
      await saveLocalBrowserSpendingTransactions(updated);
      if (isCloudSignedIn()) {
        const meta = await firestoreFetchSpendingMeta('2026-12').catch(() => ({ categories: [] as string[], overrides: {} as Record<string, string> }));
        const nextOverrides = { ...(meta.overrides || {}), [id]: category };
        await firestoreSaveSpendingCategories(meta.categories || [], nextOverrides);
      }
      return { ok: true };
    }
    throw err;
  }
}

export async function addSpendingCategory(category: string) {
  try {
    const res = await requestJson<{ ok: boolean; categories: string[] }>('/admin/spending/categories', {
      method: 'POST',
      body: JSON.stringify({ category }),
    });
    if (isCloudSignedIn()) {
      const meta = await firestoreFetchSpendingMeta('2026-12').catch(() => ({ overrides: {} }));
      await firestoreSaveSpendingCategories(res.categories, meta.overrides || {}).catch(() => {});
    }
    return res;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED' && isCloudSignedIn()) {
      const meta = await firestoreFetchSpendingMeta('2026-12');
      const next = meta.categories.includes(category) ? meta.categories : [...meta.categories, category];
      await firestoreSaveSpendingCategories(next, meta.overrides);
      return { ok: true, categories: next };
    }
    throw err;
  }
}

export async function saveSpendingPlan(month: string, items: SpendingPlanItem[]) {
  try {
    const res = await requestJson<{ ok: boolean; spendingPlan: { month: string; items: SpendingPlanItem[]; updatedAt: string } }>(
      `/admin/spending/plan/${month}`,
      {
        method: 'PUT',
        body: JSON.stringify({ items }),
      }
    );
    if (isCloudSignedIn()) {
      await firestoreSaveSpendingPlan(month, items).catch(() => {});
    }
    return res;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED' && isCloudSignedIn()) {
      return firestoreSaveSpendingPlan(month, items);
    }
    throw err;
  }
}

export async function importCheckingCsv(csvText: string, fileName: string) {
  try {
    const res = await requestJson<{
      status: string;
      message?: string;
      sourceFilename: string;
      insertedCount: number;
      updatedCount?: number;
      retainedCount: number;
      latestDate?: string | null;
      importedAt?: string;
      localFallback?: boolean;
      warnings?: Array<{
        sheetRow: number;
        date: string;
        expectedAround: string;
        gapDays: number;
        description: string;
        amount: number | null;
        reason: string;
      }>;
    }>('/helper/import-checking-csv', {
      method: 'POST',
      body: JSON.stringify({ csvText, fileName }),
    });
    if (isCloudSignedIn()) {
      void requestJson<{
        transactions: BankTransaction[];
        categories: string[];
        overrides: Record<string, string>;
      }>('/admin/spending?scope=all')
        .then((full) => syncSpendingToCloud(full, true))
        .catch(() => {});
    }
    return res;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED') {
      const res = await parseAndStoreCheckingCsvLocally(csvText, fileName);
      if (isCloudSignedIn()) {
        const local = await getLocalBrowserSpendingData('', 'all');
        void syncSpendingToCloud({ transactions: local.transactions }, true);
      }
      return res;
    }
    throw err;
  }
}

export async function importBudgetWorkbook(base64: string, fileName: string) {
  try {
    const res = await requestJson<{
      status: string;
      message?: string;
      sourceFilename: string;
      insertedCount: number;
      updatedCount?: number;
      retainedCount: number;
      latestDate?: string | null;
      importedAt?: string;
      localFallback?: boolean;
      warnings?: Array<{
        sheetRow: number;
        date: string;
        expectedAround: string;
        gapDays: number;
        description: string;
        amount: number | null;
        reason: string;
      }>;
    }>('/helper/import-budget-xlsx', {
      method: 'POST',
      body: JSON.stringify({ base64, fileName }),
    });
    if (isCloudSignedIn()) {
      void requestJson<{
        transactions: BankTransaction[];
        categories: string[];
        overrides: Record<string, string>;
      }>('/admin/spending?scope=all')
        .then((full) => syncSpendingToCloud(full, true))
        .catch(() => {});
    }
    return res;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED') {
      const res = await parseAndStoreBudgetXlsxLocally(base64, fileName);
      if (isCloudSignedIn()) {
        const local = await getLocalBrowserSpendingData('', 'all');
        void syncSpendingToCloud({ transactions: local.transactions }, true);
      }
      return res;
    }
    throw err;
  }
}

export async function fetchMediaBlob(id: string) {
  try {
    return await requestJson<{ id: string; kind: string; name: string; mime: string; dataUrl: string }>(`/media/${encodeURIComponent(id)}`);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED' && isCloudSignedIn()) {
      return firestoreFetchMediaBlob(id);
    }
    throw err;
  }
}

export async function uploadMediaBlob(payload: {
  id?: string;
  kind: string;
  vehicleId?: string;
  recordId?: string;
  name: string;
  mime: string;
  dataBase64: string;
}) {
  return requestJson<{ ok: boolean; id: string }>('/media', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchNotifications() {
  return requestJson<{
    rules: NotificationRuleConfig[];
    logs: NotificationDeliveryLog[];
    today: string;
    candidates: {
      dedupKey: string;
      ruleKey: string;
      ruleName: string;
      recordId: string;
      recordTitle: string;
      dueDate: string;
      recipient: string;
      details: string;
      amount: number | null;
      alreadySent: boolean;
    }[];
  }>('/notifications');
}

export async function updateNotificationRule(rule: NotificationRuleConfig) {
  return requestJson<{ ok: boolean; rule: NotificationRuleConfig }>(`/notifications/rules/${rule.id}`, {
    method: 'PUT',
    body: JSON.stringify(rule),
  });
}

export async function dispatchNotifications(options?: { dryRun?: boolean; simulateFailure?: boolean }) {
  return requestJson<{
    evaluatedAt: string;
    todayNY: string;
    totalCandidates: number;
    dispatchedCount: number;
    failedCount: number;
    results: NotificationDeliveryLog[];
  }>('/notifications/dispatch', {
    method: 'POST',
    body: JSON.stringify(options || {}),
  });
}

export interface AdminBillDigestResponse {
  enabled: boolean;
  runTimeLocal: string;
  todayISO: string;
  todayUS: string;
  recipient: string;
  dueBills: { id: string; name: string; amount: number; currentBalance: number; due: string; status: string }[];
  totalAmount: number;
  subject: string;
  body: string;
  dedupKey: string;
  alreadySent: boolean;
  sentAt: string | null;
}

export async function fetchAdminBillDigest(date?: string) {
  const qs = date ? `?date=${encodeURIComponent(date)}` : '';
  return requestJson<AdminBillDigestResponse>(`/notifications/admin-bill-digest${qs}`);
}

export async function sendAdminBillDigest(options?: { dryRun?: boolean; force?: boolean; targetDate?: string }) {
  return requestJson<{
    status: string;
    message?: string;
    error?: string;
    retryable?: boolean;
    sentAt?: string;
    digest: AdminBillDigestResponse;
  }>('/notifications/admin-bill-digest', {
    method: 'POST',
    body: JSON.stringify(options || {}),
  });
}

export async function fetchBackups() {
  return requestJson<{
    backups: { id: string; createdAt: string; kind: string; filePath: string; summary: { adminMonthCount: number; spendingRowCount: number } }[];
  }>('/backups');
}

export async function createBackup(kind = 'manual') {
  return requestJson<{ ok: boolean; backup: { id: string; createdAt: string; kind: string } }>('/backups', {
    method: 'POST',
    body: JSON.stringify({ kind }),
  });
}

export async function restoreBackup(backupId: string) {
  return requestJson<{ ok: boolean; restoredBackupId: string; restoredAt: string }>('/backups/restore', {
    method: 'POST',
    body: JSON.stringify({ backupId }),
  });
}

export async function exportAdminTransfer() {
  return requestJson<any>('/export/admin-transfer');
}

export async function importAdminTransfer(transfer: any, actor: string) {
  return requestJson<{ ok: boolean; importedAt: string; monthCount: number; billCount: number; rollbackBackupId: string }>(
    '/import/admin-transfer',
    {
      method: 'POST',
      body: JSON.stringify({ transfer, actor }),
    }
  );
}

export interface SqliteTableColumn {
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: boolean;
}

export interface SqliteTableInfo {
  name: string;
  type: string;
  rowCount: number;
  columns: SqliteTableColumn[];
  createSql: string;
}

export interface SqliteQueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  maxRows: number;
  elapsedMs: number;
}

export async function fetchSqliteTables() {
  return requestJson<{ tables: SqliteTableInfo[] }>('/sqlite/tables');
}

export async function runSqliteQuery(sql: string, maxRows = 250) {
  return requestJson<SqliteQueryResult>('/sqlite/query', {
    method: 'POST',
    body: JSON.stringify({ sql, maxRows }),
  });
}

export interface OilLocalSupplierQuote {
  name: string;
  city: string;
  price: number;
  phone?: string;
  website?: string;
  profileUrl?: string;
}

export interface OilLocalPricesResponse {
  nyserda: {
    price: number;
    date: string;
    statewidePrice?: number | null;
    sourceUrl: string;
    live: boolean;
  };
  homeHeat: {
    url: string;
    reportedAt: string;
    suppliers: OilLocalSupplierQuote[];
    live: boolean;
  };
  fetchedAt: string;
}

export async function fetchOilLocalPrices(refresh = false): Promise<OilLocalPricesResponse> {
  const defaultPayload: OilLocalPricesResponse = {
    nyserda: {
      price: 5.15,
      date: '2026-12-14',
      statewidePrice: 5.05,
      sourceUrl: 'https://www.nyserda.ny.gov/Researchers-and-Policymakers/Energy-Prices/Home-Heating-Oil',
      live: false,
    },
    homeHeat: {
      url: 'https://www.gethomeheat.com/prices/ny/yorktown-heights',
      reportedAt: new Date().toISOString().slice(0, 10),
      suppliers: [
        { name: 'Barrco Fuel', city: 'Katonah', price: 3.9, phone: '(914) 200-1224', website: 'https://barrcofuel.com/', profileUrl: 'https://www.gethomeheat.com/supplier/barrco-fuel' },
        { name: 'Serv-All Fuel', city: 'Carmel', price: 3.93, phone: '(845) 855-3705', website: 'https://www.servallfuel.com', profileUrl: 'https://www.gethomeheat.com/supplier/serv-all-fuel' },
        { name: 'Stormville Oil', city: 'Stormville', price: 3.93, phone: '(845) 226-3100', website: 'https://www.stormvilleoil.com', profileUrl: 'https://www.gethomeheat.com/supplier/stormville-oil' },
        { name: 'Chrysalis Fuel', city: 'Cold Spring', price: 3.93, phone: '(845) 265-2002', website: 'https://www.chrysalisfuelinc.com', profileUrl: 'https://www.gethomeheat.com/supplier/chrysalis-fuel' },
      ],
      live: false,
    },
    fetchedAt: new Date().toISOString(),
  };

  try {
    return await requestJson<OilLocalPricesResponse>(`/oil/local-prices${refresh ? '?refresh=1' : ''}`);
  } catch {
    // Fallback when running statically without local helper: try Open NY Socrata directly
    try {
      const nyResp = await fetch('https://data.ny.gov/resource/rc94-5y2u.json?$order=date%20DESC&$limit=1');
      if (nyResp.ok) {
        const rows = (await nyResp.json()) as Array<{ date?: string; lower_hudson_average_gal?: string; new_york_statewide_average?: string }>;
        if (rows[0] && Number(rows[0].lower_hudson_average_gal) > 0) {
          defaultPayload.nyserda = {
            price: Number(rows[0].lower_hudson_average_gal),
            date: String(rows[0].date || '').slice(0, 10) || defaultPayload.nyserda.date,
            statewidePrice: Number(rows[0].new_york_statewide_average) || null,
            sourceUrl: defaultPayload.nyserda.sourceUrl,
            live: true,
          };
        }
      }
    } catch {
      // Keep default baseline if offline
    }
    return defaultPayload;
  }
}

export async function flushOfflineQueue(): Promise<{ flushed: number; remaining: number }> {
  const queue = await getQueuedMutations();
  let flushed = 0;
  for (const item of queue) {
    try {
      if (item.target === 'client') {
        const p = item.payload as any;
        await saveClientWorkspace(item.clientId as ClientId, p.state, p.expectedUpdatedAt, p.updatedBy, false);
      } else if (item.target.startsWith('month:')) {
        const ym = item.target.replace('month:', '');
        await saveAdminMonth(ym, item.payload as any);
      }
      await clearQueuedMutation(item.id);
      flushed++;
    } catch {
      break;
    }
  }
  const remaining = (await getQueuedMutations()).length;
  return { flushed, remaining };
}
