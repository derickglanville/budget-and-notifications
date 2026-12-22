import React, { useEffect, useState } from 'react';
import { AlertCircle, Bell, CheckCircle2, CreditCard, Flame, Info, ListTodo, Wallet, X } from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext.tsx';
import { TopHeader } from './components/layout/TopHeader.tsx';
import { PinGateModal } from './components/layout/PinGateModal.tsx';
import { ConflictModal } from './components/layout/ConflictModal.tsx';
import { DataStoreModal, type DataStoreTab } from './components/layout/DataStoreModal.tsx';
import { CloudAuthPanel } from './components/layout/CloudAuthPanel.tsx';
import { ProcessGuideModal } from './components/layout/ProcessGuideModal.tsx';
import { ClientTasksView } from './components/tasks/ClientTasksView.tsx';
import { HistoryModal, MomMedicationModal, ReportsModal } from './components/tasks/ClientReportsModals.tsx';
import { MonthlyBillsView, type AdminToolId } from './components/bills/MonthlyBillsView.tsx';
import { SpendingModal } from './components/tools/SpendingModal.tsx';
import { VerizonModal } from './components/tools/VerizonModal.tsx';
import { HeatingOilModal } from './components/tools/HeatingOilModal.tsx';
import {
  AskBillAIModal,
  CarServiceModal,
  HomeMaintenanceModal,
  HospitalPlanModal,
  InsurancePlansModal,
  NotesRemindersModal,
  NotificationsCenterModal,
  YorktownTaxesModal,
} from './components/tools/HouseholdModulesModals.tsx';
import { fetchNotifications } from './services/api.ts';

const DashboardShell: React.FC = () => {
  const { activeClient, clientState, loading, effectiveViewport, toasts, dismissToast } = useApp();

  const [dataStoreOpen, setDataStoreOpen] = useState(false);
  const [dataStoreTab, setDataStoreTab] = useState<DataStoreTab>('status');
  const [processGuideOpen, setProcessGuideOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [momMedsOpen, setMomMedsOpen] = useState(false);
  const [reportMode, setReportMode] = useState<'urgency' | 'changes' | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activeAdminTool, setActiveAdminTool] = useState<AdminToolId | null>(null);
  const [pendingAlertsCount, setPendingAlertsCount] = useState(0);
  const [mobileSection, setMobileSection] = useState<'bills' | 'tasks'>('bills');

  useEffect(() => {
    fetchNotifications()
      .then((res) => setPendingAlertsCount((res.candidates || []).filter((c) => !c.alreadySent).length))
      .catch(() => {});
  }, [activeClient]);

  const containerMaxClass =
    effectiveViewport === 'iphone'
      ? 'max-w-[430px] mx-auto'
      : effectiveViewport === 'ipad'
      ? 'max-w-[1024px] mx-auto'
      : 'max-w-[1860px] mx-auto';

  return (
    <div className="min-h-screen bg-[#f6f4ef] text-[#1a1917] transition-colors duration-200 pb-20 sm:pb-8 dark:bg-slate-950 dark:text-slate-100">
      <TopHeader
        onOpenDataStore={() => {
          setDataStoreTab('status');
          setDataStoreOpen(true);
        }}
        onOpenCloudSync={() => {
          setDataStoreTab('cloud');
          setDataStoreOpen(true);
        }}
        onOpenProcessGuide={() => setProcessGuideOpen(true)}
        onOpenNotifications={() => setNotificationsOpen(true)}
        onOpenMomMeds={() => setMomMedsOpen(true)}
        onOpenUrgencyReport={() => setReportMode('urgency')}
        onOpenChangeReport={() => setReportMode('changes')}
        onOpenHistory={() => setHistoryOpen(true)}
        notificationBadgeCount={pendingAlertsCount}
      />

      <main className={`${containerMaxClass} space-y-5 px-2 py-4 sm:px-3`}>
        {loading && !clientState ? (
          <div className="rounded-2xl border border-[#e6e2d8] bg-[#faf8f4] p-10 text-center text-sm text-[#6b675e] shadow-[0_1px_3px_rgba(0,0,0,0.03)] dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
            Loading {activeClient} workspace...
          </div>
        ) : !clientState ? (
          <div className="mx-auto max-w-xl rounded-2xl border border-[#e6e2d8] bg-[#faf8f4] p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-1 text-base font-bold">Connect to Your Cloud Workspace</h2>
            <p className="mb-4 text-xs text-[#6b675e] dark:text-slate-400">
              Sign in with Firebase to load your synchronized household data away from home, or open Data Store to import a JSON snapshot.
            </p>
            <CloudAuthPanel />
          </div>
        ) : (
          <>
            {activeClient === 'admin' && (effectiveViewport !== 'iphone' || mobileSection === 'bills') && (
              <MonthlyBillsView
                onOpenTool={(t) => setActiveAdminTool(t)}
                onOpenSqliteQuery={() => {
                  setDataStoreTab('sqlite');
                  setDataStoreOpen(true);
                }}
              />
            )}

            {(activeClient !== 'admin' || effectiveViewport !== 'iphone' || mobileSection === 'tasks') && (
              <ClientTasksView />
            )}
          </>
        )}
      </main>

      {/* Mobile / iPhone Bottom Navigation Bar (>=44px touch targets) */}
      {effectiveViewport === 'iphone' && (
        <nav
          aria-label="Mobile navigation"
          className="fixed bottom-0 left-0 right-0 z-30 flex items-center justify-around border-t border-[#e3dfd4] bg-[#faf8f4]/95 px-2 pt-1.5 safe-pb backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95"
        >
          {activeClient === 'admin' && (
            <button
              type="button"
              onClick={() => setMobileSection('bills')}
              className={`touch-target flex flex-col items-center justify-center rounded-xl px-3 py-1 text-[11px] font-semibold ${
                mobileSection === 'bills' ? 'text-[#1f7a4c] dark:text-emerald-400' : 'text-[#6b675e] dark:text-slate-400'
              }`}
            >
              <CreditCard className="h-5 w-5" />
              Bills
            </button>
          )}
          <button
            type="button"
            onClick={() => setMobileSection('tasks')}
            className={`touch-target flex flex-col items-center justify-center rounded-xl px-3 py-1 text-[11px] font-semibold ${
              activeClient !== 'admin' || mobileSection === 'tasks'
                ? 'text-[#1f7a4c] dark:text-emerald-400'
                : 'text-[#6b675e] dark:text-slate-400'
            }`}
          >
            <ListTodo className="h-5 w-5" />
            Tasks
          </button>
          {activeClient === 'admin' && (
            <>
              <button
                type="button"
                onClick={() => setActiveAdminTool('spending')}
                className="touch-target flex flex-col items-center justify-center rounded-xl px-3 py-1 text-[11px] font-semibold text-[#5c5953] dark:text-slate-300"
              >
                <Wallet className="h-5 w-5" />
                Spending
              </button>
              <button
                type="button"
                onClick={() => setActiveAdminTool('oil')}
                className="touch-target flex flex-col items-center justify-center rounded-xl px-3 py-1 text-[11px] font-semibold text-[#5c5953] dark:text-slate-300"
              >
                <Flame className="h-5 w-5" />
                Oil
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setNotificationsOpen(true)}
            className="touch-target relative flex flex-col items-center justify-center rounded-xl px-3 py-1 text-[11px] font-semibold text-[#5c5953] dark:text-slate-300"
          >
            <Bell className="h-5 w-5" />
            Alerts
            {pendingAlertsCount > 0 && (
              <span className="absolute right-2 top-1 h-2 w-2 rounded-full bg-[#b91c1c]" />
            )}
          </button>
        </nav>
      )}

      {/* Toast Stack (z-[90] so notifications remain visible above z-50 modals) */}
      <div className="fixed bottom-18 right-3 z-[90] flex max-w-sm flex-col gap-2 sm:bottom-4" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`flex items-start gap-2.5 rounded-2xl border p-3 shadow-lg backdrop-blur-md ${
              t.tone === 'error'
                ? 'border-[#fecaca] bg-[#fef2f2]/95 text-[#7f1d1d] dark:border-rose-800 dark:bg-rose-950/95 dark:text-rose-100'
                : t.tone === 'warning'
                ? 'border-[#fde68a] bg-[#fef3c7]/95 text-[#78350f] dark:border-amber-800 dark:bg-amber-950/95 dark:text-amber-100'
                : 'border-[#dcd8ce] bg-[#faf8f4]/95 text-[#1a1917] dark:border-slate-700 dark:bg-slate-900/95 dark:text-slate-100'
            }`}
          >
            {t.tone === 'error' ? (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            ) : t.tone === 'warning' || t.tone === 'info' ? (
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#1f7a4c] dark:text-emerald-400" />
            )}
            <div className="min-w-0 flex-1 text-xs">
              <div className="font-bold">{t.title}</div>
              {t.detail && <div className="mt-0.5 opacity-85">{t.detail}</div>}
            </div>
            <button type="button" onClick={() => dismissToast(t.id)} aria-label="Dismiss notification">
              <X className="h-3.5 w-3.5 opacity-60 hover:opacity-100" />
            </button>
          </div>
        ))}
      </div>

      {/* Global & Admin Modals */}
      <PinGateModal />
      <ConflictModal />
      <DataStoreModal open={dataStoreOpen} onClose={() => setDataStoreOpen(false)} initialTab={dataStoreTab} />
      <ProcessGuideModal open={processGuideOpen} onClose={() => setProcessGuideOpen(false)} />
      <NotificationsCenterModal
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        onCountChange={setPendingAlertsCount}
      />
      <MomMedicationModal open={momMedsOpen} onClose={() => setMomMedsOpen(false)} />
      <ReportsModal mode={reportMode} onClose={() => setReportMode(null)} />
      <HistoryModal open={historyOpen} onClose={() => setHistoryOpen(false)} />

      {/* Admin Tools */}
      <SpendingModal open={activeAdminTool === 'spending'} onClose={() => setActiveAdminTool(null)} />
      <VerizonModal open={activeAdminTool === 'verizon'} onClose={() => setActiveAdminTool(null)} />
      <HeatingOilModal open={activeAdminTool === 'oil'} onClose={() => setActiveAdminTool(null)} />
      <YorktownTaxesModal open={activeAdminTool === 'yorktown'} onClose={() => setActiveAdminTool(null)} />
      <InsurancePlansModal open={activeAdminTool === 'insurance'} onClose={() => setActiveAdminTool(null)} />
      <HospitalPlanModal open={activeAdminTool === 'hospital'} onClose={() => setActiveAdminTool(null)} />
      <CarServiceModal open={activeAdminTool === 'car-service'} onClose={() => setActiveAdminTool(null)} />
      <HomeMaintenanceModal open={activeAdminTool === 'home-maintenance'} onClose={() => setActiveAdminTool(null)} />
      <NotesRemindersModal open={activeAdminTool === 'notes'} onClose={() => setActiveAdminTool(null)} />
      <AskBillAIModal open={activeAdminTool === 'ask-ai'} onClose={() => setActiveAdminTool(null)} />
    </div>
  );
};

export function App() {
  return (
    <AppProvider>
      <DashboardShell />
    </AppProvider>
  );
}

export default App;
