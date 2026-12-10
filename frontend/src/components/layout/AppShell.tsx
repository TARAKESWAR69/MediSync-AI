import React, { useEffect, useState } from "react";
import {
  Bell,
  LoaderCircle,
  PlayCircle,
  User,
  WifiOff,
} from "lucide-react";
import { DEMO_ROLE_ACCOUNTS, useAuth } from "../../context/AuthContext";
import { useI18n } from "../../i18n";
import { apiGet, apiPost, getCachedApiData, invalidateApiCache, isApiCacheFresh } from "../../lib/api";
import { cn, formatIndianDateTime, formatUserFirstName } from "../../lib/utils";
import type { AlertItem, NavSection } from "../../types/api";
import { AlertCard } from "../ui/AlertCard";
import {
  AlertActionToast,
  buildAlertResolutionToast,
  type AlertResolutionToastData,
} from "../ui/AlertActionToast";
import { Button, Drawer } from "../ui/Primitives";
import { AmbientBotanicalBackground } from "./AmbientBotanicalBackground";

interface AppShellProps {
  activeSection: NavSection;
  onSelectSection: (sec: NavSection) => void;
  onNavigateTarget?: (sec: NavSection, subTab?: "stock" | "expiry" | "quality") => void;
  onLaunchDemo: () => void;
  onRoleChanged?: () => void;
  demoDockOpen?: boolean;
  children: React.ReactNode;
}

export function AppShell({
  activeSection,
  onSelectSection,
  onNavigateTarget,
  onLaunchDemo,
  onRoleChanged,
  demoDockOpen = false,
  children,
}: AppShellProps) {
  const { user, switchRole, hasPermission } = useAuth();
  const { t } = useI18n();
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [roleMenuOpen, setRoleMenuOpen] = useState(false);
  const cachedAlerts = getCachedApiData<AlertItem[]>("/api/alerts");
  const cachedAlertsAreFresh = Array.isArray(cachedAlerts) && isApiCacheFresh("/api/alerts");
  const [alerts, setAlerts] = useState<AlertItem[]>(() => Array.isArray(cachedAlerts) ? cachedAlerts : []);
  const [alertsLoading, setAlertsLoading] = useState(!cachedAlertsAreFresh);
  const [alertsLoaded, setAlertsLoaded] = useState(cachedAlertsAreFresh);
  const [alertsError, setAlertsError] = useState(false);
  const [alertToast, setAlertToast] = useState<AlertResolutionToastData | null>(null);
  const [staleInfo, setStaleInfo] = useState<{ stale: boolean; cachedAt?: string }>({ stale: false });

  useEffect(() => {
    if (!alertToast) return;
    const timer = window.setTimeout(() => setAlertToast(null), 8000);
    return () => window.clearTimeout(timer);
  }, [alertToast]);

  const loadAlerts = () => {
    setAlertsLoading(true);
    setAlertsError(false);
    apiGet<AlertItem[]>("/api/alerts")
      .then((res) => {
        setAlerts(Array.isArray(res.data) ? res.data : []);
        setAlertsLoaded(true);
      })
      .catch(() => setAlertsError(true))
      .finally(() => setAlertsLoading(false));
  };

  useEffect(() => {
    loadAlerts();
  }, [user?.id, user?.role]);

  useEffect(() => {
    const handleOverviewUpdated = () => {
      invalidateApiCache("/api/alerts");
      loadAlerts();
    };
    window.addEventListener("medisync-overview-updated", handleOverviewUpdated);
    return () => window.removeEventListener("medisync-overview-updated", handleOverviewUpdated);
  }, [user?.id, user?.role]);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as { stale: boolean; cachedAt?: string };
      setStaleInfo(detail);
    };
    window.addEventListener("medisync-connectivity", handler);
    const onOffline = () => setStaleInfo({ stale: true });
    const onOnline = () => setStaleInfo({ stale: false });
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("medisync-connectivity", handler);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  const handleAlertAction = async (id: string, status: "acknowledged" | "resolved") => {
    const targetAlert = alerts.find((a) => a.id === id);
    try {
      if (status === "resolved") {
        await Promise.all([
          apiPost(`/api/alerts/${id}/status`, { status }),
          new Promise((resolve) => window.setTimeout(resolve, 300)),
        ]);
        setAlerts((prev) =>
          prev.map((a) => (a.id === id ? { ...a, status: "resolved" } : a))
        );
        if (targetAlert) {
          setAlertToast(buildAlertResolutionToast(targetAlert));
        }
        window.setTimeout(() => {
          setAlerts((prev) => prev.filter((a) => a.id !== id));
        }, 1500);
      } else {
        await apiPost(`/api/alerts/${id}/status`, { status });
        setAlerts((prev) =>
          prev.map((a) => (a.id === id ? { ...a, status: "acknowledged" } : a))
        );
      }
    } catch {
      // ignore
    }
  };

  // Strictly 5 primary navigation sections
  const navItems: { id: NavSection; label: string }[] = [
    { id: "overview", label: t.nav.overview },
    { id: "inventory", label: t.nav.inventory },
    { id: "shortages", label: t.nav.shortages },
    { id: "transfers", label: t.nav.transfers },
    { id: "more", label: t.nav.more },
  ];

  const activeAlertCount = alerts.filter((a) => a.status === "active").length;
  const unresolvedAlertCount = alerts.filter((a) => a.status !== "resolved").length;

  return (
    <div
      className={cn(
        "relative min-h-screen bg-[#F4F7F5] dark:bg-[#0B1210] text-[var(--text-primary)]",
        demoDockOpen ? "pb-44 md:pb-36" : "pb-20 md:pb-8"
      )}
    >
      <AmbientBotanicalBackground />
      {staleInfo.stale && (
        <div
          role="status"
          className="relative z-40 flex items-center justify-center gap-2 bg-[#D99A32] px-4 py-1.5 text-xs font-semibold text-[#1C1917]"
        >
          <WifiOff className="h-3.5 w-3.5" />
          <span>
            {t.offlineBanner}
            {staleInfo.cachedAt ? ` (${formatIndianDateTime(staleInfo.cachedAt)})` : ""}
          </span>
        </div>
      )}

      {/* Clean Minimal Horizontal Top Bar */}
      <header className="sticky top-0 z-30 border-b border-black/10 bg-[var(--nav-bg)] dark:border-[var(--border-subtle)]">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 sm:px-6 h-14">
          {/* Brand */}
          <button
            onClick={() => onSelectSection("overview")}
            className="flex items-center gap-2.5 cursor-pointer"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#FAFBF8] text-xs font-bold text-[#3F6A62] shadow-sm dark:bg-[#4A786F] dark:text-white">
              MS
            </div>
            <span className="text-sm font-bold text-white dark:text-[#EEF4F1] tracking-tight">
              {t.appName}
            </span>
          </button>

          {/* 5 Primary Navigation Tabs (Desktop & Tablet) */}
          <nav aria-label="Primary Navigation" className="hidden md:flex items-center gap-1">
            {navItems.map((item) => {
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => onSelectSection(item.id)}
                  className={cn(
                    "rounded-lg px-3.5 py-1.5 text-sm font-medium transition-colors cursor-pointer",
                    active
                      ? "bg-[#FAFBF8] text-[#1E2E2A] font-semibold shadow-sm dark:bg-[#4A786F] dark:text-white"
                      : "text-white/90 hover:bg-white/15 hover:text-white dark:text-[#B4C8C0] dark:hover:bg-[#1E2E2A] dark:hover:text-[#EEF4F1]"
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Right Utilities: Alerts + User Role Popover */}
          <div className="relative flex items-center gap-2">
              <button
                type="button"
                aria-label="Toggle notifications"
                aria-expanded={alertsOpen}
                onClick={() => {
                  const opening = !alertsOpen;
                  setAlertsOpen(opening);
                  setRoleMenuOpen(false);
                  if (opening && !alertsLoading) loadAlerts();
                }}
                className="relative inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#FAFBF8] text-[#1E2E2A] hover:bg-white dark:border dark:border-[#2A3F3A] dark:bg-[#16221F] dark:text-[#EEF4F1] dark:hover:bg-[#1E2E2A] cursor-pointer"
              >
                <Bell className="h-4 w-4 text-[#3F6A62] dark:text-[#7BB8A8]" />
                {activeAlertCount > 0 && (
                  <span className="absolute -right-1 -top-1 rounded-full bg-[#D14343] px-1.5 text-[10px] font-bold text-white">
                    {activeAlertCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                aria-label="Account and demo options"
                aria-expanded={roleMenuOpen}
                aria-haspopup="true"
                onClick={() => setRoleMenuOpen((o) => !o)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#FAFBF8] px-2.5 py-1.5 text-xs font-medium text-[#1E2E2A] hover:bg-white dark:border dark:border-[#2A3F3A] dark:bg-[#16221F] dark:text-[#EEF4F1] dark:hover:bg-[#1E2E2A] cursor-pointer"
              >
                <User className="h-3.5 w-3.5 text-[#3F6A62] dark:text-[#7BB8A8]" />
                <span className="hidden sm:inline">{formatUserFirstName(user?.full_name)}</span>
              </button>

            {roleMenuOpen && (
              <div className="absolute right-0 top-11 z-40 w-64 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 shadow-lg space-y-2.5">
                <div className="text-xs border-b border-[var(--border-subtle)] pb-2">
                  <p className="font-bold text-[var(--text-primary)]">{user?.full_name}</p>
                  <p className="text-[var(--accent-text)]">{user?.role_label}</p>
                </div>
                <div>
                  <label className="block text-[10px] font-semibold uppercase text-[var(--text-secondary)] mb-1">
                    {t.header.switchRole}
                  </label>
                  <select
                    aria-label={t.header.switchRole}
                    value={user?.username || "admin_ananya"}
                    onChange={async (e) => {
                      await switchRole(e.target.value);
                      setRoleMenuOpen(false);
                      onRoleChanged?.();
                    }}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-1.5 text-xs text-[var(--text-primary)]"
                  >
                    {DEMO_ROLE_ACCOUNTS.map((acc) => (
                      <option key={acc.username} value={acc.username}>
                        {acc.label}
                      </option>
                    ))}
                  </select>
                </div>
                {hasPermission("demo:control") && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="w-full"
                    onClick={() => {
                      setRoleMenuOpen(false);
                      onLaunchDemo();
                    }}
                  >
                    <PlayCircle className="h-3.5 w-3.5" /> {t.header.guidedDemo}
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Alerts Slide-Over */}
      <Drawer
        open={alertsOpen}
        onClose={() => setAlertsOpen(false)}
        title={`${t.header.alerts}${alertsLoading ? "" : ` (${unresolvedAlertCount})`}`}
      >
        <div className="space-y-2.5">
          {alertsLoading && (
            <div role="status" className="flex items-center justify-center gap-2 py-4 text-xs text-[var(--text-secondary)]">
              <LoaderCircle className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
              <span>{t.header.loadingAlerts}</span>
            </div>
          )}
          {!alertsLoading && alertsLoaded && alerts.length === 0 && !alertsError && (
            <p className="text-xs text-[var(--text-secondary)] py-6 text-center">{t.header.noActiveAlerts}</p>
          )}
          {!alertsLoading && alertsError && alerts.length === 0 && (
            <p role="alert" className="text-xs text-[var(--text-secondary)] py-6 text-center">{t.header.alertsLoadError}</p>
          )}
          {alerts.map((al) => (
            <AlertCard key={al.id} alert={al} onAction={handleAlertAction} />
          ))}
        </div>
      </Drawer>

      {/* Spacious Centered Canvas */}
      <main className="relative z-10 mx-auto max-w-5xl px-4 sm:px-6 pt-6 space-y-6">
        {children}
        <p className="pt-4 text-center text-[11px] text-[var(--text-secondary)]">
          {t.footerNote}
        </p>
      </main>

      <AlertActionToast
        toast={alertToast}
        onNavigate={(sec, subTab) => {
          setAlertsOpen(false);
          if (onNavigateTarget) {
            onNavigateTarget(sec, subTab);
          } else {
            onSelectSection(sec);
          }
        }}
        onDismiss={() => setAlertToast(null)}
      />

      {/* Compact Mobile Bottom Navigation (5 items) */}
      <nav
        aria-label="Mobile Bottom Navigation"
        className="fixed bottom-0 inset-x-0 z-40 grid grid-cols-5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] md:hidden"
      >
        {navItems.map((item) => {
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelectSection(item.id)}
              className={cn(
                "py-2.5 text-[11px] font-medium cursor-pointer text-center",
                active ? "text-[var(--accent-primary)] font-bold" : "text-[var(--text-secondary)]"
              )}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </div>
  );
}

