import type { RenderPrimitive } from './sceneTypes';

const BLACK = '#111111';

/**
 * Pure geometric vector glyphs shared 1:1 between Screen SVG and Exported Vector PDF.
 * Eliminates all OS font fallback discrepancies across macOS, Windows, Linux, Android, and PDF!
 */

/** Single-bar repeat symbol (%) centered at (cx, cy) with given height */
export function drawOneBarRepeat(cx: number, cy: number, size: number, color = BLACK): RenderPrimitive[] {
  const halfW = size * 0.34;
  const halfH = size * 0.36;
  const dotR = Math.max(1.5, size * 0.085);
  return [
    {
      type: 'line',
      x1: cx - halfW,
      y1: cy + halfH,
      x2: cx + halfW,
      y2: cy - halfH,
      strokeWidth: Math.max(2.0, size * 0.11),
      color,
    },
    { type: 'circle', cx: cx - halfW * 0.62, cy: cy - halfH * 0.45, r: dotR, fill: color },
    { type: 'circle', cx: cx + halfW * 0.62, cy: cy + halfH * 0.45, r: dotR, fill: color },
  ];
}

/** Two-bar repeat symbol (//) centered at (cx, cy) with given height */
export function drawTwoBarRepeat(cx: number, cy: number, size: number, color = BLACK): RenderPrimitive[] {
  const halfW = size * 0.36;
  const halfH = size * 0.38;
  const gap = size * 0.18;
  const dotR = Math.max(1.4, size * 0.08);
  const sw = Math.max(1.9, size * 0.105);
  return [
    {
      type: 'line',
      x1: cx - halfW - gap * 0.4,
      y1: cy + halfH,
      x2: cx + halfW - gap * 1.1,
      y2: cy - halfH,
      strokeWidth: sw,
      color,
    },
    {
      type: 'line',
      x1: cx - halfW + gap * 1.1,
      y1: cy + halfH,
      x2: cx + halfW + gap * 0.4,
      y2: cy - halfH,
      strokeWidth: sw,
      color,
    },
    { type: 'circle', cx: cx - halfW * 0.85, cy: cy - halfH * 0.48, r: dotR, fill: color },
    { type: 'circle', cx: cx + halfW * 0.85, cy: cy + halfH * 0.48, r: dotR, fill: color },
  ];
}

/** iReal Pro signature curly/bracketed repeat-start barline ({:) */
export function drawRepeatStartBarline(
  x: number,
  topY: number,
  bottomY: number,
  color = BLACK,
): RenderPrimitive[] {
  const h = bottomY - topY;
  const midY = (topY + bottomY) / 2;
  const dotOffset = h * 0.16;
  const wingW = 5.5;
  const wingH = 5.0;
  // Curved bracket-style repeat wing matching iReal Pro and the user's sketch
  const d = [
    `M ${x + wingW} ${topY - wingH}`,
    `L ${x + 1.2} ${topY}`,
    `L ${x + 1.2} ${bottomY}`,
    `L ${x + wingW} ${bottomY + wingH}`,
  ].join(' ');
  return [
    { type: 'path', d, stroke: color, strokeWidth: 2.3, lineCap: 'round', lineJoin: 'round' },
    { type: 'line', x1: x + 4.2, y1: topY + 0.5, x2: x + 4.2, y2: bottomY - 0.5, strokeWidth: 1.0, color },
    { type: 'circle', cx: x + 7.6, cy: midY - dotOffset, r: 1.55, fill: color },
    { type: 'circle', cx: x + 7.6, cy: midY + dotOffset, r: 1.55, fill: color },
  ];
}

/** iReal Pro signature curly/bracketed repeat-end barline (:}) */
export function drawRepeatEndBarline(
  x: number,
  topY: number,
  bottomY: number,
  color = BLACK,
): RenderPrimitive[] {
  const h = bottomY - topY;
  const midY = (topY + bottomY) / 2;
  const dotOffset = h * 0.16;
  const wingW = 5.5;
  const wingH = 5.0;
  const d = [
    `M ${x - wingW} ${topY - wingH}`,
    `L ${x - 1.2} ${topY}`,
    `L ${x - 1.2} ${bottomY}`,
    `L ${x - wingW} ${bottomY + wingH}`,
  ].join(' ');
  return [
    { type: 'path', d, stroke: color, strokeWidth: 2.3, lineCap: 'round', lineJoin: 'round' },
    { type: 'line', x1: x - 4.2, y1: topY + 0.5, x2: x - 4.2, y2: bottomY - 0.5, strokeWidth: 1.0, color },
    { type: 'circle', cx: x - 7.6, cy: midY - dotOffset, r: 1.55, fill: color },
    { type: 'circle', cx: x - 7.6, cy: midY + dotOffset, r: 1.55, fill: color },
  ];
}

/** Vector Sharp (♯) drawn cleanly in bounding height `h` starting at left `x`, baseline `y` */
export function drawSharpGlyph(x: number, baselineY: number, h: number, color = BLACK): {
  primitives: RenderPrimitive[];
  width: number;
} {
  const w = h * 0.54;
  const top = baselineY - h;
  const sw = Math.max(0.95, h * 0.095);
  const hsw = Math.max(1.4, h * 0.145);
  const v1 = x + w * 0.30;
  const v2 = x + w * 0.72;
  return {
    width: w + h * 0.06,
    primitives: [
      { type: 'line', x1: v1, y1: top + h * 0.06, x2: v1, y2: baselineY + h * 0.04, strokeWidth: sw, color },
      { type: 'line', x1: v2, y1: top - h * 0.04, x2: v2, y2: baselineY - h * 0.06, strokeWidth: sw, color },
      { type: 'line', x1: x + w * 0.05, y1: top + h * 0.37, x2: x + w * 0.96, y2: top + h * 0.27, strokeWidth: hsw, color },
      { type: 'line', x1: x + w * 0.05, y1: top + h * 0.72, x2: x + w * 0.96, y2: top + h * 0.62, strokeWidth: hsw, color },
    ],
  };
}

/** Vector Flat (♭) drawn cleanly in bounding height `h` starting at left `x`, baseline `y` */
export function drawFlatGlyph(x: number, baselineY: number, h: number, color = BLACK): {
  primitives: RenderPrimitive[];
  width: number;
} {
  const w = h * 0.5;
  const top = baselineY - h;
  const sw = Math.max(1.05, h * 0.11);
  const stemX = x + w * 0.22;
  const bellyTop = top + h * 0.44;
  const d = [
    `M ${stemX} ${top}`,
    `L ${stemX} ${baselineY}`,
    `C ${x + w * 0.96} ${baselineY - h * 0.16} ${x + w * 0.98} ${bellyTop - h * 0.04} ${stemX} ${bellyTop + h * 0.12}`,
  ].join(' ');
  return {
    width: w + h * 0.04,
    primitives: [{ type: 'path', d, stroke: color, strokeWidth: sw, lineCap: 'round', lineJoin: 'round' }],
  };
}

/** Vector Major Triangle (Δ) */
export function drawDeltaGlyph(x: number, baselineY: number, h: number, color = BLACK): {
  primitives: RenderPrimitive[];
  width: number;
} {
  const w = h * 0.88;
  const top = baselineY - h;
  const sw = Math.max(1.15, h * 0.12);
  const d = `M ${x + w * 0.5} ${top + sw * 0.5} L ${x + w - sw * 0.3} ${baselineY - sw * 0.3} L ${x + sw * 0.3} ${baselineY - sw * 0.3} Z`;
  return {
    width: w + h * 0.08,
    primitives: [{ type: 'path', d, stroke: color, strokeWidth: sw, lineJoin: 'round' }],
  };
}

/** Vector Half-Diminished (ø) */
export function drawHalfDimGlyph(x: number, baselineY: number, h: number, color = BLACK): {
  primitives: RenderPrimitive[];
  width: number;
} {
  const r = h * 0.36;
  const cx = x + r + h * 0.08;
  const cy = baselineY - h * 0.46;
  const sw = Math.max(1.05, h * 0.11);
  return {
    width: r * 2 + h * 0.22,
    primitives: [
      { type: 'circle', cx, cy, r, stroke: color, strokeWidth: sw },
      {
        type: 'line',
        x1: cx - r * 1.15,
        y1: cy + r * 1.15,
        x2: cx + r * 1.15,
        y2: cy - r * 1.15,
        strokeWidth: sw,
        color,
      },
    ],
  };
}

/** Vector Diminished circle (°) */
export function drawDimGlyph(x: number, baselineY: number, h: number, color = BLACK): {
  primitives: RenderPrimitive[];
  width: number;
} {
  const r = h * 0.28;
  const cx = x + r + h * 0.06;
  const cy = baselineY - h * 0.62;
  const sw = Math.max(1.0, h * 0.11);
  return {
    width: r * 2 + h * 0.14,
    primitives: [{ type: 'circle', cx, cy, r, stroke: color, strokeWidth: sw }],
  };
}

/** Vector Segno (𝄋) centered at (cx, cy) */
export function drawSegnoGlyph(cx: number, cy: number, size: number, color = BLACK): RenderPrimitive[] {
  const rx = size * 0.32;
  const ry = size * 0.44;
  const sw = Math.max(1.1, size * 0.09);
  const sPath = [
    `M ${cx + rx * 0.7} ${cy - ry * 0.72}`,
    `C ${cx + rx * 0.1} ${cy - ry * 1.1} ${cx - rx * 0.9} ${cy - ry * 0.6} ${cx - rx * 0.2} ${cy - ry * 0.08}`,
    `C ${cx + rx * 0.6} ${cy + ry * 0.35} ${cx + rx * 0.6} ${cy + ry * 0.95} ${cx - rx * 0.65} ${cy + ry * 0.72}`,
  ].join(' ');
  return [
    { type: 'path', d: sPath, stroke: color, strokeWidth: sw * 1.2, lineCap: 'round' },
    {
      type: 'line',
      x1: cx - rx * 0.9,
      y1: cy + ry * 0.85,
      x2: cx + rx * 0.9,
      y2: cy - ry * 0.85,
      strokeWidth: sw,
      color,
    },
    { type: 'circle', cx: cx - rx * 0.85, cy: cy - ry * 0.05, r: sw * 0.9, fill: color },
    { type: 'circle', cx: cx + rx * 0.85, cy: cy + ry * 0.05, r: sw * 0.9, fill: color },
  ];
}

/** Vector Coda (⊕) centered at (cx, cy) */
export function drawCodaGlyph(cx: number, cy: number, size: number, color = BLACK): RenderPrimitive[] {
  const r = size * 0.34;
  const arm = size * 0.5;
  const sw = Math.max(1.1, size * 0.095);
  return [
    { type: 'circle', cx, cy, r, stroke: color, strokeWidth: sw },
    { type: 'line', x1: cx - arm, y1: cy, x2: cx + arm, y2: cy, strokeWidth: sw, color },
    { type: 'line', x1: cx, y1: cy - arm, x2: cx, y2: cy + arm, strokeWidth: sw, color },
  ];
}

/** Vector Fermata centered above a chord at (cx, bottomY) */
export function drawFermataGlyph(cx: number, bottomY: number, size: number, color = BLACK): RenderPrimitive[] {
  const w = size * 0.72;
  const h = size * 0.42;
  const d = `M ${cx - w / 2} ${bottomY} C ${cx - w * 0.4} ${bottomY - h * 1.3} ${cx + w * 0.4} ${bottomY - h * 1.3} ${cx + w / 2} ${bottomY}`;
  return [
    { type: 'path', d, stroke: color, strokeWidth: Math.max(1.1, size * 0.11), lineCap: 'round' },
    { type: 'circle', cx, cy: bottomY - h * 0.25, r: Math.max(1.1, size * 0.1), fill: color },
  ];
}

/** Vector Diamond / sustained ring-out cue */
export function drawDiamondGlyph(cx: number, cy: number, size: number, color = BLACK): RenderPrimitive[] {
  const r = size * 0.42;
  const d = `M ${cx} ${cy - r} L ${cx + r * 1.15} ${cy} L ${cx} ${cy + r} L ${cx - r * 1.15} ${cy} Z`;
  return [{ type: 'path', d, stroke: color, strokeWidth: 1.2, lineJoin: 'miter' }];
}

/** Vector rhythmic hit / break down-arrows (1, 2, or 3 arrows) */
export function drawBreakHitArrows(
  cx: number,
  topY: number,
  count: 1 | 2 | 3,
  size: number,
  color = BLACK,
): RenderPrimitive[] {
  const out: RenderPrimitive[] = [];
  const spacing = size * 0.48;
  const startX = cx - ((count - 1) * spacing) / 2;
  for (let i = 0; i < count; i++) {
    const ax = startX + i * spacing;
    const h = size * 0.75;
    out.push(
      { type: 'line', x1: ax, y1: topY, x2: ax, y2: topY + h, strokeWidth: 1.1, color },
      {
        type: 'path',
        d: `M ${ax - 2.3} ${topY + h - 2.8} L ${ax} ${topY + h} L ${ax + 2.3} ${topY + h - 2.8}`,
        stroke: color,
        strokeWidth: 1.1,
        lineCap: 'round',
        lineJoin: 'round',
      },
    );
  }
  return out;
}
