import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BillAuditEntry,
  ClientId,
  ClientState,
  DataStoreDiagnostics,
  DeviceLayoutMode,
  MonthlyBudget,
} from '../types/index.ts';
import {
  ApiError,
  exportAdminTransfer,
  fetchAdminMonth,
  fetchAdminMonthsList,
  fetchClientWorkspace,
  fetchHealth,
  flushOfflineQueue,
  saveAdminMonth,
  saveClientWorkspace,
  verifyClientPin,
} from '../services/api.ts';
import { getQueuedMutations } from '../utils/idb.ts';
import { getCurrentMonthNY } from '../utils/dates.ts';
import {
  getFirebaseClients,
  signInCloudWithGoogle,
  subscribeFirebaseAuth,
} from '../services/firebaseClient.ts';
import { firestorePushLocalTransfer, firestoreSaveClientWorkspace } from '../services/firestoreSync.ts';

export interface ToastMessage {
  id: string;
  tone: 'success' | 'info' | 'warning' | 'error';
  title: string;
  detail?: string;
}

export interface ConflictState {
  type: 'client' | 'month';
  month?: string;
  serverUpdatedAt: string;
  localUpdatedAt: string;
  serverPayload: unknown;
  localPayload: unknown;
}

interface AppContextValue {
  activeClient: ClientId;
  switchClient: (clientId: ClientId) => Promise<void>;
  unlockedClients: Record<ClientId, boolean>;
  pinPromptClient: ClientId | null;
  submitPin: (pin: string) => Promise<boolean>;
  cancelPinPrompt: () => void;
  currentUser: string;
  setCurrentUser: (email: string) => void;
  theme: 'light' | 'lite-dark' | 'dark';
  setTheme: (theme: 'light' | 'lite-dark' | 'dark') => void;
  toggleTheme: () => void;
  deviceLayout: DeviceLayoutMode;
  setDeviceLayout: (mode: DeviceLayoutMode) => void;
  effectiveViewport: 'desktop' | 'ipad' | 'iphone';
  clientState: ClientState | null;
  updateClientState: (updater: (prev: ClientState) => ClientState, options?: { syncNow?: boolean }) => Promise<void>;
  selectedMonth: string;
  setSelectedMonth: (ym: string) => void;
  availableMonths: string[];
  currentMonthData: MonthlyBudget | null;
  loadMonth: (ym: string) => Promise<void>;
  saveMonth: (
    updated: MonthlyBudget,
    auditEntries?: BillAuditEntry[],
    snapshotReason?: string,
    forceOverwrite?: boolean,
    options?: { quiet?: boolean }
  ) => Promise<boolean>;
  syncLatest: () => Promise<void>;
  syncAndPushToCloud: () => Promise<boolean>;
  loading: boolean;
  syncing: boolean;
  pushingCloud: boolean;
  cloudUserEmail: string | null;
  diagnostics: DataStoreDiagnostics;
  toasts: ToastMessage[];
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;
  conflict: ConflictState | null;
  resolveConflict: (choice: 'keep-server' | 'overwrite-server') => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

const USER_OPTIONS = [
  'dglanville@gmail.com',
  'patrick.glanville@gmail.com',
  'theodore.glanville@gmail.com',
];

export { USER_OPTIONS };

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activeClient, setActiveClient] = useState<ClientId>(() => {
    const saved = localStorage.getItem('bn_active_client') as ClientId | null;
    return saved && ['patrick', 'theodore', 'admin'].includes(saved) ? saved : 'admin';
  });
  const [unlockedClients, setUnlockedClients] = useState<Record<ClientId, boolean>>({
    patrick: true,
    theodore: false,
    admin: true, // Default Admin unlocked on local desktop or prompt on switch; PIN gate toggles cleanly
  });
  const [pinPromptClient, setPinPromptClient] = useState<ClientId | null>(null);
  const [currentUser, setCurrentUserState] = useState<string>(
    () => localStorage.getItem('bn_current_user') || 'dglanville@gmail.com'
  );
  const [theme, setTheme] = useState<'light' | 'lite-dark' | 'dark'>(() => {
    const saved = localStorage.getItem('bn_theme');
    if (saved === 'dark' || saved === 'lite-dark') return saved;
    return 'light';
  });
  const [deviceLayout, setDeviceLayoutState] = useState<DeviceLayoutMode>(
    () => (localStorage.getItem('bn_device_layout') as DeviceLayoutMode) || 'auto'
  );
  const [windowWidth, setWindowWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );

  const [clientState, setClientState] = useState<ClientState | null>(null);
  const [serverUpdatedAt, setServerUpdatedAt] = useState<string>('');
  const [selectedMonth, setSelectedMonth] = useState<string>(() => getCurrentMonthNY());
  const [availableMonths, setAvailableMonths] = useState<string[]>([]);
  const [currentMonthData, setCurrentMonthData] = useState<MonthlyBudget | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [pushingCloud, setPushingCloud] = useState<boolean>(false);
  const [cloudUserEmail, setCloudUserEmail] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const monthServerUpdatedAtRef = useRef<Record<string, string>>({});
  const monthSaveChainRef = useRef<Promise<unknown>>(Promise.resolve());

  const [diagnostics, setDiagnostics] = useState<DataStoreDiagnostics>({
    appVersion: '2.0.0',
    siteBuildVersion: '2026.12.16-v4',
    source: 'local-cache',
    serverSaveTime: '',
    archiveManifestVersion: '',
    localEditTime: '',
    lastSuccessfulRefresh: '',
    pendingLocalEdits: 0,
    helperAvailable: false,
    syncError: null,
  });

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-4), { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5200);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('dark', 'lite-dark');
    if (theme === 'lite-dark') {
      root.classList.add('dark', 'lite-dark');
    } else if (theme === 'dark') {
      root.classList.add('dark');
    }
    localStorage.setItem('bn_theme', theme);
  }, [theme]);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const toggleTheme = useCallback(
    () => setTheme((t) => (t === 'light' ? 'lite-dark' : t === 'lite-dark' ? 'dark' : 'light')),
    []
  );

  const setDeviceLayout = useCallback((mode: DeviceLayoutMode) => {
    setDeviceLayoutState(mode);
    localStorage.setItem('bn_device_layout', mode);
  }, []);

  const effectiveViewport: 'desktop' | 'ipad' | 'iphone' = useMemo(() => {
    if (deviceLayout !== 'auto') return deviceLayout;
    if (windowWidth < 768) return 'iphone';
    if (windowWidth < 1100) return 'ipad';
    return 'desktop';
  }, [deviceLayout, windowWidth]);

  const setCurrentUser = useCallback((email: string) => {
    setCurrentUserState(email);
    localStorage.setItem('bn_current_user', email);
  }, []);

  const refreshDiagnostics = useCallback(async (fromCache: boolean, errorMsg: string | null = null) => {
    const queued = await getQueuedMutations();
    try {
      const h = await fetchHealth();
      setDiagnostics((prev) => ({
        ...prev,
        appVersion: h.appVersion,
        siteBuildVersion: h.siteBuildVersion,
        source: fromCache ? 'local-stale' : 'server',
        serverSaveTime: h.serverSaveTime || prev.serverSaveTime,
        archiveManifestVersion: h.archiveManifestVersion || prev.archiveManifestVersion,
        lastSuccessfulRefresh: fromCache ? prev.lastSuccessfulRefresh : new Date().toISOString(),
        pendingLocalEdits: queued.length,
        helperAvailable: h.helperAvailable,
        syncError: errorMsg,
      }));
    } catch {
      setDiagnostics((prev) => ({
        ...prev,
        source: prev.lastSuccessfulRefresh ? 'local-stale' : 'offline',
        pendingLocalEdits: queued.length,
        helperAvailable: false,
        syncError: errorMsg || 'Server unreachable — using cached snapshot.',
      }));
    }
  }, []);

  const loadMonth = useCallback(
    async (ym: string) => {
      setSelectedMonth(ym);
      try {
        const mb = await fetchAdminMonth(ym);
        if (mb.updatedAt) {
          monthServerUpdatedAtRef.current[ym] = mb.updatedAt;
        }
        setCurrentMonthData(mb);
        if (mb.fromCache) {
          setDiagnostics((d) => ({ ...d, source: 'local-stale' }));
        }
      } catch (err) {
        // If month does not exist on server yet, create empty placeholder view without mutating server
        setCurrentMonthData({
          month: ym,
          monthlyBudgetFund: 5000,
          monthlyCashUsed: 1000,
          bills: [],
        });
        if (err instanceof ApiError && err.status !== 404) {
          pushToast({ tone: 'warning', title: `Could not load ${ym}`, detail: err.message });
        }
      }
    },
    [pushToast]
  );

  const loadClientData = useCallback(
    async (cid: ClientId, monthOverride?: string, options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (silent) {
        setSyncing(true);
      } else {
        setLoading(true);
      }
      try {
        await flushOfflineQueue();
        const res = await fetchClientWorkspace(cid);
        setClientState({ ...res.state, clientId: cid });
        setServerUpdatedAt(res.updatedAt);

        if (cid === 'admin') {
          const listRes = await fetchAdminMonthsList().catch(() => ({ months: [] }));
          const months = listRes.months.map((m) => m.month);
          setAvailableMonths(months);
          const targetMonth = monthOverride || res.state.billMonth || months[0] || getCurrentMonthNY();
          await loadMonth(targetMonth);
        }
        await refreshDiagnostics(Boolean(res.fromCache), null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await refreshDiagnostics(true, msg);
        if (!silent) {
          pushToast({ tone: 'error', title: 'Failed to load workspace', detail: msg });
        }
      } finally {
        if (silent) {
          setSyncing(false);
        } else {
          setLoading(false);
        }
      }
    },
    [loadMonth, pushToast, refreshDiagnostics]
  );

  // Initial load & Firebase auth change reload
  const initializedRef = useRef(false);
  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true;
      loadClientData(activeClient);
    }
  }, [activeClient, loadClientData]);

  useEffect(() => {
    let firstEvent = true;
    return subscribeFirebaseAuth((user) => {
      setCloudUserEmail(user?.email || null);
      if (firstEvent) {
        firstEvent = false;
        if (!user) return;
      }
      if (user) {
        setCurrentUser(user.email || currentUser);
        loadClientData(activeClient, undefined, { silent: Boolean(clientState) });
      }
    });
  }, [activeClient, currentUser, loadClientData, setCurrentUser]);

  // Section 12: Hourly server refresh while active + foreground/focus return refresh
  const lastForegroundSyncRef = useRef<number>(0);
  useEffect(() => {
    const refreshIfDue = () => {
      const now = Date.now();
      if (now - lastForegroundSyncRef.current < 15_000) return;
      lastForegroundSyncRef.current = now;
      loadClientData(activeClient, selectedMonth, { silent: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshIfDue();
      }
    };
    const hourlyTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadClientData(activeClient, selectedMonth, { silent: true });
      }
    }, 60 * 60 * 1000);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', refreshIfDue);
    return () => {
      clearInterval(hourlyTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', refreshIfDue);
    };
  }, [activeClient, loadClientData, selectedMonth]);

  const switchClient = useCallback(
    async (cid: ClientId) => {
      if (cid !== 'patrick' && !unlockedClients[cid]) {
        setPinPromptClient(cid);
        return;
      }
      setActiveClient(cid);
      localStorage.setItem('bn_active_client', cid);
      await loadClientData(cid);
    },
    [loadClientData, unlockedClients]
  );

  const submitPin = useCallback(
    async (pin: string) => {
      if (!pinPromptClient) return false;
      try {
        const ok = await verifyClientPin(pinPromptClient, pin);
        if (ok) {
          const target = pinPromptClient;
          setUnlockedClients((prev) => ({ ...prev, [target]: true }));
          setPinPromptClient(null);
          setActiveClient(target);
          localStorage.setItem('bn_active_client', target);
          await loadClientData(target);
          return true;
        }
        return false;
      } catch {
        return false;
      }
    },
    [loadClientData, pinPromptClient]
  );

  const cancelPinPrompt = useCallback(() => setPinPromptClient(null), []);

  const updateClientState = useCallback(
    async (updater: (prev: ClientState) => ClientState, options?: { syncNow?: boolean }) => {
      if (!clientState) return;
      const next = updater(clientState);
      const localTime = new Date().toISOString();
      setClientState(next);
      setDiagnostics((d) => ({ ...d, localEditTime: localTime }));

      if (options?.syncNow !== false) {
        setSyncing(true);
        try {
          const res = await saveClientWorkspace(activeClient, next, serverUpdatedAt, currentUser, false);
          if (!res.queuedOffline) {
            setServerUpdatedAt(res.updatedAt);
            await refreshDiagnostics(false, null);
            if (res.cloudSyncError) {
              pushToast({
                tone: 'warning',
                title: 'Saved locally, cloud upload failed',
                detail: res.cloudSyncError,
              });
            }
          } else {
            await refreshDiagnostics(true, 'Offline — queued locally for sync.');
            pushToast({ tone: 'warning', title: 'Saved offline', detail: 'Changes queued and will sync when server returns.' });
          }
        } catch (err) {
          if (err instanceof ApiError && err.code === 'CONFLICT') {
            const body = err.data as any;
            setConflict({
              type: 'client',
              serverUpdatedAt: body.serverUpdatedAt,
              localUpdatedAt: localTime,
              serverPayload: body.serverState,
              localPayload: next,
            });
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            pushToast({ tone: 'error', title: 'Sync error', detail: msg });
          }
        } finally {
          setSyncing(false);
        }
      }
    },
    [activeClient, clientState, currentUser, pushToast, refreshDiagnostics, serverUpdatedAt]
  );

  const saveMonth = useCallback(
    async (
      updated: MonthlyBudget,
      auditEntries: BillAuditEntry[] = [],
      snapshotReason?: string,
      forceOverwrite = false,
      options?: { quiet?: boolean }
    ): Promise<boolean> => {
      const runSave = async (): Promise<boolean> => {
        setSyncing(true);
        const localTime = new Date().toISOString();
        setCurrentMonthData(updated);
        setDiagnostics((d) => ({ ...d, localEditTime: localTime }));
        const expectedAt =
          monthServerUpdatedAtRef.current[updated.month] ||
          updated.updatedAt ||
          currentMonthData?.updatedAt ||
          null;
        try {
          const res = await saveAdminMonth(updated.month, {
            monthlyBudgetFund: updated.monthlyBudgetFund,
            monthlyCashUsed: updated.monthlyCashUsed,
            bills: updated.bills,
            copiedForwardFrom: updated.copiedForwardFrom,
            deletedBillKeys: updated.deletedBillKeys,
            deletedBillNames: updated.deletedBillNames,
            expectedUpdatedAt: expectedAt,
            forceOverwrite,
            updatedBy: currentUser,
            auditEntries,
            snapshotReason,
          });
          if (res.updatedAt) {
            monthServerUpdatedAtRef.current[updated.month] = res.updatedAt;
          }
          setCurrentMonthData({ ...updated, updatedAt: res.updatedAt });
          if (!availableMonths.includes(updated.month)) {
            setAvailableMonths((prev) => [...prev, updated.month].sort().reverse());
          }
          await refreshDiagnostics(Boolean(res.queuedOffline), res.queuedOffline ? 'Queued offline' : null);
          if ((res as any).cloudSyncError) {
            pushToast({
              tone: 'warning',
              title: `Saved ${updated.month} locally, cloud upload failed`,
              detail: (res as any).cloudSyncError,
            });
          } else if (!options?.quiet || res.queuedOffline) {
            pushToast({
              tone: res.queuedOffline ? 'warning' : 'success',
              title: res.queuedOffline
                ? `Saved ${updated.month} offline`
                : `Saved ${res.billCount} bills for ${updated.month}`,
              detail: res.queuedOffline
                ? 'Server unreachable — queued for sync.'
                : `${(res as any).cloudSynced ? 'Synced to PC & Cloud · ' : ''}Server commit at ${new Date(res.updatedAt).toLocaleTimeString()}`,
            });
          }
          return true;
        } catch (err) {
          if (err instanceof ApiError && err.code === 'CONFLICT') {
            const body = err.data as any;
            setConflict({
              type: 'month',
              month: updated.month,
              serverUpdatedAt: body.serverUpdatedAt,
              localUpdatedAt: localTime,
              serverPayload: body.serverMonth,
              localPayload: updated,
            });
            return false;
          }
          const msg = err instanceof Error ? err.message : String(err);
          pushToast({ tone: 'error', title: `Save failed for ${updated.month}`, detail: msg });
          return false;
        } finally {
          setSyncing(false);
        }
      };

      const queued = monthSaveChainRef.current.then(runSave, runSave);
      monthSaveChainRef.current = queued.catch(() => false);
      return queued;
    },
    [availableMonths, currentMonthData?.updatedAt, currentUser, pushToast, refreshDiagnostics]
  );

  const syncLatest = useCallback(async () => {
    setSyncing(true);
    try {
      await flushOfflineQueue();
      await loadClientData(activeClient, selectedMonth);
      pushToast({ tone: 'success', title: 'Synced latest data', detail: 'Refreshed from authoritative server.' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast({ tone: 'error', title: 'Sync failed', detail: msg });
    } finally {
      setSyncing(false);
    }
  }, [activeClient, loadClientData, pushToast, selectedMonth]);

  const syncAndPushToCloud = useCallback(async (): Promise<boolean> => {
    setPushingCloud(true);
    setSyncing(true);
    try {
      let fb = getFirebaseClients();
      if (!fb) {
        throw new Error('Firebase is not configured. Open Cloud / Firebase to add your config.');
      }
      if (!fb.auth.currentUser) {
        const user = await signInCloudWithGoogle();
        setCloudUserEmail(user.email || null);
        fb = getFirebaseClients();
      }
      const actorEmail = fb?.auth.currentUser?.email || currentUser;

      // Step 1: Complete local sync first
      await flushOfflineQueue();
      await loadClientData(activeClient, selectedMonth);

      // Step 2: Push Admin months + Patrick & Theodore workspaces to Firebase Firestore
      const [transfer, patrickWs, theodoreWs] = await Promise.all([
        exportAdminTransfer(),
        fetchClientWorkspace('patrick').catch(() => null),
        fetchClientWorkspace('theodore').catch(() => null),
      ]);
      const pushRes = await firestorePushLocalTransfer(transfer, actorEmail);
      await Promise.all([
        patrickWs?.state
          ? firestoreSaveClientWorkspace('patrick', patrickWs.state, null, actorEmail, true).catch(() => {})
          : Promise.resolve(),
        theodoreWs?.state
          ? firestoreSaveClientWorkspace('theodore', theodoreWs.state, null, actorEmail, true).catch(() => {})
          : Promise.resolve(),
      ]);

      pushToast({
        tone: 'success',
        title: 'Synced & pushed to Firebase',
        detail: `${pushRes.monthCount} monthly budgets uploaded — mobile devices can pull now.`,
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast({ tone: 'error', title: 'Push to Firebase failed', detail: msg });
      return false;
    } finally {
      setSyncing(false);
      setPushingCloud(false);
    }
  }, [activeClient, currentUser, loadClientData, pushToast, selectedMonth]);

  const resolveConflict = useCallback(
    async (choice: 'keep-server' | 'overwrite-server') => {
      if (!conflict) return;
      if (choice === 'keep-server') {
        if (conflict.type === 'client') {
          setClientState(conflict.serverPayload as ClientState);
          setServerUpdatedAt(conflict.serverUpdatedAt);
        } else {
          const srvMonth = conflict.serverPayload as MonthlyBudget;
          if (srvMonth?.month && srvMonth?.updatedAt) {
            monthServerUpdatedAtRef.current[srvMonth.month] = srvMonth.updatedAt;
          }
          setCurrentMonthData(srvMonth);
        }
        setConflict(null);
        pushToast({ tone: 'info', title: 'Loaded newer server version' });
      } else {
        if (conflict.type === 'client') {
          const res = await saveClientWorkspace(
            activeClient,
            conflict.localPayload as ClientState,
            null,
            currentUser,
            true
          );
          setServerUpdatedAt(res.updatedAt);
          setConflict(null);
        } else if (conflict.month) {
          await saveMonth(conflict.localPayload as MonthlyBudget, [], 'Conflict resolution overwrite', true);
          setConflict(null);
        }
      }
    },
    [activeClient, conflict, currentUser, pushToast, saveMonth]
  );

  return (
    <AppContext.Provider
      value={{
        activeClient,
        switchClient,
        unlockedClients,
        pinPromptClient,
        submitPin,
        cancelPinPrompt,
        currentUser,
        setCurrentUser,
        theme,
        setTheme,
        toggleTheme,
        deviceLayout,
        setDeviceLayout,
        effectiveViewport,
        clientState,
        updateClientState,
        selectedMonth,
        setSelectedMonth,
        availableMonths,
        currentMonthData,
        loadMonth,
        saveMonth,
        syncLatest,
        syncAndPushToCloud,
        loading,
        syncing,
        pushingCloud,
        cloudUserEmail,
        diagnostics,
        toasts,
        pushToast,
        dismissToast,
        conflict,
        resolveConflict,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
