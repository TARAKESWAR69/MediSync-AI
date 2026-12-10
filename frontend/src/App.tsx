import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { MotionConfig } from "framer-motion";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import { I18nProvider, useI18n } from "./i18n";
import { apiGet, apiPost, invalidateApiCache, prefetchApiGet } from "./lib/api";
import type { DemoStatus, DemoTourFocus, MoreSubSection, NavSection } from "./types/api";
import { AppShell } from "./components/layout/AppShell";
import { AmbientBotanicalBackground } from "./components/layout/AmbientBotanicalBackground";
import { DemoBanner, DemoStartingBanner } from "./components/layout/DemoBanner";
import { ErrorBanner, LoadingState } from "./components/ui/Primitives";
import { OverviewPage } from "./pages/OverviewPage";
import { TransfersPage } from "./pages/TransfersPage";

const InventoryPage = lazy(() => import("./pages/InventoryPage").then((module) => ({ default: module.InventoryPage })));
const ShortagesPage = lazy(() => import("./pages/ShortagesPage").then((module) => ({ default: module.ShortagesPage })));
const MorePage = lazy(() => import("./pages/MorePage").then((module) => ({ default: module.MorePage })));

function WorkspaceShell() {
  const { user, loading, error, retrySession } = useAuth();
  const { t } = useI18n();
  const [section, setSection] = useState<NavSection>("overview");
  const [inventorySubTab, setInventorySubTab] = useState<"stock" | "expiry" | "movements" | "quality">("stock");
  const [shortageSubTab, setShortageSubTab] = useState<"predictions" | "copilot" | "simulation">("predictions");
  const [transfersSubTab, setTransfersSubTab] = useState<"queue" | "history">("queue");
  const [visitedSections, setVisitedSections] = useState<Set<NavSection>>(() => new Set(["overview"]));
  const [moreSub, setMoreSub] = useState<MoreSubSection | null>(null);
  const [horizonDays, setHorizonDays] = useState<number>(7);
  const [refreshKey, setRefreshKey] = useState(0);
  const [demoPanelOpen, setDemoPanelOpen] = useState(false);
  const [demoStarting, setDemoStarting] = useState(false);
  const [demoStatus, setDemoStatus] = useState<DemoStatus | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const demoStepRef = useRef(1);
  const pendingDemoStepRef = useRef<number | null>(null);
  const demoStepSyncInFlightRef = useRef(false);
  const demoStepSyncTimerRef = useRef<number | null>(null);
  const [shortageTarget, setShortageTarget] = useState<{ medicineId: string; facilityId?: string } | null>(null);
  const [inventoryTarget, setInventoryTarget] = useState<{ medicineName: string; facilityName?: string } | null>(null);
  const userId = user?.id ?? null;
  const userRole = user?.role ?? null;
  const userFacilityId = user?.facility_id ?? null;

  useEffect(() => {
    const startupWindow = window as Window & { __medisyncStartupTimer?: number };
    window.clearTimeout(startupWindow.__medisyncStartupTimer);
  }, []);

  useEffect(() => {
    if (!userId) return;
    setVisitedSections(new Set<NavSection>(["overview", section]));
    const timer = window.setTimeout(() => {
      const invFacFilter =
        userRole === "pharmacist" && userFacilityId
          ? `&facility_id=${encodeURIComponent(userFacilityId)}`
          : "";
      const radarFacFilter =
        userRole === "hospital_admin" && userFacilityId
          ? `&facility_id=${encodeURIComponent(userFacilityId)}`
          : "";
      void Promise.all([
        prefetchApiGet(`/api/inventory/balances?limit=80${invFacFilter}`),
        prefetchApiGet(`/api/procurement/expiry-rescue?within_days=60`),
        prefetchApiGet(`/api/inventory/movements?limit=25`),
        prefetchApiGet(`/api/inventory/data-quality`),
        prefetchApiGet(`/api/intelligence/crisis-radar?horizon_days=${horizonDays}&limit=100${radarFacFilter}`),
        prefetchApiGet(`/api/redistribution/proposals`),
        prefetchApiGet(`/api/redistribution/transfers`),
        prefetchApiGet(`/api/admin/settings`),
      ]);
    }, 20);
    return () => window.clearTimeout(timer);
  }, [userId, userRole, userFacilityId, horizonDays, refreshKey]);

  useEffect(() => {
    if (!userId) return;
    const timer = window.setTimeout(() => {
      void Promise.allSettled([
        import("./pages/InventoryPage"),
        import("./pages/ShortagesPage"),
        import("./pages/MorePage"),
      ]);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [userId]);

  const demoTourFocus: DemoTourFocus | null =
    demoPanelOpen && demoStatus && demoStatus.is_active && demoStatus.current_step >= 1
      ? {
          step: demoStatus.current_step,
          targetFacilityId: demoStatus.target_facility_id,
          targetMedicineId: demoStatus.target_medicine_id,
          donorFacilityId: demoStatus.donor_facility_id,
          proposalId: demoStatus.proposal?.id ?? null,
        }
      : null;

  useEffect(() => {
    if (!demoTourFocus) return;
    const frame = window.requestAnimationFrame(() => {
      const targetEl = document.querySelector("[data-tour-target]");
      if (targetEl && typeof targetEl.scrollIntoView === "function") {
        targetEl.scrollIntoView({ behavior: "auto", block: "center" });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [demoTourFocus?.step, section, inventorySubTab, shortageSubTab, transfersSubTab, refreshKey]);

  useEffect(() => {
    if (demoStatus) demoStepRef.current = demoStatus.current_step;
  }, [demoStatus?.current_step]);

  useEffect(() => () => {
    if (demoStepSyncTimerRef.current !== null) {
      window.clearTimeout(demoStepSyncTimerRef.current);
    }
  }, []);

  if (loading) {
    return (
      <main className="ms-boot-backdrop" role="status" aria-live="polite">
        <div className="ms-boot-card">
          <div className="ms-boot-stage" aria-hidden="true">
            <span className="ms-boot-ring ms-boot-ring-1" />
            <span className="ms-boot-ring ms-boot-ring-2" />
            <span className="ms-boot-ring ms-boot-ring-3" />
            <span className="ms-boot-shadow" />
            <span className="ms-boot-pill" />
          </div>
          <p className="ms-boot-label">{t.common.loading}</p>
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <div className="relative flex min-h-screen items-center justify-center bg-[#F4F7F5] dark:bg-[#0B1210] p-6">
        <AmbientBotanicalBackground />
        <div className="relative z-10 w-full max-w-lg">
          <ErrorBanner
            message={error || "Unable to connect to MediSync AI backend."}
            onRetry={retrySession}
          />
        </div>
      </div>
    );
  }

  const bumpRefresh = () => {
    invalidateApiCache();
    setRefreshKey((k) => k + 1);
  };

  const markVisited = (sec: NavSection) => {
    setVisitedSections((prev) => {
      if (prev.has(sec)) return prev;
      const next = new Set(prev);
      next.add(sec);
      return next;
    });
  };

  const handleSelectSection = (sec: NavSection) => {
    if (sec === "more") {
      setMoreSub(null);
    }
    markVisited(sec);
    setSection(sec);
  };

  const openMoreSub = (sub: MoreSubSection) => {
    setMoreSub(sub);
    markVisited("more");
    setSection("more");
  };

  const routeForDemoStep = (step: number) => {
    if (step === 1) {
      markVisited("overview");
      setSection("overview");
    } else if (step === 2) {
      setInventorySubTab("stock");
      markVisited("inventory");
      setSection("inventory");
    } else if (step === 3) {
      setShortageSubTab("predictions");
      markVisited("shortages");
      setSection("shortages");
    } else if (step === 4 || step === 5) {
      setTransfersSubTab("queue");
      markVisited("transfers");
      setSection("transfers");
    } else if (step >= 6) {
      openMoreSub("reports");
    }
  };

  const scheduleDemoStepSync = () => {
    if (demoStepSyncTimerRef.current !== null) {
      window.clearTimeout(demoStepSyncTimerRef.current);
    }
    demoStepSyncTimerRef.current = window.setTimeout(() => {
      demoStepSyncTimerRef.current = null;
      void syncPendingDemoStep();
    }, 140);
  };

  const syncPendingDemoStep = async () => {
    if (demoStepSyncInFlightRef.current || pendingDemoStepRef.current === null) return;
    const targetStep = pendingDemoStepRef.current;
    pendingDemoStepRef.current = null;
    demoStepSyncInFlightRef.current = true;
    try {
      const res = await apiPost<DemoStatus>(`/api/demo/step?target_step=${targetStep}`);
      if (demoStepRef.current === targetStep && pendingDemoStepRef.current === null) {
        setDemoStatus({ ...res, current_step: targetStep });
        bumpRefresh();
      }
    } catch {
      if (demoStepRef.current === targetStep && pendingDemoStepRef.current === null) {
        void apiGet<DemoStatus>("/api/demo/status")
          .then((res) => {
            if (pendingDemoStepRef.current !== null || demoStepRef.current !== targetStep) return;
            demoStepRef.current = res.data.current_step;
            setDemoStatus(res.data);
            routeForDemoStep(res.data.current_step);
          })
          .catch(() => undefined);
      }
    } finally {
      demoStepSyncInFlightRef.current = false;
      if (pendingDemoStepRef.current !== null) {
        scheduleDemoStepSync();
      } else {
        setDemoBusy(false);
      }
    }
  };

  const launchDemo = async () => {
    setDemoBusy(true);
    setDemoStarting(true);
    setDemoPanelOpen(true);
    try {
      const res = await apiPost<DemoStatus>("/api/demo/start?fast=true");
      setDemoStatus(res);
      routeForDemoStep(res.current_step);
      bumpRefresh();
    } catch {
      const st = await apiGet<DemoStatus>("/api/demo/status").catch(() => null);
      if (st) {
        setDemoStatus(st.data);
        routeForDemoStep(st.data.current_step);
      }
    } finally {
      setDemoBusy(false);
      setDemoStarting(false);
    }
  };

  const stepDemo = (targetStep?: number) => {
    const nextStep = Math.max(1, Math.min(6, targetStep ?? demoStepRef.current + 1));
    if (nextStep === demoStepRef.current) return;
    demoStepRef.current = nextStep;
    pendingDemoStepRef.current = nextStep;
    setDemoStatus((current) => current ? { ...current, current_step: nextStep } : current);
    routeForDemoStep(nextStep);
    setDemoBusy(true);
    scheduleDemoStepSync();
  };

  const resetDemo = async () => {
    setDemoBusy(true);
    try {
      await apiPost<DemoStatus>("/api/demo/reset");
      const res = await apiPost<DemoStatus>("/api/demo/start");
      setDemoStatus(res);
      routeForDemoStep(res.current_step);
      bumpRefresh();
    } finally {
      setDemoBusy(false);
    }
  };

  const navigateWithSubTab = (sec: NavSection, subTab?: "stock" | "expiry" | "quality") => {
    if (sec === "inventory" && subTab) {
      setInventorySubTab(subTab);
    }
    handleSelectSection(sec);
  };

  return (
    <AppShell
      activeSection={section}
      onSelectSection={handleSelectSection}
      onNavigateTarget={navigateWithSubTab}
      onLaunchDemo={launchDemo}
      onRoleChanged={bumpRefresh}
      demoDockOpen={Boolean(demoPanelOpen && (demoStatus || demoStarting))}
    >
      {demoPanelOpen && demoStarting && !demoStatus && (
        <DemoStartingBanner onClose={() => {
          setDemoPanelOpen(false);
          setDemoStarting(false);
        }} />
      )}
      {demoPanelOpen && demoStatus && (
        <DemoBanner
          demo={demoStatus}
          busy={demoBusy}
          onStep={stepDemo}
          onReset={resetDemo}
          onClose={() => setDemoPanelOpen(false)}
        />
      )}

      <div key={user.id}>
        <div className={section === "overview" ? "block" : "hidden"} aria-hidden={section !== "overview"}>
          <OverviewPage
            horizonDays={horizonDays}
            onChangeHorizon={setHorizonDays}
            onNavigate={handleSelectSection}
            onArrangeTransfers={(medicineId, facilityId) => {
              setShortageTarget({ medicineId, facilityId });
              setShortageSubTab("predictions");
              markVisited("shortages");
              setSection("shortages");
            }}
            onOpenMore={openMoreSub}
            onLaunchDemo={launchDemo}
            onMutated={bumpRefresh}
            refreshKey={refreshKey}
            demoFocus={demoTourFocus}
          />
        </div>
        {(visitedSections.has("inventory") || section === "inventory") && (
          <div className={section === "inventory" ? "block" : "hidden"} aria-hidden={section !== "inventory"}>
            <Suspense fallback={<div className="min-h-40" aria-busy="true" />}>
              <InventoryPage
                refreshKey={refreshKey}
                onNavigate={handleSelectSection}
                requestedTab={inventorySubTab}
                onTabChange={setInventorySubTab}
                demoFocus={demoTourFocus}
                requestedMedicineFilter={inventoryTarget}
                onMedicineFilterHandled={() => setInventoryTarget(null)}
              />
            </Suspense>
          </div>
        )}
        {(visitedSections.has("shortages") || section === "shortages") && (
          <div className={section === "shortages" ? "block" : "hidden"} aria-hidden={section !== "shortages"}>
            <Suspense fallback={<div className="min-h-40" aria-busy="true" />}>
              <ShortagesPage
                horizonDays={horizonDays}
                onChangeHorizon={setHorizonDays}
                refreshKey={refreshKey}
                onNavigate={handleSelectSection}
                requestedTab={shortageSubTab}
                onTabChange={setShortageSubTab}
                demoFocus={demoTourFocus}
                requestedMedicine={shortageTarget}
                onMedicineTargetHandled={() => setShortageTarget(null)}
              />
            </Suspense>
          </div>
        )}
        {(visitedSections.has("transfers") || section === "transfers") && (
          <div className={section === "transfers" ? "block" : "hidden"} aria-hidden={section !== "transfers"}>
            <TransfersPage
              horizonDays={horizonDays}
              refreshKey={refreshKey}
              onMutated={bumpRefresh}
              onOpenMore={openMoreSub}
              requestedTab={transfersSubTab}
              onTabChange={setTransfersSubTab}
              demoFocus={demoTourFocus}
            />
          </div>
        )}
        {(visitedSections.has("more") || section === "more") && (
          <div className={section === "more" ? "block" : "hidden"} aria-hidden={section !== "more"}>
            <Suspense fallback={<div className="min-h-40" aria-busy="true" />}>
              <MorePage
                activeSub={moreSub}
                onSelectSub={setMoreSub}
                horizonDays={horizonDays}
                onChangeHorizon={setHorizonDays}
                refreshKey={refreshKey}
                onMutated={bumpRefresh}
                isSectionActive={section === "more"}
                onViewInInventory={(medicineName, facilityName) => {
                  setInventoryTarget({ medicineName, facilityName });
                  setInventorySubTab("stock");
                  markVisited("inventory");
                  setSection("inventory");
                }}
                onNavigateTarget={navigateWithSubTab}
              />
            </Suspense>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <ThemeProvider>
        <I18nProvider>
          <AuthProvider>
            <WorkspaceShell />
          </AuthProvider>
        </I18nProvider>
      </ThemeProvider>
    </MotionConfig>
  );
}

