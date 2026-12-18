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
} from '../utils/spendingImport.ts';
import { getFirebaseClients } from './firebaseClient.ts';
import {
  firestoreFetchAdminMonth,
  firestoreFetchAllAdminMonths,
  firestoreFetchArchives,
  firestoreFetchClientWorkspace,
  firestoreFetchMediaBlob,
  firestoreFetchSpendingMeta,
  firestoreSaveAdminMonth,
  firestoreSaveClientWorkspace,
  firestoreSaveSpendingCategories,
  firestoreSaveSpendingPlan,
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

export async function fetchSpendingData(month: string, scope: 'month' | '12m' | 'all' = 'month') {
  try {
    return await requestJson<{
      transactions: BankTransaction[];
      categories: string[];
      overrides: Record<string, string>;
      spendingPlan: { month: string; items: SpendingPlanItem[]; updatedAt?: string };
      lastImport: { job_name: string; finished_at: string; message: string; source_signature: string; record_count: number } | null;
    }>(`/admin/spending?month=${encodeURIComponent(month)}&scope=${scope}`);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED') {
      const local = await getLocalBrowserSpendingData(month, scope);
      const meta = isCloudSignedIn()
        ? await firestoreFetchSpendingMeta(month).catch(() => ({ categories: [], overrides: {}, spendingPlan: { month, items: [] } }))
        : { categories: [], overrides: {}, spendingPlan: { month, items: [] } };
      return {
        transactions: local.transactions,
        categories: meta.categories,
        overrides: meta.overrides,
        spendingPlan: meta.spendingPlan,
        lastImport: local.lastImport,
      };
    }
    throw err;
  }
}

export async function saveSpendingOverride(id: string, category: string, kind?: string) {
  return requestJson<{ ok: boolean }>('/admin/spending/override', {
    method: 'PUT',
    body: JSON.stringify({ id, category, kind }),
  });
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
    return await requestJson<{
      status: string;
      message?: string;
      sourceFilename: string;
      insertedCount: number;
      updatedCount?: number;
      retainedCount: number;
      latestDate?: string | null;
      importedAt?: string;
      localFallback?: boolean;
    }>('/helper/import-checking-csv', {
      method: 'POST',
      body: JSON.stringify({ csvText, fileName }),
    });
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED') {
      return parseAndStoreCheckingCsvLocally(csvText, fileName);
    }
    throw err;
  }
}

export async function importBudgetWorkbook(base64: string, fileName: string) {
  try {
    return await requestJson<{
      status: string;
      message?: string;
      sourceFilename: string;
      insertedCount: number;
      updatedCount?: number;
      retainedCount: number;
      latestDate?: string | null;
      importedAt?: string;
      localFallback?: boolean;
    }>('/helper/import-budget-xlsx', {
      method: 'POST',
      body: JSON.stringify({ base64, fileName }),
    });
  } catch (err) {
    if (err instanceof ApiError && err.code === 'CONNECTION_REFUSED') {
      return parseAndStoreBudgetXlsxLocally(base64, fileName);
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
