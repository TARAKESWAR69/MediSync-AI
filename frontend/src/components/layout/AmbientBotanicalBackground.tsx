import React from "react";

interface DetailedLeafSpec {
  id: string;
  stemX: number;
  stemY: number;
  x: number;
  y: number;
  petioleCtrlX: number;
  petioleCtrlY: number;
  angle: number;
  length: number;
  width: number;
  bend: number;
  isBud?: boolean;
}

const DETAILED_LEAVES: DetailedLeafSpec[] = [
  // Terminal apical leaf
  {
    id: "leaf-apex",
    stemX: 242,
    stemY: 132,
    x: 242,
    y: 126,
    petioleCtrlX: 242,
    petioleCtrlY: 129,
    angle: -84,
    length: 106,
    width: 17.5,
    bend: -5,
  },
  // Upper-right curved leaf
  {
    id: "leaf-r1",
    stemX: 241,
    stemY: 184,
    x: 252,
    y: 168,
    petioleCtrlX: 244,
    petioleCtrlY: 176,
    angle: -52,
    length: 94,
    width: 16,
    bend: -7,
  },
  // Upper-left curved leaf
  {
    id: "leaf-l1",
    stemX: 239,
    stemY: 224,
    x: 224,
    y: 208,
    petioleCtrlX: 234,
    petioleCtrlY: 215,
    angle: -152,
    length: 100,
    width: 16.5,
    bend: 8,
  },
  // Upper-mid-right long sweeping leaf
  {
    id: "leaf-r2",
    stemX: 239,
    stemY: 264,
    x: 256,
    y: 244,
    petioleCtrlX: 244,
    petioleCtrlY: 253,
    angle: -44,
    length: 118,
    width: 18,
    bend: -9,
  },
  // Tiny mid-upper left stipule/bud leaf
  {
    id: "leaf-bud-1",
    stemX: 238,
    stemY: 288,
    x: 234,
    y: 282,
    petioleCtrlX: 236,
    petioleCtrlY: 285,
    angle: -124,
    length: 26,
    width: 4.5,
    bend: 1.5,
    isBud: true,
  },
  // Mid-left sweeping leaf
  {
    id: "leaf-l2",
    stemX: 239,
    stemY: 318,
    x: 220,
    y: 304,
    petioleCtrlX: 232,
    petioleCtrlY: 310,
    angle: -164,
    length: 118,
    width: 18,
    bend: 9,
  },
  // Mid-right broad leaf
  {
    id: "leaf-r3",
    stemX: 240,
    stemY: 358,
    x: 262,
    y: 338,
    petioleCtrlX: 248,
    petioleCtrlY: 347,
    angle: -28,
    length: 114,
    width: 18.5,
    bend: -10,
  },
  // Lower-left upright/diagonal leaf rising gracefully without crossing L2
  {
    id: "leaf-l3-upright",
    stemX: 244,
    stemY: 424,
    x: 226,
    y: 398,
    petioleCtrlX: 238,
    petioleCtrlY: 410,
    angle: -112,
    length: 90,
    width: 17.5,
    bend: -6,
  },
  // Tiny mid-lower right bud leaf
  {
    id: "leaf-bud-2",
    stemX: 244,
    stemY: 400,
    x: 249,
    y: 393,
    petioleCtrlX: 246,
    petioleCtrlY: 396,
    angle: -48,
    length: 28,
    width: 4.8,
    bend: -2,
    isBud: true,
  },
  // Lower-left wide sweeping leaf
  {
    id: "leaf-l4-sweep",
    stemX: 248,
    stemY: 454,
    x: 224,
    y: 440,
    petioleCtrlX: 240,
    petioleCtrlY: 446,
    angle: -170,
    length: 138,
    width: 20.5,
    bend: 11,
  },
  // Lower-right sweeping leaf
  {
    id: "leaf-r4",
    stemX: 256,
    stemY: 496,
    x: 274,
    y: 472,
    petioleCtrlX: 262,
    petioleCtrlY: 484,
    angle: -44,
    length: 112,
    width: 18,
    bend: -8,
  },
  // Bottom-left extended leaf
  {
    id: "leaf-l5-base",
    stemX: 265,
    stemY: 540,
    x: 242,
    y: 526,
    petioleCtrlX: 256,
    petioleCtrlY: 532,
    angle: -162,
    length: 132,
    width: 19.5,
    bend: 10,
  },
];

type Point = [number, number];

function leafCenterY(t: number, bend: number): number {
  const tipY = bend * 0.45;
  return 4 * bend * t * (1 - t) * (1 - 0.3 * t) + tipY * t * t;
}

function leafHalfWidth(t: number, width: number): number {
  if (t <= 0 || t >= 1) return 0;
  return width * 1.14 * Math.sin(Math.PI * Math.pow(t, 0.85)) * Math.pow(1 - t, 0.25);
}

function toSmoothPolylinePath(pts: Point[]): string {
  if (pts.length < 2) return "";
  if (pts.length === 2) {
    return `M ${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)} L ${pts[1][0].toFixed(1)},${pts[1][1].toFixed(1)}`;
  }
  const segs: string[] = [`M ${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    segs.push(`Q ${pts[i][0].toFixed(1)},${pts[i][1].toFixed(1)} ${mx.toFixed(1)},${my.toFixed(1)}`);
  }
  const last = pts[pts.length - 1];
  segs.push(`L ${last[0].toFixed(1)},${last[1].toFixed(1)}`);
  return segs.join(" ");
}

function buildLeafOutlinePath(length: number, width: number, bend: number): string {
  const steps = 16;
  const upper: Point[] = [];
  const lower: Point[] = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = length * t;
    const cy = leafCenterY(t, bend);
    const hw = leafHalfWidth(t, width);
    upper.push([x, cy - hw]);
    lower.push([x, cy + hw]);
  }

  const upperPath = toSmoothPolylinePath(upper);
  const lowerReversed = [...lower].reverse();
  const lowerSegs: string[] = [];
  for (let i = 1; i < lowerReversed.length - 1; i++) {
    const mx = (lowerReversed[i][0] + lowerReversed[i + 1][0]) / 2;
    const my = (lowerReversed[i][1] + lowerReversed[i + 1][1]) / 2;
    lowerSegs.push(
      `Q ${lowerReversed[i][0].toFixed(1)},${lowerReversed[i][1].toFixed(1)} ${mx.toFixed(1)},${my.toFixed(1)}`
    );
  }
  const endPt = lowerReversed[lowerReversed.length - 1];
  lowerSegs.push(`L ${endPt[0].toFixed(1)},${endPt[1].toFixed(1)}`);
  return `${upperPath} ${lowerSegs.join(" ")} Z`;
}

function buildMidribPath(length: number, bend: number): string {
  const pts: Point[] = [];
  const steps = 12;
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * 0.97;
    pts.push([length * t, leafCenterY(t, bend)]);
  }
  return toSmoothPolylinePath(pts);
}

function buildArcuateVeinPath(
  length: number,
  width: number,
  bend: number,
  fraction: number,
  tStart: number,
  tEnd: number
): string {
  const pts: Point[] = [];
  const steps = 9;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const t = tStart + (tEnd - tStart) * u;
    const x = length * t;
    const cy = leafCenterY(t, bend);
    const envelope = Math.sin(Math.PI * Math.pow(u, 0.72));
    const offset = fraction * leafHalfWidth(t, width) * envelope;
    pts.push([x, cy + offset]);
  }
  return toSmoothPolylinePath(pts);
}

const PREPARED_LEAVES = DETAILED_LEAVES.map((leaf) => {
  const { id, stemX, stemY, x, y, petioleCtrlX, petioleCtrlY, angle, length, width, bend, isBud } = leaf;
  const veinConfigs: Array<[number, number, number, number]> = isBud
    ? [
        [-0.42, 0.14, 0.78, 0.24],
        [0.42, 0.14, 0.78, 0.24],
      ]
    : [
        [-0.24, 0.05, 0.9, 0.3],
        [0.24, 0.05, 0.9, 0.3],
        [-0.5, 0.12, 0.82, 0.26],
        [0.5, 0.12, 0.82, 0.26],
        [-0.74, 0.22, 0.7, 0.21],
        [0.74, 0.22, 0.7, 0.21],
      ];
  return {
    id,
    isBud,
    transform: `translate(${x}, ${y}) rotate(${angle})`,
    petiolePath: `M ${stemX},${stemY} Q ${petioleCtrlX},${petioleCtrlY} ${x},${y}`,
    outlinePath: buildLeafOutlinePath(length, width, bend),
    midribPath: buildMidribPath(length, bend),
    veins: veinConfigs.map(([fraction, tStart, tEnd, opacity], idx) => ({
      key: `${id}-vein-${idx}`,
      d: buildArcuateVeinPath(length, width, bend, fraction, tStart, tEnd),
      opacity,
    })),
  };
});

function renderDetailedLeaf(leaf: (typeof PREPARED_LEAVES)[number]) {
  return (
    <g key={leaf.id}>
      <path
        d={leaf.petiolePath}
        fill="none"
        stroke="currentColor"
        strokeOpacity={0.54}
        strokeWidth={leaf.isBud ? 1.0 : 1.45}
        strokeLinecap="round"
      />
      <g transform={leaf.transform}>
        <path
          d={leaf.outlinePath}
          fill="currentColor"
          fillOpacity={leaf.isBud ? 0.11 : 0.08}
          stroke="currentColor"
          strokeOpacity={leaf.isBud ? 0.52 : 0.56}
          strokeWidth={leaf.isBud ? 0.95 : 1.15}
          strokeLinejoin="round"
        />
        <path
          d={leaf.midribPath}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.54}
          strokeWidth={leaf.isBud ? 0.75 : 0.95}
          strokeLinecap="round"
        />
        {leaf.veins.map((v) => (
          <path
            key={v.key}
            d={v.d}
            fill="none"
            stroke="currentColor"
            strokeOpacity={v.opacity}
            strokeWidth={0.58}
            strokeLinecap="round"
          />
        ))}
      </g>
    </g>
  );
}

export const AmbientBotanicalBackground = React.memo(function AmbientBotanicalBackground() {
  return (
    <div
      aria-hidden="true"
      data-testid="ambient-botanical-bg"
      style={{ contain: "strict" }}
      className="fixed inset-0 z-0 pointer-events-none overflow-hidden select-none bg-[#F4F7F5] dark:bg-[#0B1210]"
    >
      {/* Subtle atmospheric radial gradient wash */}
      <div
        className="absolute inset-0 opacity-90 dark:opacity-35"
        style={{
          background:
            "radial-gradient(65% 55% at 88% 12%, rgba(168, 203, 189, 0.28) 0%, transparent 72%), radial-gradient(60% 55% at 10% 90%, rgba(154, 195, 179, 0.25) 0%, transparent 70%)",
        }}
      />

      {/* Translucent Flowing Sage Waves (Top-Right & Bottom-Left) */}
      <div className="absolute inset-0 opacity-100 dark:opacity-20">
        {/* Top-Right Flowing Wave Ribbons */}
        <svg
          viewBox="0 0 920 440"
          preserveAspectRatio="none"
          className="absolute -right-12 -top-6 h-[54vh] w-[72vw] min-w-[520px] max-w-[1040px] text-[#7DA797] dark:text-emerald-500"
        >
          <defs>
            <linearGradient id="topWaveGradA" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.06" />
              <stop offset="55%" stopColor="currentColor" stopOpacity="0.24" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.42" />
            </linearGradient>
            <linearGradient id="topWaveGradB" x1="15%" y1="0%" x2="95%" y2="90%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.03" />
              <stop offset="60%" stopColor="currentColor" stopOpacity="0.18" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.34" />
            </linearGradient>
          </defs>
          <path
            d="M 110,0 C 260,82 430,115 620,66 C 745,34 845,42 920,88 L 920,0 Z"
            fill="url(#topWaveGradA)"
          />
          <path
            d="M 220,0 C 375,135 585,172 785,112 C 845,94 888,108 920,148 L 920,0 Z"
            fill="url(#topWaveGradB)"
          />
          <path
            d="M 520,24 C 660,118 795,212 920,365 L 920,95 C 805,120 675,85 520,24 Z"
            fill="url(#topWaveGradB)"
          />
        </svg>

        {/* Bottom-Left Flowing Wave Ribbons */}
        <svg
          viewBox="0 0 840 440"
          preserveAspectRatio="none"
          className="absolute -bottom-8 -left-10 h-[48vh] w-[62vw] min-w-[460px] max-w-[920px] text-[#7DA797] dark:text-emerald-500"
        >
          <defs>
            <linearGradient id="botWaveGradA" x1="0%" y1="100%" x2="100%" y2="10%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.40" />
              <stop offset="55%" stopColor="currentColor" stopOpacity="0.20" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id="botWaveGradB" x1="0%" y1="80%" x2="90%" y2="0%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.30" />
              <stop offset="65%" stopColor="currentColor" stopOpacity="0.14" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.0" />
            </linearGradient>
          </defs>
          <path
            d="M 0,165 C 145,108 285,195 450,315 C 540,380 635,415 760,440 L 0,440 Z"
            fill="url(#botWaveGradA)"
          />
          <path
            d="M 0,245 C 165,188 310,255 495,382 C 545,416 595,432 645,440 L 0,440 Z"
            fill="url(#botWaveGradB)"
          />
          <path
            d="M 0,312 C 130,275 245,322 395,440 L 0,440 Z"
            fill="url(#botWaveGradA)"
          />
        </svg>
      </div>

      {/* Crisp Botanical Leaf Stem (Right Margin / Bottom-Right) */}
      <div className="absolute -bottom-5 -right-2 opacity-100 dark:opacity-20">
        <svg
          viewBox="0 0 400 620"
          className="h-[66vh] min-h-[420px] max-h-[660px] w-auto text-[#739588] dark:text-emerald-400"
        >
          {/* Tapered Central Botanical Stem */}
          <path
            d="M 282,620 C 262,530 242,445 238,355 C 234,280 241,210 242,126 C 243,210 237,280 241,355 C 245,445 267,530 288,620 Z"
            fill="currentColor"
            fillOpacity={0.14}
            stroke="currentColor"
            strokeOpacity={0.5}
            strokeWidth={0.95}
            strokeLinejoin="round"
          />

          {/* Detailed Etched Leaves & Curved Petioles */}
          <g>{PREPARED_LEAVES.map(renderDetailedLeaf)}</g>
        </svg>
      </div>
    </div>
  );
});
