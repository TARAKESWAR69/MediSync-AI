import { useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  LoaderCircle,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { cleanFacilityName, cn, formatINR, formatQty } from "../../lib/utils";
import type { DemoStatus } from "../../types/api";
import { Button } from "../ui/Primitives";

export function DemoStartingBanner({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div
      role="status"
      data-testid="guided-demo-starting"
      className="fixed bottom-16 md:bottom-4 left-1/2 -translate-x-1/2 z-50 flex w-[min(94vw,460px)] items-center justify-between gap-3 rounded-2xl border border-[var(--accent-primary)]/45 bg-white/95 px-4 py-3 shadow-[0_18px_42px_-12px_rgba(16,52,42,0.3)] backdrop-blur-md dark:bg-zinc-900/95"
    >
      <div className="flex items-center gap-2.5 text-sm font-medium text-[var(--text-primary)]">
        <LoaderCircle className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
        {t.demo.starting}
      </div>
      <button type="button" aria-label={t.demo.exitDemo} onClick={onClose} className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
        {t.demo.exitDemo}
      </button>
    </div>
  );
}

interface DemoBannerProps {
  demo: DemoStatus;
  busy: boolean;
  onStep: (targetStep?: number) => void;
  onReset: () => void;
  onClose: () => void;
}

export function DemoBanner({ demo, busy, onStep, onReset, onClose }: DemoBannerProps) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState(false);

  const activeStep = Math.max(1, Math.min(6, demo.current_step || 1));
  const stepMeta = demo.steps.find((s) => s.step === activeStep) || demo.steps[activeStep] || demo.steps[0];
  const target = demo.target_status;
  const savingsInr = demo.impact?.completed_impact?.net_simulated_savings_inr ||
    demo.impact?.completed_impact?.emergency_procurement_premium_avoided_inr || 0;

  if (collapsed) {
    return (
      <div
        role="region"
        aria-label={t.demo.title}
        data-testid="guided-demo-dock"
        className="fixed bottom-16 md:bottom-4 left-1/2 -translate-x-1/2 z-50 w-[min(94vw,640px)] rounded-full border border-[var(--accent-primary)]/50 bg-white/95 backdrop-blur-md shadow-[0_14px_32px_-8px_rgba(16,52,42,0.28)] dark:bg-zinc-900/95 px-3.5 py-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[11px] font-bold text-white">
              {activeStep}
            </span>
            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
              {t.demo.step} {activeStep}/6 · {stepMeta.title}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {activeStep < 6 && (
              <Button size="sm" variant="primary" className="h-7 px-2.5 text-xs" onClick={() => onStep()}>
                {t.demo.nextStage} <ArrowRight className="h-3 w-3" />
              </Button>
            )}
            <button
              type="button"
              aria-label={t.demo.expand}
              title={t.demo.expand}
              onClick={() => setCollapsed(false)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-page)] cursor-pointer"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              aria-label={t.demo.exitDemo}
              title={t.demo.exitDemo}
              onClick={onClose}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-page)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label={t.demo.title}
      data-testid="guided-demo-dock"
      className="fixed bottom-16 md:bottom-4 left-1/2 -translate-x-1/2 z-50 w-[min(95vw,780px)] max-h-[140px] overflow-hidden rounded-2xl border border-[var(--accent-primary)]/45 bg-white/95 backdrop-blur-md shadow-[0_18px_42px_-12px_rgba(16,52,42,0.3)] dark:bg-zinc-900/95 px-4 py-2.5"
    >
      {/* Top Row: Compact Header + Horizontal Numbered Stepper (1..6) + Reset / Minimize / Exit */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <span className="hidden sm:inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-bold text-[var(--accent-text)]">
            <Sparkles className="h-3 w-3" /> {t.demo.title}
          </span>

          <div className="flex items-center flex-1 max-w-[280px]" role="progressbar" aria-valuemin={1} aria-valuemax={6} aria-valuenow={activeStep}>
            {[1, 2, 3, 4, 5, 6].map((stepNum, idx) => {
              const isDone = activeStep > stepNum;
              const isCurrent = activeStep === stepNum;
              return (
                <div key={stepNum} className="flex items-center flex-1 last:flex-none">
                  <button
                    type="button"
                    title={`${t.demo.step} ${stepNum}`}
                    aria-label={`${t.demo.step} ${stepNum}`}
                    onClick={() => onStep(stepNum)}
                    className={cn(
                      "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold transition-all cursor-pointer disabled:opacity-60",
                      isCurrent
                        ? "bg-[var(--accent-primary)] text-white ring-2 ring-emerald-500/35 shadow-sm"
                        : isDone
                          ? "bg-[#16845B]/15 text-[#16845B] border border-[#16845B]/40 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : "bg-[var(--bg-page)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:border-[var(--accent-primary)]/50"
                    )}
                  >
                    {isDone ? <Check className="h-3 w-3" /> : stepNum}
                  </button>
                  {idx < 5 && (
                    <div
                      className={cn(
                        "mx-1 h-0.5 flex-1 rounded-full transition-colors",
                        activeStep > stepNum ? "bg-[#16845B]/60" : "bg-[var(--border-subtle)]"
                      )}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={onReset}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" /> {t.common.reset}
          </button>
          <button
            type="button"
            aria-label={t.demo.minimize}
            title={t.demo.minimize}
            onClick={() => setCollapsed(true)}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-page)] cursor-pointer"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label={t.demo.exitDemo}
            title={t.demo.exitDemo}
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-page)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t.demo.exitDemo}</span>
          </button>
        </div>
      </div>

      {/* Bottom Row: Active Step Title + 1-Sentence Plain-English Copy + Back / Next Controls */}
      <div className="mt-2 flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-[var(--text-primary)] truncate">
              {activeStep}. {stepMeta.title}
            </span>
            {target && (
              <span className="hidden md:inline-flex items-center rounded-full bg-[var(--bg-page)] border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] tabular-nums">
                {cleanFacilityName(target.facility_name).split(" - ")[0]} · {formatQty(target.current_stock, target.unit)}
                {target.safety_stock > 0 ? ` (Min ${formatQty(target.safety_stock, target.unit)})` : ""}
              </span>
            )}
            {activeStep >= 6 && savingsInr > 0 && (
              <span className="inline-flex items-center rounded-full bg-[#E9F5EF] px-2 py-0.5 text-[10px] font-bold text-[#16845B] dark:bg-emerald-950/60 dark:text-emerald-300 tabular-nums">
                {t.demo.estSavings}: {formatINR(savingsInr)}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)] truncate" title={stepMeta.description}>
            {stepMeta.description}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2.5 text-xs"
            disabled={activeStep <= 1}
            onClick={() => onStep(activeStep - 1)}
          >
            <ArrowLeft className="h-3.5 w-3.5" /> {t.demo.back}
          </Button>
          {activeStep < 6 ? (
            <Button
              size="sm"
              variant="primary"
              className="h-8 px-3 text-xs font-semibold"
              onClick={() => onStep()}
            >
              {t.demo.nextStage} <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          ) : (
            <Button
              size="sm"
              variant="success"
              className="h-8 px-3 text-xs font-semibold"
              disabled={busy}
              onClick={onReset}
            >
              <RotateCcw className="h-3.5 w-3.5" /> {t.demo.replayDemo}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

