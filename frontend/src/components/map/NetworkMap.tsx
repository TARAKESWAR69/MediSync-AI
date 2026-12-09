import { useEffect, useId, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { Layers, MapPin, Minus, Plus, RotateCcw } from "lucide-react";
import { useI18n } from "../../i18n";
import { SeverityBadge } from "../ui/Primitives";
import {
  INDIA_BOUNDS,
  INDIA_ISLAND_POLYGONS,
  INDIA_OUTLINE_COORDS,
  INDIA_STATE_BORDERS,
} from "./indiaMapData";

export interface NetworkNode {
  id: string;
  code: string;
  name: string;
  facility_type: string;
  city: string;
  state: string;
  region: string;
  latitude: number;
  longitude: number;
  bed_capacity: number;
  daily_patient_load: number;
  equity_weight: number;
  has_cold_chain: boolean;
  health_status: "critical" | "high" | "surplus" | "healthy";
  critical: number;
  high: number;
  moderate: number;
  low: number;
  total_usable_stock: number;
  surplus_medicines: number;
  top_risks: {
    medicine_id: string;
    medicine_name: string;
    days_remaining: number;
    severity: string;
    current_stock: number;
    unit: string;
  }[];
}

export interface NetworkLink {
  proposal_id: string;
  medicine_name: string;
  quantity: number;
  unit: string;
  status: string;
  donor_id: string;
  donor_name: string;
  donor_coords: [number, number];
  recipient_id: string;
  recipient_name: string;
  recipient_coords: [number, number];
  distance_km: number;
  estimated_transport_hours: number;
}

const STATUS_COLOR: Record<string, string> = {
  critical: "#D14343",
  high: "#D98B2B",
  surplus: "#4A786F",
  healthy: "#2E7D5B",
};

const SVG_W = 680;
const SVG_H = 560;
const SVG_PAD = 22;

function isValidIndiaCoord(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= 5.0 &&
    lat <= 38.5 &&
    lon >= 66.5 &&
    lon <= 98.5
  );
}

function projectBase(lat: number, lon: number): { x: number; y: number } {
  const geoW = (INDIA_BOUNDS.maxLon - INDIA_BOUNDS.minLon) * INDIA_BOUNDS.cosLat;
  const geoH = INDIA_BOUNDS.maxLat - INDIA_BOUNDS.minLat;
  const innerW = SVG_W - SVG_PAD * 2;
  const innerH = SVG_H - SVG_PAD * 2;
  const scale = Math.min(innerW / geoW, innerH / geoH);
  const offsetX = (SVG_W - geoW * scale) / 2;
  const offsetY = (SVG_H - geoH * scale) / 2;
  return {
    x: offsetX + (lon - INDIA_BOUNDS.minLon) * INDIA_BOUNDS.cosLat * scale,
    y: offsetY + (INDIA_BOUNDS.maxLat - lat) * scale,
  };
}

function toViewport(
  base: { x: number; y: number },
  zoom: number,
  pan: { x: number; y: number }
): { x: number; y: number } {
  return {
    x: (base.x - SVG_W / 2) * zoom + SVG_W / 2 + pan.x,
    y: (base.y - SVG_H / 2) * zoom + SVG_H / 2 + pan.y,
  };
}

function coordsToPath(
  coords: [number, number][],
  zoom: number,
  pan: { x: number; y: number },
  close: boolean
): string {
  if (coords.length === 0) return "";
  const pts = coords.map(([lat, lon]) => toViewport(projectBase(lat, lon), zoom, pan));
  const cmds = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`);
  return close ? `${cmds.join(" ")} Z` : cmds.join(" ");
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function rectOverlapArea(a: Box, b: Box): number {
  const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return ox * oy;
}

interface PositionedNode {
  node: NetworkNode;
  label: string;
  baseX: number;
  baseY: number;
  x: number;
  y: number;
  radius: number;
  labelX: number;
  labelY: number;
  textAnchor: "start" | "middle" | "end";
  needsLeader: boolean;
}

function computeSchematicLayout(
  nodes: NetworkNode[],
  zoom: number,
  pan: { x: number; y: number },
  selectedId: string | null
): PositionedNode[] {
  const validNodes = nodes.filter((n) => isValidIndiaCoord(n.latitude, n.longitude));
  const cityCounts = new Map<string, number>();
  for (const n of validNodes) {
    cityCounts.set(n.city, (cityCounts.get(n.city) || 0) + 1);
  }

  const items = validNodes.map((node) => {
    const base = toViewport(projectBase(node.latitude, node.longitude), zoom, pan);
    const dupCount = cityCounts.get(node.city) || 1;
    let label = node.city;
    if (dupCount > 1) {
      label = node.facility_type === "Regional Depot" ? `${node.city} Depot` : node.city;
    }
    const radius =
      node.id === selectedId
        ? 9
        : node.facility_type === "Tertiary" || node.facility_type === "Regional Depot"
          ? 7.2
          : 5.8;
    return {
      node,
      label,
      baseX: base.x,
      baseY: base.y,
      x: base.x,
      y: base.y,
      radius,
    };
  });

  // Gentle repulsion pass so tightly clustered facilities remain distinct & individually clickable
  const minMarkerSep = 15;
  const maxDrift = 13;
  for (let iter = 0; iter < 10; iter++) {
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const dx = items[j].x - items[i].x;
        const dy = items[j].y - items[i].y;
        const dist = Math.hypot(dx, dy);
        if (dist < minMarkerSep) {
          const angle = dist > 0.01 ? Math.atan2(dy, dx) : (i * 2.1 + j) % (Math.PI * 2);
          const push = (minMarkerSep - dist) * 0.45;
          const px = Math.cos(angle) * push;
          const py = Math.sin(angle) * push;
          items[i].x -= px;
          items[i].y -= py;
          items[j].x += px;
          items[j].y += py;
        }
      }
    }
    for (const it of items) {
      const dx = it.x - it.baseX;
      const dy = it.y - it.baseY;
      const d = Math.hypot(dx, dy);
      if (d > maxDrift) {
        it.x = it.baseX + (dx / d) * maxDrift;
        it.y = it.baseY + (dy / d) * maxDrift;
      }
    }
  }

  const markerBoxes: Box[] = items.map((it) => ({
    left: it.x - (it.radius + 2),
    top: it.y - (it.radius + 2),
    right: it.x + (it.radius + 2),
    bottom: it.y + (it.radius + 2),
  }));

  const sevRank: Record<string, number> = { critical: 0, high: 1, surplus: 2, healthy: 3 };
  const order = items
    .map((_, idx) => idx)
    .sort((a, b) => {
      const na = items[a].node;
      const nb = items[b].node;
      if (na.id === selectedId) return -1;
      if (nb.id === selectedId) return 1;
      const sa = sevRank[na.health_status] ?? 4;
      const sb = sevRank[nb.health_status] ?? 4;
      if (sa !== sb) return sa - sb;
      return nb.daily_patient_load - na.daily_patient_load;
    });

  const placedLabelBoxes: Box[] = [];
  const labelResult = new Map<
    number,
    { labelX: number; labelY: number; textAnchor: "start" | "middle" | "end"; needsLeader: boolean }
  >();

  const dirs: { dx: number; dy: number; anchor: "start" | "middle" | "end" }[] = [
    { dx: 1, dy: 0.25, anchor: "start" },
    { dx: -1, dy: 0.25, anchor: "end" },
    { dx: 0, dy: -1, anchor: "middle" },
    { dx: 0, dy: 1.2, anchor: "middle" },
    { dx: 0.78, dy: -0.78, anchor: "start" },
    { dx: -0.78, dy: -0.78, anchor: "end" },
    { dx: 0.78, dy: 0.95, anchor: "start" },
    { dx: -0.78, dy: 0.95, anchor: "end" },
  ];

  for (const idx of order) {
    const it = items[idx];
    const estWidth = Math.max(24, it.label.length * 5.6 + 6);
    const estHeight = 12;
    const rings = [
      { dist: it.radius + 5, ringPenalty: 0, needsLeader: false },
      { dist: it.radius + 14, ringPenalty: 4, needsLeader: true },
      { dist: it.radius + 24, ringPenalty: 12, needsLeader: true },
    ];

    let bestScore = Infinity;
    let bestBox: Box = {
      left: it.x + it.radius + 4,
      top: it.y - 6,
      right: it.x + it.radius + 4 + estWidth,
      bottom: it.y + 6,
    };
    let bestPlacement = {
      labelX: it.x + it.radius + 5,
      labelY: it.y + 3,
      textAnchor: "start" as "start" | "middle" | "end",
      needsLeader: false,
    };

    for (const ring of rings) {
      for (const dir of dirs) {
        const lx = it.x + dir.dx * ring.dist;
        const ly = it.y + dir.dy * ring.dist + (dir.dy === 0.25 ? 2.5 : dir.dy < 0 ? -1 : 4);
        const left =
          dir.anchor === "start" ? lx : dir.anchor === "end" ? lx - estWidth : lx - estWidth / 2;
        const box: Box = {
          left,
          top: ly - estHeight + 2,
          right: left + estWidth,
          bottom: ly + 2,
        };

        let score = ring.ringPenalty;
        if (box.left < 6) score += (6 - box.left) * 200;
        if (box.right > SVG_W - 6) score += (box.right - (SVG_W - 6)) * 200;
        if (box.top < 6) score += (6 - box.top) * 200;
        if (box.bottom > SVG_H - 6) score += (box.bottom - (SVG_H - 6)) * 200;

        for (const pb of placedLabelBoxes) {
          score += rectOverlapArea(box, pb) * 25;
        }
        for (let mIdx = 0; mIdx < markerBoxes.length; mIdx++) {
          if (mIdx === idx) continue;
          score += rectOverlapArea(box, markerBoxes[mIdx]) * 35;
        }

        if (score < bestScore) {
          bestScore = score;
          bestBox = box;
          bestPlacement = {
            labelX: lx,
            labelY: ly,
            textAnchor: dir.anchor,
            needsLeader: ring.needsLeader,
          };
          if (score === 0) break;
        }
      }
      if (bestScore === 0) break;
    }

    placedLabelBoxes.push(bestBox);
    labelResult.set(idx, bestPlacement);
  }

  return items.map((it, idx) => {
    const lp = labelResult.get(idx)!;
    return {
      ...it,
      ...lp,
    };
  });
}

export function NetworkMap({
  nodes,
  links,
  selectedId,
  onSelectFacility,
  isActive = true,
}: {
  nodes: NetworkNode[];
  links: NetworkLink[];
  selectedId: string | null;
  onSelectFacility: (node: NetworkNode) => void;
  isActive?: boolean;
}) {
  const { t } = useI18n();
  const clipId = useId();
  const mapRef = useRef<HTMLDivElement | null>(null);
  const leafletMap = useRef<L.Map | null>(null);
  const [fallbackMode, setFallbackMode] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origPanX: number; origPanY: number } | null>(null);

  const destroyLeafletMap = () => {
    if (!leafletMap.current) return;
    try {
      leafletMap.current.remove();
    } catch {
      // Ignore partial-renderer cleanup errors in headless DOM environments
    } finally {
      leafletMap.current = null;
    }
  };

  useEffect(() => {
    if (fallbackMode) {
      destroyLeafletMap();
      return;
    }
    if (!mapRef.current) return;

    try {
      if (!leafletMap.current) {
        const map = L.map(mapRef.current, {
          center: [21.5, 79.0],
          zoom: 5,
          zoomControl: true,
        });
        const tileLayer = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
          attribution: "© OpenStreetMap contributors",
          maxZoom: 14,
        });
        let tileErrorCount = 0;
        tileLayer.on("tileerror", () => {
          tileErrorCount += 1;
          if (tileErrorCount >= 4) {
            setFallbackMode(true);
          }
        });
        tileLayer.addTo(map);
        leafletMap.current = map;
      }

      const map = leafletMap.current;
      map.eachLayer((layer) => {
        if (layer instanceof L.CircleMarker || layer instanceof L.Polyline) {
          map.removeLayer(layer);
        }
      });

      links.forEach((link) => {
        if (
          !isValidIndiaCoord(link.donor_coords[0], link.donor_coords[1]) ||
          !isValidIndiaCoord(link.recipient_coords[0], link.recipient_coords[1])
        ) {
          return;
        }
        L.polyline([link.donor_coords, link.recipient_coords], {
          color: link.status === "completed" ? "#2E7D5B" : "#4A786F",
          weight: 2.5,
          dashArray: link.status === "completed" ? undefined : "6, 6",
          opacity: 0.85,
        })
          .bindTooltip(
            `${link.medicine_name}: ${link.quantity} ${link.unit} (${link.donor_name.split(" (")[0]} -> ${link.recipient_name.split(" (")[0]}, ${link.distance_km} km)`
          )
          .addTo(map);
      });

      nodes.forEach((node) => {
        if (!isValidIndiaCoord(node.latitude, node.longitude)) return;
        const color = STATUS_COLOR[node.health_status] || "#16845B";
        const radius =
          node.id === selectedId
            ? 11
            : node.facility_type === "Tertiary" || node.facility_type === "Regional Depot"
              ? 9
              : 7;
        const marker = L.circleMarker([node.latitude, node.longitude], {
          radius,
          fillColor: color,
          color: node.id === selectedId ? "#1E2E2A" : "#FFFFFF",
          weight: node.id === selectedId ? 3 : 2,
          opacity: 1,
          fillOpacity: 0.9,
        });
        marker.bindTooltip(
          `<strong>${node.name}</strong><br/>${node.facility_type} · ${node.city}<br/>Critical: ${node.critical} | High: ${node.high} | Surplus: ${node.surplus_medicines}`
        );
        marker.on("click", () => onSelectFacility(node));
        marker.addTo(map);
      });
    } catch {
      destroyLeafletMap();
      setFallbackMode(true);
    }
  }, [nodes, links, selectedId, fallbackMode, onSelectFacility]);

  useEffect(() => {
    if (isActive && !fallbackMode && leafletMap.current) {
      const raf = window.requestAnimationFrame(() => {
        leafletMap.current?.invalidateSize();
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [isActive, fallbackMode]);

  useEffect(() => {
    return () => {
      destroyLeafletMap();
    };
  }, []);

  const indiaOutlinePath = useMemo(
    () => coordsToPath(INDIA_OUTLINE_COORDS, zoom, pan, true),
    [zoom, pan]
  );

  const islandPaths = useMemo(
    () => INDIA_ISLAND_POLYGONS.map((poly) => coordsToPath(poly, zoom, pan, true)),
    [zoom, pan]
  );

  const stateBorderPaths = useMemo(
    () => INDIA_STATE_BORDERS.map((line) => coordsToPath(line, zoom, pan, false)),
    [zoom, pan]
  );

  const positionedNodes = useMemo(
    () => computeSchematicLayout(nodes, zoom, pan, selectedId),
    [nodes, zoom, pan, selectedId]
  );

  const nodePosById = useMemo(() => {
    const map = new Map<string, PositionedNode>();
    for (const pn of positionedNodes) {
      map.set(pn.node.id, pn);
    }
    return map;
  }, [positionedNodes]);

  const clampPan = (nx: number, ny: number, z: number) => {
    const maxPanX = (SVG_W * (z - 1)) / 2 + 60;
    const maxPanY = (SVG_H * (z - 1)) / 2 + 60;
    return {
      x: Math.max(-maxPanX, Math.min(maxPanX, nx)),
      y: Math.max(-maxPanY, Math.min(maxPanY, ny)),
    };
  };

  const adjustZoom = (delta: number) => {
    setZoom((prev) => {
      const next = Math.max(1, Math.min(4, Number((prev + delta).toFixed(2))));
      setPan((p) => (next === 1 ? { x: 0, y: 0 } : clampPan(p.x, p.y, next)));
      return next;
    });
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {[
            { label: t.map.criticalShortage, color: "#D14343" },
            { label: t.map.highRisk, color: "#D98B2B" },
            { label: t.map.transferableSurplus, color: "#4A786F" },
            { label: t.map.healthy, color: "#2E7D5B" },
          ].map((l) => (
            <span key={l.label} className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-full" style={{ backgroundColor: l.color }} />
              {l.label}
            </span>
          ))}
        </div>
        <button
          onClick={() => setFallbackMode((f) => !f)}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-1 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-page)] cursor-pointer"
        >
          <Layers className="h-3.5 w-3.5" />
          {fallbackMode ? t.map.tryLeaflet : t.map.offlineView}
        </button>
      </div>

      {!fallbackMode ? (
        <div
          key="leaflet-map"
          ref={mapRef}
          className="h-[460px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]"
          aria-label="Synthetic India Healthcare Facility Network Map"
        />
      ) : (
        <div
          key="schematic-map"
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-3 space-y-2.5"
        >
          {/* Dedicated Header Bar separated cleanly from zoom controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
            <p className="text-xs font-medium text-[var(--text-secondary)]">
              {t.map.offlineNotice}
            </p>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => adjustZoom(-0.5)}
                disabled={zoom <= 1}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-page)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] disabled:opacity-40 cursor-pointer"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <span className="min-w-[2.5rem] text-center text-[11px] font-medium text-[var(--text-secondary)] tabular-nums">
                {zoom.toFixed(1)}x
              </span>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => adjustZoom(0.5)}
                disabled={zoom >= 4}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-page)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] disabled:opacity-40 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              {zoom > 1 && (
                <button
                  type="button"
                  aria-label="Reset map view"
                  onClick={resetView}
                  className="ml-1 inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-page)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <svg
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            aria-label="Offline Schematic India Healthcare Facility Network Map"
            onPointerDown={(e) => {
              if ((e.target as Element).closest("g[data-facility-node]")) return;
              dragRef.current = {
                startX: e.clientX,
                startY: e.clientY,
                origPanX: pan.x,
                origPanY: pan.y,
              };
            }}
            onPointerMove={(e) => {
              if (!dragRef.current) return;
              const svgEl = e.currentTarget;
              const rect = svgEl.getBoundingClientRect();
              const scaleX = rect.width > 0 ? SVG_W / rect.width : 1;
              const scaleY = rect.height > 0 ? SVG_H / rect.height : 1;
              const dx = (e.clientX - dragRef.current.startX) * scaleX;
              const dy = (e.clientY - dragRef.current.startY) * scaleY;
              setPan(clampPan(dragRef.current.origPanX + dx, dragRef.current.origPanY + dy, zoom));
            }}
            onPointerUp={() => {
              dragRef.current = null;
            }}
            onPointerLeave={() => {
              dragRef.current = null;
            }}
            className="h-[440px] w-full rounded-lg bg-[var(--bg-surface)] select-none touch-none"
          >
            <defs>
              <clipPath id={clipId}>
                <path d={indiaOutlinePath} />
              </clipPath>
            </defs>

            {/* Offline India National Silhouette */}
            <path
              d={indiaOutlinePath}
              fill="var(--accent-soft)"
              fillOpacity={0.5}
              stroke="var(--accent-primary)"
              strokeOpacity={0.55}
              strokeWidth={1.5}
              strokeLinejoin="round"
            />

            {/* Internal State & Regional Boundaries clipped inside India outline */}
            <g clipPath={`url(#${clipId})`}>
              {stateBorderPaths.map((d, idx) => (
                <path
                  key={`state-border-${idx}`}
                  d={d}
                  fill="none"
                  stroke="var(--text-secondary)"
                  strokeOpacity={0.28}
                  strokeWidth={0.85}
                  strokeDasharray="3 2.5"
                />
              ))}
            </g>

            {/* Andaman & Nicobar Islands */}
            {islandPaths.map((d, idx) => (
              <path
                key={`island-${idx}`}
                d={d}
                fill="var(--accent-soft)"
                fillOpacity={0.5}
                stroke="var(--accent-primary)"
                strokeOpacity={0.45}
                strokeWidth={1}
                strokeLinejoin="round"
              />
            ))}

            {/* Inter-facility Transfer Routes */}
            {links.map((lk) => {
              const donorNode = nodePosById.get(lk.donor_id);
              const recNode = nodePosById.get(lk.recipient_id);
              const p1 = donorNode
                ? { x: donorNode.x, y: donorNode.y }
                : isValidIndiaCoord(lk.donor_coords[0], lk.donor_coords[1])
                  ? toViewport(projectBase(lk.donor_coords[0], lk.donor_coords[1]), zoom, pan)
                  : null;
              const p2 = recNode
                ? { x: recNode.x, y: recNode.y }
                : isValidIndiaCoord(lk.recipient_coords[0], lk.recipient_coords[1])
                  ? toViewport(projectBase(lk.recipient_coords[0], lk.recipient_coords[1]), zoom, pan)
                  : null;
              if (!p1 || !p2) return null;
              return (
                <line
                  key={lk.proposal_id}
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke={lk.status === "completed" ? "#2E7D5B" : "#4A786F"}
                  strokeWidth={2}
                  strokeOpacity={0.85}
                  strokeDasharray={lk.status === "completed" ? undefined : "5 4"}
                >
                  <title>
                    {`${lk.medicine_name}: ${lk.quantity} ${lk.unit} (${lk.donor_name.split(" (")[0]} -> ${lk.recipient_name.split(" (")[0]}, ${lk.distance_km} km)`}
                  </title>
                </line>
              );
            })}

            {/* Marker Tethers & Leader Lines */}
            {positionedNodes.map((pn) => {
              const shifted = Math.hypot(pn.x - pn.baseX, pn.y - pn.baseY) > 2.5;
              return (
                <g key={`guides-${pn.node.id}`} pointerEvents="none">
                  {shifted && (
                    <>
                      <circle
                        cx={pn.baseX}
                        cy={pn.baseY}
                        r={1.6}
                        fill="var(--text-secondary)"
                        fillOpacity={0.45}
                      />
                      <line
                        x1={pn.baseX}
                        y1={pn.baseY}
                        x2={pn.x}
                        y2={pn.y}
                        stroke="var(--text-secondary)"
                        strokeWidth={0.8}
                        strokeOpacity={0.4}
                      />
                    </>
                  )}
                  {pn.needsLeader && (
                    <line
                      x1={pn.x}
                      y1={pn.y}
                      x2={pn.labelX}
                      y2={
                        pn.textAnchor === "middle"
                          ? pn.labelY > pn.y
                            ? pn.labelY - 10
                            : pn.labelY + 2
                          : pn.labelY - 3
                      }
                      stroke="var(--text-secondary)"
                      strokeWidth={0.8}
                      strokeOpacity={0.45}
                    />
                  )}
                </g>
              );
            })}

            {/* Facility Markers */}
            {positionedNodes.map((pn) => {
              const color = STATUS_COLOR[pn.node.health_status] || "#2E7D5B";
              const isSelected = pn.node.id === selectedId;
              return (
                <g
                  key={pn.node.id}
                  data-facility-node={pn.node.id}
                  onClick={() => onSelectFacility(pn.node)}
                  className="cursor-pointer"
                >
                  <title>
                    {`${pn.node.name} (${pn.node.facility_type} · ${pn.node.city}) — Critical: ${pn.node.critical}, High: ${pn.node.high}, Surplus: ${pn.node.surplus_medicines}`}
                  </title>
                  <circle
                    cx={pn.x}
                    cy={pn.y}
                    r={pn.radius}
                    fill={color}
                    stroke={isSelected ? "#1E2E2A" : "#FFFFFF"}
                    strokeWidth={isSelected ? 2.5 : 1.75}
                  />
                </g>
              );
            })}

            {/* Collision-Free Facility Labels rendered above markers */}
            {positionedNodes.map((pn) => {
              const isSelected = pn.node.id === selectedId;
              return (
                <text
                  key={`label-${pn.node.id}`}
                  x={pn.labelX}
                  y={pn.labelY}
                  textAnchor={pn.textAnchor}
                  fontSize="9.5"
                  fontWeight={isSelected ? "700" : "500"}
                  stroke="var(--bg-surface)"
                  strokeWidth={3}
                  paintOrder="stroke"
                  onClick={() => onSelectFacility(pn.node)}
                  className="fill-[var(--text-primary)] cursor-pointer select-none"
                >
                  {pn.label}
                </text>
              );
            })}
          </svg>
        </div>
      )}

      {/* Accessible Facility Chips below map for keyboard navigation */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-6">
        {nodes.slice(0, 12).map((n) => (
          <button
            key={n.id}
            onClick={() => onSelectFacility(n)}
            className="flex items-center justify-between gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-left text-xs hover:border-[var(--accent-primary)] cursor-pointer"
          >
            <span className="truncate font-medium">
              <MapPin className="mr-1 inline h-3 w-3 text-[var(--accent-primary)]" />
              {n.city}
            </span>
            <SeverityBadge
              severity={n.health_status === "surplus" || n.health_status === "healthy" ? "low" : n.health_status}
            />
          </button>
        ))}
      </div>
    </div>
  );
}
