import React, { useEffect, useMemo, useState } from "react";
import { Activity, BellRing, Clock, TrendingDown } from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { apiGet } from "../../lib/api";
import { formatFacilityLabel, formatIndianDate, formatQty } from "../../lib/utils";
import type { RiskItem } from "../../types/api";
import { Button, Drawer, SeverityBadge } from "../ui/Primitives";

interface ConsumptionPoint {
  record_date: string;
  quantity_consumed: number;
  is_missing_imputed?: number;
}

export interface WatchAlertSetting {
  enabled: boolean;
  threshold: number;
}

export function MonitorAnalyticsDrawer({
  item,
  watchAlert,
  onClose,
  onWatchAlertChange,
  onOpenFullForecast,
}: {
  item: RiskItem | null;
  watchAlert?: WatchAlertSetting;
  onClose: () => void;
  onWatchAlertChange: (item: RiskItem, enabled: boolean, threshold: number) => void;
  onOpenFullForecast?: (item: RiskItem) => void;
}) {
  const [rangeDays, setRangeDays] = useState<7 | 14 | 30>(14);
  const [consumption, setConsumption] = useState<ConsumptionPoint[]>([]);
  const [loadingSeries, setLoadingSeries] = useState(false);

  const [alertEnabled, setAlertEnabled] = useState(false);
  const [alertThreshold, setAlertThreshold] = useState<string>("");

  useEffect(() => {
    if (!item) return;
    setAlertEnabled(Boolean(watchAlert?.enabled));
    const defaultThresh = watchAlert?.threshold ?? Math.max(item.safety_stock, Math.ceil(item.safety_stock * 1.25));
    setAlertThreshold(String(defaultThresh));
    setConsumption([]);
    setLoadingSeries(true);

    let cancelled = false;
    apiGet<ConsumptionPoint[]>(
      `/api/inventory/consumption?facility_id=${encodeURIComponent(item.facility_id)}&medicine_id=${encodeURIComponent(item.medicine_id)}&days=30`
    )
      .then((res) => {
        if (!cancelled && Array.isArray(res.data)) {
          setConsumption(res.data);
        }
      })
      .catch(() => {
        if (!cancelled) setConsumption([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingSeries(false);
      });

    return () => {
      cancelled = true;
    };
  }, [item]);

  const trendData = useMemo(() => {
    if (!item) return [];

    if (consumption.length > 0) {
      const slice = consumption.slice(-rangeDays);
      // Reconstruct stock balance backwards from current_stock
      let runningStock = item.current_stock;
      const reversedPoints = [...slice].reverse().map((pt) => {
        const point = {
          date: formatIndianDate(pt.record_date).slice(0, 6),
          stock: Math.max(0, Math.round(runningStock)),
          consumed: Math.round(pt.quantity_consumed),
        };
        runningStock += pt.quantity_consumed;
        return point;
      });
      return reversedPoints.reverse();
    }

    // Fallback when consumption history isn't available (e.g. unit test mocks)
    const count = Math.min(rangeDays, Math.max(7, item.forecast_dates?.length || 7));
    const points: { date: string; stock: number; consumed: number }[] = [];
    let projectedStock = item.current_stock;
    for (let i = 0; i < count; i++) {
      const rawDate = item.forecast_dates?.[i];
      const dateLabel = rawDate
        ? formatIndianDate(rawDate).slice(0, 6)
        : `Day ${i + 1}`;
      const dailyUse = item.daily_forecast?.[i] ?? item.avg_daily_demand ?? 0;
      points.push({
        date: dateLabel,
        stock: Math.max(0, Math.round(projectedStock)),
        consumed: Math.round(dailyUse),
      });
      projectedStock = Math.max(0, projectedStock - dailyUse);
    }
    return points;
  }, [item, consumption, rangeDays]);

  const handleToggleAlert = () => {
    if (!item) return;
    const nextEnabled = !alertEnabled;
    const parsedThreshold = Math.max(1, Number(alertThreshold) || item.safety_stock);
    setAlertEnabled(nextEnabled);
    onWatchAlertChange(item, nextEnabled, parsedThreshold);
  };

  const handleThresholdBlur = () => {
    if (!item || !alertEnabled) return;
    const parsedThreshold = Math.max(1, Number(alertThreshold) || item.safety_stock);
    onWatchAlertChange(item, true, parsedThreshold);
  };

  const projectedDaysLabel =
    !item || item.avg_daily_demand <= 0 || item.days_remaining >= 999
      ? "90+ days"
      : `${Math.round(item.days_remaining)} days`;

  return (
    <Drawer
      open={Boolean(item)}
      onClose={onClose}
      maxWidthClass="max-w-xl"
      title={item ? `${item.medicine_name}` : "Monitor Analytics"}
      subtitle={
        item ? (
          <span className="flex flex-wrap items-center gap-2">
            <span>{formatFacilityLabel(item.facility_name, item.city)}</span>
            <span>·</span>
            <span>Select any row to read why</span>
            <SeverityBadge severity={item.severity} />
          </span>
        ) : undefined
      }
    >
      {item && (
        <div className="space-y-5">
          {/* Key Consumption Analytics */}
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]/70 p-3.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                <Activity className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                Daily Burn Rate
              </div>
              <p className="mt-1.5 text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                ~{item.avg_daily_demand.toFixed(1)} {item.unit}/day
              </p>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]/70 p-3.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                <Clock className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                Projected Stockout
              </div>
              <p className="mt-1.5 text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                {projectedDaysLabel}
              </p>
              {item.predicted_shortage_date && (
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Est. {formatIndianDate(item.predicted_shortage_date)}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]/70 p-3.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                <TrendingDown className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                In Stock vs Min Safe
              </div>
              <p className="mt-1.5 text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                {formatQty(item.current_stock, item.unit)}
              </p>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Min safe: {formatQty(item.safety_stock, item.unit)}
              </p>
            </div>
          </div>

          {/* 7-to-30-Day Stock Trend Chart */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]/40 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  Stock Trend ({rangeDays}-Day Window)
                </h4>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  {consumption.length > 0
                    ? "Historical stock level against minimum safe threshold"
                    : "Projected stock trajectory against minimum safe threshold"}
                </p>
              </div>
              <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
                {([7, 14, 30] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setRangeDays(d)}
                    className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                      rangeDays === d
                        ? "bg-[var(--accent-primary)] text-white"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {d}d
                  </button>
                ))}
              </div>
            </div>

            {loadingSeries && consumption.length === 0 ? (
              <div className="flex h-48 items-center justify-center text-xs text-[var(--text-secondary)]">
                Loading {rangeDays}-day consumption trend...
              </div>
            ) : (
              <div className="h-48 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={trendData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#DFE6DF" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <ReferenceLine
                      y={item.safety_stock}
                      stroke="#D98B2B"
                      strokeDasharray="4 4"
                      label={{ value: "Min Safe", position: "insideTopRight", fontSize: 10, fill: "#9A6012" }}
                    />
                    <Area
                      type="monotone"
                      dataKey="stock"
                      name={`Stock (${item.unit})`}
                      stroke="#4A786F"
                      fill="#689B90"
                      fillOpacity={0.22}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Custom Low-Stock Watch Alert Toggle */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]/60 p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                <div>
                  <p className="text-sm font-semibold text-[var(--text-primary)]">
                    Custom Low-Stock Watch Alert
                  </p>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Get notified when stock at {formatFacilityLabel(item.facility_name)} drops below your custom threshold.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={alertEnabled}
                aria-label="Toggle custom low-stock watch alert"
                onClick={handleToggleAlert}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  alertEnabled ? "bg-[var(--accent-primary)]" : "bg-zinc-300 dark:bg-zinc-700"
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    alertEnabled ? "translate-x-6" : "translate-x-1"
                  }`}
                />
              </button>
            </div>

            {alertEnabled && (
              <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border-subtle)] pt-3">
                <label
                  htmlFor="watch-alert-threshold"
                  className="text-xs font-medium text-[var(--text-secondary)]"
                >
                  Alert threshold ({item.unit}):
                </label>
                <input
                  id="watch-alert-threshold"
                  type="number"
                  min={1}
                  value={alertThreshold}
                  onChange={(e) => setAlertThreshold(e.target.value)}
                  onBlur={handleThresholdBlur}
                  className="w-28 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-semibold tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
                />
                <span className="text-xs font-medium text-[#16845B]">
                  Watch alert active
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
            {onOpenFullForecast ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const target = item;
                  onClose();
                  onOpenFullForecast(target);
                }}
              >
                View Full Forecast & Actions
              </Button>
            ) : (
              <span />
            )}
            <Button type="button" variant="primary" size="sm" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      )}
    </Drawer>
  );
}
