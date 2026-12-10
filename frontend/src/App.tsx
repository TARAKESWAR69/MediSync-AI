import { lazy, Suspense, useEffect, useState } from "react";
import { MotionConfig } from "framer-motion";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import { I18nProvider, useI18n } from "./i18n";
import { apiGet, apiPost, invalidateApiCache } from "./lib/api";
import type { DemoStatus, DemoTourFocus, MoreSubSection, NavSection } from "./types/api";
import { AppShell } from "./components/layout/AppShell";
import { AmbientBotanicalBackground } from "./components/layout/AmbientBotanicalBackground";
import { DemoBanner } from "./components/layout/DemoBanner";
import { ErrorBanner, LoadingState } from "./components/ui/Primitives";
import { OverviewPage } from "./pages/OverviewPage";

const InventoryPage = lazy(() => import("./pages/InventoryPage").then((m) => ({ default: m.InventoryPage })));
const ShortagesPage = lazy(() => import("./pages/ShortagesPage").then((m) => ({ default: m.ShortagesPage })));
const TransfersPage = lazy(() => import("./pages/TransfersPage").then((m) => ({ default: m.TransfersPage })));
const MorePage = lazy(() => import("./pages/MorePage").then((m) => ({ default: m.MorePage })));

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
  const [demoStatus, setDemoStatus] = useState<DemoStatus | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [shortageTarget, setShortageTarget] = useState<{ medicineId: string; facilityId?: string } | null>(null);
  const [inventoryTarget, setInventoryTarget] = useState<{ medicineName: string; facilityName?: string } | null>(null);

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
    const timer = window.setTimeout(() => {
      const targetEl = document.querySelector("[data-tour-target]");
      if (targetEl && typeof targetEl.scrollIntoView === "function") {
        targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [demoTourFocus?.step, section, inventorySubTab, shortageSubTab, transfersSubTab, refreshKey]);

  useEffect(() => {
    if (!user) return;
    const preloadPages = () => {
      void Promise.allSettled([
        import("./pages/InventoryPage"),
        import("./pages/ShortagesPage"),
        import("./pages/TransfersPage"),
        import("./pages/MorePage"),
      ]);
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (idleWindow.requestIdleCallback) {
      const idleId = idleWindow.requestIdleCallback(preloadPages, { timeout: 1800 });
      return () => idleWindow.cancelIdleCallback?.(idleId);
    }
    const timeoutId = window.setTimeout(preloadPages, 1200);
    return () => window.clearTimeout(timeoutId);
  }, [user?.id]);

  if (loading) {
    return (
      <div className="relative flex min-h-screen items-center justify-center bg-[#F4F7F5] dark:bg-[#0B1210]">
        <AmbientBotanicalBackground />
        <div className="relative z-10">
          <LoadingState label={t.common.loading} />
        </div>
      </div>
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

  const launchDemo = async () => {
    setDemoBusy(true);
    setDemoPanelOpen(true);
    try {
      const res = await apiPost<DemoStatus>("/api/demo/start");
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
    }
  };

  const stepDemo = async (targetStep?: number) => {
    setDemoBusy(true);
    try {
      const qs = targetStep ? `?target_step=${targetStep}` : "";
      const res = await apiPost<DemoStatus>(`/api/demo/step${qs}`);
      setDemoStatus(res);
      routeForDemoStep(res.current_step);
      bumpRefresh();
    } finally {
      setDemoBusy(false);
    }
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
      demoDockOpen={Boolean(demoPanelOpen && demoStatus)}
    >
      {demoPanelOpen && demoStatus && (
        <DemoBanner
          demo={demoStatus}
          busy={demoBusy}
          onStep={stepDemo}
          onReset={resetDemo}
          onClose={() => setDemoPanelOpen(false)}
        />
      )}

      <Suspense fallback={
        <div role="status" aria-busy="true" aria-label={t.common.loading} className="min-h-[60vh] space-y-5 py-2">
          <div className="h-8 w-56 animate-pulse rounded-lg bg-[var(--border-subtle)]/60" />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="h-24 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
            ))}
          </div>
          <div className="h-64 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
        </div>
      }>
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
            <InventoryPage
              refreshKey={refreshKey}
              onNavigate={handleSelectSection}
              requestedTab={inventorySubTab}
              onTabChange={setInventorySubTab}
              demoFocus={demoTourFocus}
              requestedMedicineFilter={inventoryTarget}
              onMedicineFilterHandled={() => setInventoryTarget(null)}
            />
          </div>
        )}
        {(visitedSections.has("shortages") || section === "shortages") && (
          <div className={section === "shortages" ? "block" : "hidden"} aria-hidden={section !== "shortages"}>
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
          </div>
        )}
      </div>
      </Suspense>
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
