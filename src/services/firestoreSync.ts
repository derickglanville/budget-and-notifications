import {
  collection,
  doc,
  getDoc,
  getDocs,
  runTransaction,
  setDoc,
} from 'firebase/firestore';
import type {
  BankTransaction,
  BillAuditEntry,
  BillSnapshot,
  ClientId,
  ClientState,
  HistoryEntry,
  MonthlyBudget,
  SpendingPlanItem,
} from '../types/index.ts';
import { getFirebaseClients } from './firebaseClient.ts';

function clientDocId(clientId: ClientId): string {
  return `${clientId}-glanville`;
}

function requireFirestore() {
  const fb = getFirebaseClients();
  if (!fb) throw new Error('Firebase is not configured.');
  if (!fb.auth.currentUser) throw new Error('Please sign in to Firebase to access cloud records.');
  return { db: fb.db, user: fb.auth.currentUser, projectId: fb.config.projectId };
}

export async function firestoreFetchClientWorkspace(clientId: ClientId): Promise<{
  clientId: ClientId;
  updatedAt: string;
  updatedBy: string;
  archiveVersion: string;
  requiresPin: boolean;
  state: ClientState;
}> {
  const { db } = requireFirestore();
  const snap = await getDoc(doc(db, 'tracker_state', clientDocId(clientId)));
  if (!snap.exists()) {
    throw new Error(`Firestore document tracker_state/${clientDocId(clientId)} does not exist yet.`);
  }
  const data = snap.data() as any;
  const state: ClientState = { ...(data.state || {}), clientId };

  if (clientId === 'admin') {
    const [hmSnap, vzSnap] = await Promise.all([
      getDoc(doc(db, 'tracker_state', 'admin-home-maintenance')).catch(() => null),
      getDoc(doc(db, 'tracker_state', 'cellphone-history-notes')).catch(() => null),
    ]);
    if (hmSnap?.exists()) {
      (state as any).homeMaintenance = hmSnap.data();
    }
    if (vzSnap?.exists()) {
      (state as any).cellphoneHistoryNotes = vzSnap.data()?.notes || [];
    }
  }

  return {
    clientId,
    updatedAt: data.updated_at || new Date().toISOString(),
    updatedBy: data.updated_by || 'cloud',
    archiveVersion: data.archive_version || '',
    requiresPin: clientId !== 'patrick',
    state,
  };
}

export async function firestoreSaveClientWorkspace(
  clientId: ClientId,
  state: ClientState,
  expectedUpdatedAt: string | null,
  updatedBy: string,
  forceOverwrite = false
): Promise<{ ok: boolean; updatedAt: string; updatedBy: string }> {
  const { db, user } = requireFirestore();
  const ref = doc(db, 'tracker_state', clientDocId(clientId));
  const actor = updatedBy || user.email || 'cloud-user';
  const nowIso = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const cur = await tx.get(ref);
    if (cur.exists()) {
      const curData = cur.data() as any;
      if (expectedUpdatedAt && !forceOverwrite && curData.updated_at > expectedUpdatedAt) {
        const conflictErr: any = new Error('Conflict: Firestore has a newer snapshot than your local edits.');
        conflictErr.code = 'CONFLICT';
        conflictErr.status = 409;
        conflictErr.data = {
          serverUpdatedAt: curData.updated_at,
          serverUpdatedBy: curData.updated_by,
          serverState: curData.state,
        };
        throw conflictErr;
      }
    }

    const cleanState: any = { ...state };
    const homeMaint = cleanState.homeMaintenance;
    const cellphoneNotes = cleanState.cellphoneHistoryNotes;
    if (clientId === 'admin') {
      delete cleanState.billSnapshots;
      delete cleanState.billAuditLog;
      delete cleanState.history;
      delete cleanState.homeMaintenance;
      delete cleanState.cellphoneHistoryNotes;
    }

    tx.set(
      ref,
      {
        id: clientDocId(clientId),
        client_id: clientId,
        updated_at: nowIso,
        updated_by: actor,
        state: cleanState,
      },
      { merge: true }
    );

    if (clientId === 'admin' && homeMaint) {
      tx.set(doc(db, 'tracker_state', 'admin-home-maintenance'), {
        ...homeMaint,
        kind: 'home-maintenance',
        updated_at: nowIso,
      });
    }
    if (clientId === 'admin' && cellphoneNotes) {
      tx.set(doc(db, 'tracker_state', 'cellphone-history-notes'), {
        kind: 'cellphone-history-notes',
        notes: cellphoneNotes,
        updated_at: nowIso,
      });
    }
  });

  return { ok: true, updatedAt: nowIso, updatedBy: actor };
}

export async function firestoreFetchAllAdminMonths(): Promise<Record<string, MonthlyBudget>> {
  const { db } = requireFirestore();
  const adminSnap = await getDoc(doc(db, 'tracker_state', 'admin-glanville'));
  const combined: Record<string, MonthlyBudget> = {};

  // Load archived historical years (2021..2026) first
  try {
    const histCol = await getDocs(collection(db, 'tracker_state', 'admin-glanville', 'budget_history'));
    histCol.forEach((d) => {
      if (d.id === 'manifest') return;
      const months = (d.data() as any)?.months || {};
      Object.assign(combined, months);
    });
  } catch {
    // subcollection may not exist yet
  }

  // Authoritative monthlyBudgets in admin-glanville override historical entries
  if (adminSnap.exists()) {
    const mb = (adminSnap.data() as any)?.state?.monthlyBudgets || {};
    for (const [ym, val] of Object.entries(mb)) {
      combined[ym] = { ...(val as MonthlyBudget), month: ym };
    }
  }
  return combined;
}

export async function firestoreFetchAdminMonth(ym: string): Promise<MonthlyBudget> {
  const all = await firestoreFetchAllAdminMonths();
  const found = all[ym];
  if (!found) {
    throw new Error(`Month ${ym} not found in Firestore.`);
  }
  return found;
}

export async function firestoreSaveAdminMonth(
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
): Promise<{ ok: boolean; month: string; billCount: number; updatedAt: string; archiveVersion: string }> {
  const { db, user } = requireFirestore();
  const ref = doc(db, 'tracker_state', 'admin-glanville');
  const nowIso = new Date().toISOString();
  const actor = payload.updatedBy || user.email || 'cloud-user';

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) {
      throw new Error('admin-glanville document missing in Firestore.');
    }
    const curData = snap.data() as any;
    const state = curData.state || {};
    const monthlyBudgets = state.monthlyBudgets || {};
    const existingMonth = monthlyBudgets[month];

    if (
      existingMonth?.updatedAt &&
      payload.expectedUpdatedAt &&
      !payload.forceOverwrite &&
      existingMonth.updatedAt > payload.expectedUpdatedAt
    ) {
      const conflictErr: any = new Error(`Month ${month} has newer server data in Firestore.`);
      conflictErr.code = 'CONFLICT';
      conflictErr.status = 409;
      conflictErr.data = {
        serverUpdatedAt: existingMonth.updatedAt,
        serverMonth: existingMonth,
      };
      throw conflictErr;
    }

    const updatedMonth: MonthlyBudget = {
      month,
      monthlyBudgetFund: payload.monthlyBudgetFund,
      monthlyCashUsed: payload.monthlyCashUsed,
      bills: payload.bills,
      copiedForwardFrom: payload.copiedForwardFrom || null,
      deletedBillKeys: payload.deletedBillKeys || [],
      deletedBillNames: payload.deletedBillNames || [],
      updatedAt: nowIso,
    };

    const nextState = {
      ...state,
      billMonth: month,
      monthlyBudgets: {
        ...monthlyBudgets,
        [month]: updatedMonth,
      },
    };

    tx.set(
      ref,
      {
        updated_at: nowIso,
        updated_by: actor,
        state: nextState,
      },
      { merge: true }
    );
  });

  // Append audit entries / snapshots if archive_version exists
  if (payload.auditEntries?.length || payload.snapshotReason) {
    try {
      const adminSnap = await getDoc(ref);
      const archVer = (adminSnap.data() as any)?.archive_version;
      if (archVer && payload.auditEntries?.length) {
        const auditRef = doc(db, 'tracker_state', 'admin-glanville', 'archives', `${archVer}-billAuditLog-0`);
        const curAudit = await getDoc(auditRef);
        const existingVals = curAudit.exists() ? (curAudit.data() as any).values || [] : [];
        await setDoc(
          auditRef,
          {
            archive_version: archVer,
            field: 'billAuditLog',
            index: 0,
            values: [...payload.auditEntries, ...existingVals].slice(0, 500),
          },
          { merge: true }
        );
      }
      if (archVer && payload.snapshotReason) {
        const snapRef = doc(db, 'tracker_state', 'admin-glanville', 'archives', `${archVer}-billSnapshots-0`);
        const curSnap = await getDoc(snapRef);
        const existingVals = curSnap.exists() ? (curSnap.data() as any).values || [] : [];
        const newSnap: BillSnapshot = {
          id: crypto.randomUUID(),
          month,
          reason: payload.snapshotReason,
          bills: payload.bills,
          createdAt: nowIso,
          createdByEmail: actor,
          createdByName: actor,
          clientId: 'admin',
        };
        await setDoc(
          snapRef,
          {
            archive_version: archVer,
            field: 'billSnapshots',
            index: 0,
            values: [newSnap, ...existingVals].slice(0, 60),
          },
          { merge: true }
        );
      }
    } catch {
      // non-fatal archive append failure
    }
  }

  return { ok: true, month, billCount: payload.bills.length, updatedAt: nowIso, archiveVersion: nowIso };
}

export async function firestoreFetchArchives<T = BillSnapshot | BillAuditEntry | HistoryEntry>(
  kind: 'billSnapshots' | 'billAuditLog' | 'history'
): Promise<T[]> {
  const { db } = requireFirestore();
  const adminSnap = await getDoc(doc(db, 'tracker_state', 'admin-glanville'));
  const archVer = (adminSnap.data() as any)?.archive_version;
  if (!archVer) return [];
  const docSnap = await getDoc(doc(db, 'tracker_state', 'admin-glanville', 'archives', `${archVer}-${kind}-0`));
  if (!docSnap.exists()) return [];
  return ((docSnap.data() as any).values || []) as T[];
}

export async function firestoreFetchSpendingMeta(month: string) {
  const { db } = requireFirestore();
  const [catSnap, planSnap] = await Promise.all([
    getDoc(doc(db, 'tracker_state', 'admin-glanville-spending-categories')).catch(() => null),
    getDoc(doc(db, 'tracker_state', `admin-glanville-spending-plan-${month}`)).catch(() => null),
  ]);
  return {
    categories: catSnap?.exists() ? ((catSnap.data() as any).categories as string[]) || [] : [],
    overrides: catSnap?.exists() ? ((catSnap.data() as any).overrides as Record<string, string>) || {} : {},
    spendingPlan: planSnap?.exists()
      ? (planSnap.data() as { month: string; items: SpendingPlanItem[]; updatedAt?: string })
      : { month, items: [] },
  };
}

export async function firestoreSaveSpendingPlan(month: string, items: SpendingPlanItem[]) {
  const { db } = requireFirestore();
  const nowIso = new Date().toISOString();
  const plan = { month, items, updatedAt: nowIso };
  await setDoc(doc(db, 'tracker_state', `admin-glanville-spending-plan-${month}`), plan, { merge: true });
  return { ok: true, spendingPlan: plan };
}

export async function firestoreSaveSpendingTransactions(rows: BankTransaction[]) {
  const { db } = requireFirestore();
  const nowIso = new Date().toISOString();
  const byYear = new Map<number, BankTransaction[]>();
  for (const tx of rows) {
    const yr = Number(String(tx.date || '').slice(0, 4));
    if (!Number.isFinite(yr) || yr < 2000) continue;
    const compact: BankTransaction = {
      id: tx.id,
      date: tx.date,
      description: tx.description,
      deposit: tx.deposit ?? null,
      deduct: tx.deduct ?? null,
      balance: tx.balance ?? null,
      category: tx.category,
      kind: tx.kind,
      ...(tx.overrideCategory ? { overrideCategory: tx.overrideCategory } : {}),
      ...(tx.sheetRow ? { sheetRow: tx.sheetRow } : {}),
      ...(tx.sourceFile ? { sourceFile: tx.sourceFile } : {}),
    };
    const arr = byYear.get(yr) || [];
    arr.push(compact);
    byYear.set(yr, arr);
  }

  const years = Array.from(byYear.keys()).sort((a, b) => b - a);
  await Promise.all(
    years.map((yr) => {
      const yrRows = byYear.get(yr) || [];
      return setDoc(doc(db, 'tracker_state', `admin-glanville-spending-sync-${yr}`), {
        year: yr,
        rows: yrRows,
        rowCount: yrRows.length,
        updatedAt: nowIso,
      });
    })
  );

  await setDoc(doc(db, 'tracker_state', 'admin-glanville-spending-sync-index'), {
    years,
    rowCount: rows.length,
    updatedAt: nowIso,
  });

  return { ok: true, years, rowCount: rows.length, updatedAt: nowIso };
}

export async function firestoreFetchSpendingTransactions(
  month: string,
  scope: 'month' | '12m' | 'all'
): Promise<{ transactions: BankTransaction[]; updatedAt: string | null }> {
  const { db } = requireFirestore();
  const idxSnap = await getDoc(doc(db, 'tracker_state', 'admin-glanville-spending-sync-index')).catch(() => null);
  if (!idxSnap || !idxSnap.exists()) {
    return { transactions: [], updatedAt: null };
  }
  const idxData = idxSnap.data() as { years?: number[]; updatedAt?: string };
  const availableYears = Array.isArray(idxData.years) ? idxData.years : [];
  if (availableYears.length === 0) {
    return { transactions: [], updatedAt: idxData.updatedAt || null };
  }

  const targetYear = Number(String(month || '').slice(0, 4)) || new Date().getFullYear();
  const yearsToFetch =
    scope === 'month'
      ? availableYears.filter((y) => y === targetYear)
      : scope === '12m'
      ? availableYears.filter((y) => y === targetYear || y === targetYear - 1)
      : availableYears;

  const finalYears = yearsToFetch.length > 0 ? yearsToFetch : availableYears.slice(0, 2);
  const snaps = await Promise.all(
    finalYears.map((yr) =>
      getDoc(doc(db, 'tracker_state', `admin-glanville-spending-sync-${yr}`)).catch(() => null)
    )
  );

  const all: BankTransaction[] = [];
  for (const snap of snaps) {
    if (snap && snap.exists()) {
      const yrRows = ((snap.data() as { rows?: BankTransaction[] }).rows || []) as BankTransaction[];
      all.push(...yrRows);
    }
  }
  all.sort((a, b) => (b.date || '').localeCompare(a.date || '') || Number(a.sheetRow || 0) - Number(b.sheetRow || 0));

  const filtered =
    scope === 'month' && month
      ? all.filter((t) => (t.date || '').startsWith(month))
      : scope === '12m'
      ? all.slice(0, 1500)
      : all;

  return { transactions: filtered, updatedAt: idxData.updatedAt || null };
}

export async function firestoreSaveSpendingCategories(categories: string[], overrides: Record<string, string>) {
  const { db } = requireFirestore();
  const nowIso = new Date().toISOString();
  await setDoc(
    doc(db, 'tracker_state', 'admin-glanville-spending-categories'),
    { categories, overrides, updatedAt: nowIso },
    { merge: true }
  );
  return { ok: true };
}

export async function firestoreFetchMediaBlob(id: string) {
  const { db } = requireFirestore();
  const snap = await getDoc(doc(db, 'tracker_state', id));
  if (!snap.exists()) throw new Error('Media document not found in Firestore.');
  const d = snap.data() as any;
  const mime = d.enhancedMime || d.originalMime || 'image/jpeg';
  const b64 = d.enhancedBase64 || d.originalBase64 || '';
  return { id, kind: d.kind || 'image', name: d.name || id, mime, dataUrl: `data:${mime};base64,${b64}` };
}

/**
 * Push a full Admin JSON Transfer (from local SQLite) up to Firebase Firestore so
 * away-from-home mobile devices immediately see desktop edits.
 */
export async function firestorePushLocalTransfer(
  transfer: any,
  actorEmail: string,
  spending?: {
    transactions?: BankTransaction[];
    categories?: string[];
    overrides?: Record<string, string>;
    spendingPlan?: { month: string; items: SpendingPlanItem[] };
  }
) {
  const { db } = requireFirestore();
  const nowIso = new Date().toISOString();
  const monthlyBudgets = transfer?.state?.monthlyBudgets || {};
  const rootState = { ...(transfer?.state || {}), monthlyBudgets };
  const homeMaint = rootState.homeMaintenance;
  const cellphoneNotes = rootState.cellphoneHistoryNotes;
  delete rootState.homeMaintenance;
  delete rootState.cellphoneHistoryNotes;
  delete rootState.billSnapshots;
  delete rootState.billAuditLog;
  delete rootState.history;

  await setDoc(
    doc(db, 'tracker_state', 'admin-glanville'),
    {
      id: 'admin-glanville',
      client_id: 'admin',
      updated_at: nowIso,
      updated_by: actorEmail,
      state: rootState,
    },
    { merge: true }
  );

  if (homeMaint) {
    await setDoc(doc(db, 'tracker_state', 'admin-home-maintenance'), {
      ...homeMaint,
      updated_at: nowIso,
    });
  }
  if (cellphoneNotes) {
    await setDoc(doc(db, 'tracker_state', 'cellphone-history-notes'), {
      notes: cellphoneNotes,
      updated_at: nowIso,
    });
  }

  let spendingRowCount = 0;
  if (spending?.categories || spending?.overrides) {
    await firestoreSaveSpendingCategories(spending.categories || [], spending.overrides || {});
  }
  if (spending?.spendingPlan?.month && Array.isArray(spending.spendingPlan.items)) {
    await firestoreSaveSpendingPlan(spending.spendingPlan.month, spending.spendingPlan.items);
  }
  if (Array.isArray(spending?.transactions) && spending.transactions.length > 0) {
    const res = await firestoreSaveSpendingTransactions(spending.transactions);
    spendingRowCount = res.rowCount;
  }

  return { ok: true, pushedAt: nowIso, monthCount: Object.keys(monthlyBudgets).length, spendingRowCount };
}
