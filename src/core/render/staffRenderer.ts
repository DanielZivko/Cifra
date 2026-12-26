import type {
  ClefType,
  OssiaMeasure,
  RhythmDuration,
  StaffEvent,
  StaffPitch,
  TimeSignature,
} from '../model/types';
import type { OssiaEventHitBox, OssiaHitBox, RenderPrimitive } from './sceneTypes';
import {
  decomposeLeadingRests,
  getKeySignatureStaffOffsets,
  isSamePitch,
  pitchToStaffOffset,
  resolveMeasureAccidentals,
  resolveOssiaKeySignature,
  staffEventQuarterBeats,
  type DisplayedAccidental,
  type KeySignatureInfo,
} from '../staff/staffEngine';
import { measureCapacityInQuarterBeats } from './rhythmRenderer';

export const OSSIA_STAFF_SPACE = 4.2;
export const OSSIA_HALF_SPACE = OSSIA_STAFF_SPACE / 2;
export const OSSIA_STAFF_HEIGHT = OSSIA_STAFF_SPACE * 4; // 16.8 pt (5 lines)
/** Compact fixed vertical band snug above chord barTopY */
export const OSSIA_BAND_HEIGHT = 36.5;
export const OSSIA_BOTTOM_CLEARANCE = 6.0; // snug right above barTopY (matches reference image)

const STAFF_LINE_COLOR = '#555555';
const STAFF_INK = '#181818';

function f(n: number): string {
  return n.toFixed(2);
}

/**
 * Computes the left-overhang width (in pt) needed for clef + key signature before beat 1 of a staff passage.
 */
export function computeOssiaPrologueWidth(
  showClef: boolean,
  keySig: KeySignatureInfo,
): number {
  if (!showClef) return 0;
  const clefW = 13.5;
  const keyW = keySig.count > 0 ? keySig.count * 4.4 + 2.5 : 0;
  return clefW + keyW + 3.0;
}

/**
 * Draws a crisp vector Treble Clef (G-clef) anchored at (leftX, staffBottomY).
 */
function emitTrebleClef(
  primitives: RenderPrimitive[],
  leftX: number,
  staffBottomY: number,
  sp = OSSIA_STAFF_SPACE,
): number {
  const cx = leftX + sp * 1.55;
  const gLineY = staffBottomY - sp; // line 2 (G4)
  const topY = staffBottomY - sp * 5.25;
  const botY = staffBottomY + sp * 1.55;

  // Classic G-clef stroke path (pure M/C cubic Beziers for 100% Canvas + pdf-lib parity)
  const d = [
    `M ${f(cx + sp * 0.25)} ${f(gLineY + sp * 0.65)}`,
    `C ${f(cx - sp * 0.55)} ${f(gLineY + sp * 0.65)} ${f(cx - sp * 0.72)} ${f(gLineY - sp * 0.55)} ${f(cx + sp * 0.12)} ${f(gLineY - sp * 0.85)}`,
    `C ${f(cx + sp * 0.92)} ${f(gLineY - sp * 1.05)} ${f(cx + sp * 1.15)} ${f(gLineY + sp * 0.25)} ${f(cx + sp * 0.45)} ${f(gLineY + sp * 0.92)}`,
    `C ${f(cx - sp * 0.55)} ${f(gLineY + sp * 1.55)} ${f(cx - sp * 1.38)} ${f(gLineY + sp * 0.35)} ${f(cx - sp * 1.05)} ${f(gLineY - sp * 0.95)}`,
    `C ${f(cx - sp * 0.72)} ${f(gLineY - sp * 2.15)} ${f(cx + sp * 0.95)} ${f(staffBottomY - sp * 3.85)} ${f(cx + sp * 0.48)} ${f(topY)}`,
    `C ${f(cx + sp * 0.12)} ${f(topY - sp * 0.35)} ${f(cx - sp * 0.35)} ${f(topY + sp * 0.45)} ${f(cx - sp * 0.15)} ${f(staffBottomY - sp * 3.15)}`,
    `L ${f(cx + sp * 0.18)} ${f(botY - sp * 0.35)}`,
    `C ${f(cx + sp * 0.26)} ${f(botY + sp * 0.28)} ${f(cx - sp * 0.48)} ${f(botY + sp * 0.38)} ${f(cx - sp * 0.62)} ${f(botY - sp * 0.08)}`,
  ].join(' ');

  primitives.push(
    {
      type: 'path',
      d,
      stroke: STAFF_INK,
      strokeWidth: 1.28,
      lineCap: 'round',
      lineJoin: 'round',
    },
    {
      type: 'circle',
      cx: cx - sp * 0.52,
      cy: botY - sp * 0.18,
      r: 0.95,
      fill: STAFF_INK,
    },
  );
  return sp * 3.15;
}

/**
 * Draws a crisp vector Bass Clef (F-clef) anchored at (leftX, staffBottomY).
 */
function emitBassClef(
  primitives: RenderPrimitive[],
  leftX: number,
  staffBottomY: number,
  sp = OSSIA_STAFF_SPACE,
): number {
  const fLineY = staffBottomY - sp * 3; // line 4 (F3)
  const dotX = leftX + sp * 0.62;
  const curveRightX = leftX + sp * 2.08;

  const d = [
    `M ${f(dotX)} ${f(fLineY)}`,
    `C ${f(dotX - sp * 0.12)} ${f(fLineY - sp * 1.15)} ${f(curveRightX)} ${f(fLineY - sp * 1.25)} ${f(curveRightX)} ${f(fLineY + sp * 0.15)}`,
    `C ${f(curveRightX)} ${f(fLineY + sp * 1.55)} ${f(leftX + sp * 1.12)} ${f(staffBottomY - sp * 0.35)} ${f(leftX + sp * 0.32)} ${f(staffBottomY + sp * 0.05)}`,
  ].join(' ');

  primitives.push(
    {
      type: 'circle',
      cx: dotX + sp * 0.1,
      cy: fLineY + sp * 0.05,
      r: sp * 0.34,
      fill: STAFF_INK,
    },
    {
      type: 'path',
      d,
      stroke: STAFF_INK,
      strokeWidth: 1.55,
      lineCap: 'round',
      lineJoin: 'round',
    },
    {
      type: 'circle',
      cx: curveRightX + sp * 0.68,
      cy: staffBottomY - sp * 3.5,
      r: 0.95,
      fill: STAFF_INK,
    },
    {
      type: 'circle',
      cx: curveRightX + sp * 0.68,
      cy: staffBottomY - sp * 2.5,
      r: 0.95,
      fill: STAFF_INK,
    },
  );
  return sp * 3.15;
}

/**
 * Draws a compact staff accidental ('sharp' | 'flat' | 'natural') centered vertically at `cy`.
 */
function emitStaffAccidental(
  primitives: RenderPrimitive[],
  kind: Exclude<DisplayedAccidental, null>,
  cx: number,
  cy: number,
  scale = 1.0,
): void {
  const s = scale;
  if (kind === 'sharp') {
    const dx = 1.15 * s;
    const h = 4.3 * s;
    const barW = 2.4 * s;
    primitives.push(
      { type: 'line', x1: cx - dx, y1: cy - h + 0.5 * s, x2: cx - dx, y2: cy + h, strokeWidth: 0.72 * s, color: STAFF_INK },
      { type: 'line', x1: cx + dx, y1: cy - h, x2: cx + dx, y2: cy + h - 0.5 * s, strokeWidth: 0.72 * s, color: STAFF_INK },
      { type: 'line', x1: cx - barW, y1: cy - 1.15 * s, x2: cx + barW, y2: cy - 1.95 * s, strokeWidth: 1.25 * s, color: STAFF_INK },
      { type: 'line', x1: cx - barW, y1: cy + 1.85 * s, x2: cx + barW, y2: cy + 1.05 * s, strokeWidth: 1.25 * s, color: STAFF_INK },
    );
  } else if (kind === 'flat') {
    const stemX = cx - 1.25 * s;
    const topY = cy - 5.1 * s;
    const botY = cy + 2.2 * s;
    const d = [
      `M ${f(stemX)} ${f(cy - 0.85 * s)}`,
      `C ${f(stemX + 2.5 * s)} ${f(cy - 2.2 * s)} ${f(stemX + 3.4 * s)} ${f(cy + 0.25 * s)} ${f(stemX)} ${f(botY)}`,
    ].join(' ');
    primitives.push(
      { type: 'line', x1: stemX, y1: topY, x2: stemX, y2: botY, strokeWidth: 0.82 * s, color: STAFF_INK },
      { type: 'path', d, stroke: STAFF_INK, strokeWidth: 1.05 * s, lineCap: 'round', lineJoin: 'round' },
    );
  } else {
    // Natural (♮)
    const dx = 1.2 * s;
    primitives.push(
      { type: 'line', x1: cx - dx, y1: cy - 4.4 * s, x2: cx - dx, y2: cy + 1.6 * s, strokeWidth: 0.75 * s, color: STAFF_INK },
      { type: 'line', x1: cx + dx, y1: cy - 1.6 * s, x2: cx + dx, y2: cy + 4.4 * s, strokeWidth: 0.75 * s, color: STAFF_INK },
      { type: 'line', x1: cx - dx, y1: cy - 1.2 * s, x2: cx + dx, y2: cy - 1.8 * s, strokeWidth: 1.15 * s, color: STAFF_INK },
      { type: 'line', x1: cx - dx, y1: cy + 1.7 * s, x2: cx + dx, y2: cy + 1.1 * s, strokeWidth: 1.15 * s, color: STAFF_INK },
    );
  }
}

/**
 * Draws a tilted elliptical musical notehead using 4 cubic Bezier segments (100% SVG + pdf-lib compatible).
 */
function emitNotehead(
  primitives: RenderPrimitive[],
  cx: number,
  cy: number,
  duration: RhythmDuration,
  color = STAFF_INK,
): void {
  const isWhole = duration === 'whole';
  const isHollow = duration === 'half' || duration === 'whole';
  const rx = isWhole ? 3.1 : 2.7;
  const ry = isWhole ? 1.95 : 1.85;
  const angle = isWhole ? 0 : -0.34; // ~ -19.5 degrees classic engraving tilt
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const k = 0.55228475;

  const tx = (x: number, y: number) => cx + x * cos - y * sin;
  const ty = (x: number, y: number) => cy + x * sin + y * cos;

  const d = [
    `M ${f(tx(rx, 0))} ${f(ty(rx, 0))}`,
    `C ${f(tx(rx, ry * k))} ${f(ty(rx, ry * k))} ${f(tx(rx * k, ry))} ${f(ty(rx * k, ry))} ${f(tx(0, ry))} ${f(ty(0, ry))}`,
    `C ${f(tx(-rx * k, ry))} ${f(ty(-rx * k, ry))} ${f(tx(-rx, ry * k))} ${f(ty(-rx, ry * k))} ${f(tx(-rx, 0))} ${f(ty(-rx, 0))}`,
    `C ${f(tx(-rx, -ry * k))} ${f(ty(-rx, -ry * k))} ${f(tx(-rx * k, -ry))} ${f(ty(-rx * k, -ry))} ${f(tx(0, -ry))} ${f(ty(0, -ry))}`,
    `C ${f(tx(rx * k, -ry))} ${f(ty(rx * k, -ry))} ${f(tx(rx, -ry * k))} ${f(ty(rx, -ry * k))} ${f(tx(rx, 0))} ${f(ty(rx, 0))}`,
    'Z',
  ].join(' ');

  if (isHollow) {
    primitives.push({
      type: 'path',
      d,
      fill: '#ffffff',
      stroke: color,
      strokeWidth: isWhole ? 1.25 : 1.15,
    });
  } else {
    primitives.push({
      type: 'path',
      d,
      fill: color,
    });
  }
}

/**
 * Draws a musical rest centered cleanly on the 5-line staff.
 */
function emitStaffRest(
  primitives: RenderPrimitive[],
  duration: RhythmDuration,
  cx: number,
  staffBottomY: number,
  sp = OSSIA_STAFF_SPACE,
): void {
  const midY = staffBottomY - sp * 2; // line 3 (middle line)
  switch (duration) {
    case 'whole': {
      // Hangs below line 4 (y = staffBottomY - 3*sp)
      const line4Y = staffBottomY - sp * 3;
      primitives.push({
        type: 'rect',
        x: cx - 2.6,
        y: line4Y,
        width: 5.2,
        height: sp * 0.52,
        fill: STAFF_INK,
      });
      break;
    }
    case 'half': {
      // Sits on line 3 (y = midY)
      const h = sp * 0.52;
      primitives.push({
        type: 'rect',
        x: cx - 2.6,
        y: midY - h,
        width: 5.2,
        height: h,
        fill: STAFF_INK,
      });
      break;
    }
    case 'quarter': {
      const d = [
        `M ${f(cx - 1.0)} ${f(midY - 5.2)}`,
        `L ${f(cx + 1.6)} ${f(midY - 2.0)}`,
        `L ${f(cx - 1.3)} ${f(midY + 0.5)}`,
        `L ${f(cx + 1.4)} ${f(midY + 3.1)}`,
        `Q ${f(cx - 1.3)} ${f(midY + 2.5)} ${f(cx - 1.2)} ${f(midY + 4.4)}`,
        `Q ${f(cx - 1.1)} ${f(midY + 5.4)} ${f(cx + 0.3)} ${f(midY + 5.7)}`,
      ].join(' ');
      primitives.push({
        type: 'path',
        d,
        stroke: STAFF_INK,
        strokeWidth: 1.35,
        lineCap: 'round',
        lineJoin: 'round',
      });
      break;
    }
    case 'eighth': {
      primitives.push(
        { type: 'circle', cx: cx - 1.2, cy: midY - 2.0, r: 1.15, fill: STAFF_INK },
        {
          type: 'path',
          d: `M ${f(cx - 0.5)} ${f(midY - 1.5)} Q ${f(cx + 1.0)} ${f(midY - 1.3)} ${f(cx + 1.9)} ${f(midY - 3.1)} L ${f(cx - 1.0)} ${f(midY + 4.4)}`,
          stroke: STAFF_INK,
          strokeWidth: 1.15,
          lineCap: 'round',
          lineJoin: 'round',
        },
      );
      break;
    }
    case 'sixteenth': {
      primitives.push(
        { type: 'circle', cx: cx - 0.9, cy: midY - 3.1, r: 1.05, fill: STAFF_INK },
        { type: 'circle', cx: cx - 1.8, cy: midY - 0.2, r: 1.05, fill: STAFF_INK },
        {
          type: 'path',
          d: `M ${f(cx - 0.2)} ${f(midY - 2.6)} Q ${f(cx + 1.2)} ${f(midY - 2.4)} ${f(cx + 2.0)} ${f(midY - 4.0)} L ${f(cx - 1.3)} ${f(midY + 4.8)}`,
          stroke: STAFF_INK,
          strokeWidth: 1.1,
          lineCap: 'round',
          lineJoin: 'round',
        },
        {
          type: 'path',
          d: `M ${f(cx - 1.1)} ${f(midY + 0.3)} Q ${f(cx + 0.3)} ${f(midY + 0.4)} ${f(cx + 1.0)} ${f(midY - 0.9)}`,
          stroke: STAFF_INK,
          strokeWidth: 1.1,
          lineCap: 'round',
        },
      );
      break;
    }
  }
}

function beamCountForDuration(d: RhythmDuration): number {
  if (d === 'eighth') return 1;
  if (d === 'sixteenth') return 2;
  return 0;
}

function beamGroupIndex(startQ: number, ts: TimeSignature): number {
  const isCompound = ts.beatType === 8 && ts.beats % 3 === 0 && ts.beats >= 6;
  const groupSpan = isCompound ? 1.5 : 1.0;
  return Math.floor((startQ + 1e-4) / groupSpan);
}

export interface StaffTrailingTie {
  x: number;
  pitches: StaffPitch[];
  pitchYs: number[];
  stemUp: boolean;
}

export interface RenderedOssiaResult {
  hitBox: OssiaHitBox;
  /** Leftmost X including overhang prologue */
  leftX: number;
  /** Rightmost X of the staff */
  rightX: number;
  /** Overall vertical bounds of the rendered staff band */
  topY: number;
  bottomY: number;
  /** First sounding event anchor (for incoming cross-barline ties) */
  firstSounding?: {
    x: number;
    pitches: StaffPitch[];
    pitchYs: number[];
    stemUp: boolean;
  };
  /** Trailing tie from last event if tieToNext === true */
  trailingTie?: StaffTrailingTie;
}

export interface RenderOssiaOptions {
  ossia: OssiaMeasure;
  measureIndex: number;
  barX: number;
  barRightX: number;
  /** Inner beat-grid start X matching chords and rhythm notation */
  innerX: number;
  /** Inner beat-grid width */
  innerW: number;
  barTopY: number;
  timeSignature: TimeSignature;
  songKeyLabel: string;
  /** True for first bar of a contiguous ossia passage (or first bar after a line break) */
  isPassageStart: boolean;
  /** True for last bar of a contiguous ossia passage (draws closing double-thin barline) */
  isPassageEnd: boolean;
  /** True if another ossia bar follows on the same visual row */
  hasRightOssiaNeighbor: boolean;
  /** Maximum left X the overhang is allowed to extend (keeps inside left page margin) */
  minLeftX: number;
}

interface PlacedStaffEvent {
  eventIndex: number;
  ev: StaffEvent;
  startQ: number;
  durQ: number;
  cx: number;
  isRest: boolean;
  offsets: number[];
  ys: number[];
  /** Horizontal head shift per pitch index (for seconds collisions) */
  headShiftXs: number[];
  accidentals: DisplayedAccidental[];
  stemUp: boolean;
  stemX: number;
  stemTipY: number;
  beamCount: number;
}

/**
 * Renders a single measure's occasional musical staff (ossia) directly above `barTopY`
 * using pure geometric RenderPrimitives (100% Canvas + PDF parity).
 */
export function renderOssiaMeasurePrimitives(
  opts: RenderOssiaOptions,
  primitives: RenderPrimitive[],
): RenderedOssiaResult {
  const {
    ossia,
    measureIndex,
    barX,
    barRightX,
    innerX,
    innerW,
    barTopY,
    timeSignature,
    songKeyLabel,
    isPassageStart,
    isPassageEnd,
    hasRightOssiaNeighbor,
    minLeftX,
  } = opts;

  const sp = OSSIA_STAFF_SPACE;
  const halfSp = OSSIA_HALF_SPACE;
  const staffBottomY = barTopY - OSSIA_BOTTOM_CLEARANCE;
  const staffTopY = staffBottomY - OSSIA_STAFF_HEIGHT;
  const offsetToY = (off: number) => staffBottomY - off * halfSp;

  const keySig = resolveOssiaKeySignature(ossia, songKeyLabel);
  const prologueW = computeOssiaPrologueWidth(isPassageStart, keySig);

  // Left overhang extends left of barX into the empty space above the end of the previous bar
  // (or left page margin for column 0), preserving exact 1:1 beat-to-chord alignment!
  const desiredStaffLeftX = isPassageStart ? barX - prologueW : barX;
  const staffLeftX = Math.max(minLeftX, desiredStaffLeftX);
  const staffRightX = barRightX;
  // If clamped at page edge, nudge note area right just enough to clear prologue
  const prologueEndX = isPassageStart ? staffLeftX + prologueW : barX;
  const noteAreaLeftX = Math.max(innerX + 2, prologueEndX + 2);
  const noteAreaRightX = staffRightX - (isPassageEnd ? 6.5 : 4.5);
  const noteAreaW = Math.max(18, noteAreaRightX - noteAreaLeftX);

  // 1. Clean white backing behind the 5 staff lines so nothing ever bleeds through
  //    (for continuation bars, start slightly right of staffLeftX so we never paint over the previous bar's barline!)
  const bgLeftX = isPassageStart ? staffLeftX - 1 : staffLeftX + 0.5;
  const bgRightX = staffRightX + (isPassageEnd ? 1 : 0);
  primitives.push({
    type: 'rect',
    x: bgLeftX,
    y: staffTopY - 2,
    width: Math.max(1, bgRightX - bgLeftX),
    height: OSSIA_STAFF_HEIGHT + 4,
    fill: '#ffffff',
  });

  // 2. Five horizontal staff lines
  for (let lineIdx = 0; lineIdx < 5; lineIdx++) {
    const ly = staffBottomY - lineIdx * sp;
    primitives.push({
      type: 'line',
      x1: staffLeftX,
      y1: ly,
      x2: staffRightX,
      y2: ly,
      strokeWidth: 0.62,
      color: STAFF_LINE_COLOR,
    });
  }

  // 3. Left barline (passage start + crisp black separator between contiguous ossia bars)
  primitives.push({
    type: 'line',
    x1: staffLeftX,
    y1: staffTopY,
    x2: staffLeftX,
    y2: staffBottomY,
    strokeWidth: 0.95,
    color: STAFF_INK,
  });
  if (isPassageEnd) {
    // Closing double-thin barline (matching the user's reference image)
    primitives.push(
      {
        type: 'line',
        x1: staffRightX - 2.6,
        y1: staffTopY,
        x2: staffRightX - 2.6,
        y2: staffBottomY,
        strokeWidth: 0.9,
        color: STAFF_INK,
      },
      {
        type: 'line',
        x1: staffRightX,
        y1: staffTopY,
        x2: staffRightX,
        y2: staffBottomY,
        strokeWidth: 1.1,
        color: STAFF_INK,
      },
    );
  } else if (!hasRightOssiaNeighbor) {
    // End of system row while ossia continues on next row -> single black barline
    primitives.push({
      type: 'line',
      x1: staffRightX,
      y1: staffTopY,
      x2: staffRightX,
      y2: staffBottomY,
      strokeWidth: 0.95,
      color: STAFF_INK,
    });
  }

  // 4. Clef + Key Signature inside the left prologue
  if (isPassageStart) {
    let px = staffLeftX + 1.5;
    const clefW =
      ossia.clef === 'bass'
        ? emitBassClef(primitives, px, staffBottomY, sp)
        : emitTrebleClef(primitives, px, staffBottomY, sp);
    px += clefW + 1.0;

    if (keySig.count > 0 && keySig.accidental !== 'none') {
      const ksOffsets = getKeySignatureStaffOffsets(ossia.clef, keySig);
      for (const off of ksOffsets) {
        emitStaffAccidental(primitives, keySig.accidental, px + 1.8, offsetToY(off), 0.78);
        px += 4.35;
      }
    }
  }

  // 5. Compute rhythmic timeline (including automatic leading rests if startBeatOffset > 0)
  const capacityQ = measureCapacityInQuarterBeats(timeSignature);
  const startOffsetQ = Math.max(0, Math.min(capacityQ - 0.25, ossia.startBeatOffset ?? 0));
  const leadingRests = startOffsetQ > 1e-4 ? decomposeLeadingRests(startOffsetQ) : [];

  const evDurs = ossia.events.map((ev) => staffEventQuarterBeats(ev, capacityQ));
  const totalUsedQ = startOffsetQ + evDurs.reduce((a, b) => a + b, 0);
  const timelineSpanQ = Math.max(capacityQ, totalUsedQ, 1);

  // Beat-aligned X mapper: maps beat `q` inside [0..timelineSpanQ] proportionally to noteArea
  // (using innerX..innerX+innerW whenever possible so notes sit squarely above chord slots!)
  const beatToX = (q: number): number => {
    const frac = q / timelineSpanQ;
    const rawX = innerX + 4 + frac * Math.max(16, innerW - 10);
    // Smoothly map into [noteAreaLeftX + 4, noteAreaRightX - 5] if prologue needed extra room
    if (noteAreaLeftX > innerX + 4) {
      return noteAreaLeftX + 4 + frac * Math.max(12, noteAreaW - 9);
    }
    return Math.min(noteAreaRightX - 4, Math.max(noteAreaLeftX + 3, rawX));
  };

  // Draw automatic leading rests
  for (const lr of leadingRests) {
    const rx = beatToX(lr.startQ);
    emitStaffRest(primitives, lr.duration, rx, staffBottomY, sp);
  }

  // 6. Place all StaffEvents
  const octaveShift = ossia.octaveShift ?? 0;
  const resolvedAccs = resolveMeasureAccidentals(ossia.events, keySig.alterMap);
  const placed: PlacedStaffEvent[] = [];
  let beatCursor = startOffsetQ;

  for (let i = 0; i < ossia.events.length; i++) {
    const ev = ossia.events[i];
    const durQ = evDurs[i];
    const cx = beatToX(beatCursor);
    const isRest = Boolean(ev.isRest) || ev.pitches.length === 0;
    const offsets = isRest
      ? []
      : ev.pitches.map((p) => pitchToStaffOffset(p, ossia.clef, octaveShift));
    const ys = offsets.map(offsetToY);

    // Smart stem direction: compare furthest note from middle line (offset 4)
    let stemUp = true;
    if (!isRest && offsets.length > 0) {
      const minOff = offsets[0];
      const maxOff = offsets[offsets.length - 1];
      const distBelow = 4 - minOff;
      const distAbove = maxOff - 4;
      stemUp = distBelow > distAbove; // tie (e.g. single note on middle line B4/D3) -> stem down; below -> up
      if (minOff < 4 && maxOff <= 4) stemUp = true;
      else if (minOff >= 4 && maxOff > 4) stemUp = false;
    }

    // Seconds collision displacement for stacked chords
    const headShiftXs: number[] = new Array(offsets.length).fill(0);
    if (!isRest && offsets.length > 1) {
      const shiftAmt = 4.9;
      if (stemUp) {
        // Scan bottom-to-top: if pitch[k] is a 2nd above an unshifted pitch[k-1], push pitch[k] right of stem
        for (let k = 1; k < offsets.length; k++) {
          if (offsets[k] - offsets[k - 1] <= 1 && headShiftXs[k - 1] === 0) {
            headShiftXs[k] = shiftAmt;
          }
        }
      } else {
        // Scan top-to-bottom: if pitch[k] is a 2nd below an unshifted pitch[k+1], push pitch[k] left of stem
        for (let k = offsets.length - 2; k >= 0; k--) {
          if (offsets[k + 1] - offsets[k] <= 1 && headShiftXs[k + 1] === 0) {
            headShiftXs[k] = -shiftAmt;
          }
        }
      }
    }

    const stemLen = sp * 3.15; // ~13.2 pt
    const stemX = stemUp ? cx + 2.45 : cx - 2.45;
    const topNoteY = ys.length > 0 ? Math.min(...ys) : staffTopY;
    const botNoteY = ys.length > 0 ? Math.max(...ys) : staffBottomY;
    const stemTipY = stemUp
      ? Math.min(topNoteY - stemLen, staffBottomY - sp * 2) // reach at least middle line
      : Math.max(botNoteY + stemLen, staffBottomY - sp * 2);

    placed.push({
      eventIndex: i,
      ev,
      startQ: beatCursor,
      durQ,
      cx,
      isRest,
      offsets,
      ys,
      headShiftXs,
      accidentals: resolvedAccs[i] ?? [],
      stemUp,
      stemX,
      stemTipY,
      beamCount: isRest ? 0 : beamCountForDuration(ev.duration),
    });

    beatCursor += durQ;
  }

  // Ensure minimum horizontal spacing between adjacent events (prevents crowding on 16ths/triplets)
  for (let i = 1; i < placed.length; i++) {
    const minGap = placed[i].accidentals.some(Boolean) ? 10.5 : 7.2;
    if (placed[i].cx < placed[i - 1].cx + minGap) {
      const shift = placed[i - 1].cx + minGap - placed[i].cx;
      placed[i].cx += shift;
      placed[i].stemX += shift;
    }
  }
  // If last event pushed past noteAreaRightX, compress proportionally back inside the measure
  if (placed.length > 0 && placed[placed.length - 1].cx > noteAreaRightX - 3.5) {
    const firstX = placed[0].cx;
    const lastX = placed[placed.length - 1].cx;
    const avail = Math.max(10, noteAreaRightX - 3.5 - firstX);
    if (lastX > firstX) {
      const ratio = avail / (lastX - firstX);
      for (const p of placed) {
        const nextCx = firstX + (p.cx - firstX) * ratio;
        p.stemX += nextCx - p.cx;
        p.cx = nextCx;
      }
    }
  }

  // 7. Identify beam groups (same beat group & beamCount > 0; also keep triplets together!)
  const beamedEventIndices = new Set<number>();
  const beamGroups: PlacedStaffEvent[][] = [];
  let idx = 0;
  while (idx < placed.length) {
    const p = placed[idx];
    if (p.beamCount === 0 || p.isRest) {
      idx += 1;
      continue;
    }
    const group: PlacedStaffEvent[] = [p];
    const baseBeatGrp = beamGroupIndex(p.startQ, timeSignature);
    let j = idx + 1;
    while (j < placed.length) {
      const next = placed[j];
      if (next.beamCount === 0 || next.isRest) break;
      const sameTuplet = p.ev.tuplet === 3 && next.ev.tuplet === 3 && group.length < 3;
      const sameBeat =
        !p.ev.tuplet &&
        !next.ev.tuplet &&
        beamGroupIndex(next.startQ, timeSignature) === baseBeatGrp;
      if (!sameTuplet && !sameBeat) break;
      group.push(next);
      j += 1;
    }
    if (group.length >= 2) {
      // Unify stem direction across the whole beam group using average offset vs middle line (4)
      let sumOff = 0;
      let countOff = 0;
      for (const g of group) {
        for (const o of g.offsets) {
          sumOff += o;
          countOff += 1;
        }
      }
      const avgOff = countOff > 0 ? sumOff / countOff : 4;
      const groupStemUp = avgOff < 4;
      for (const g of group) {
        g.stemUp = groupStemUp;
        g.stemX = groupStemUp ? g.cx + 2.45 : g.cx - 2.45;
        beamedEventIndices.add(g.eventIndex);
      }
      beamGroups.push(group);
    }
    idx = j;
  }

  // 8. Draw noteheads, ledger lines, accidentals, dots, articulations, rests, and un-beamed stems/flags
  const eventHitBoxes: OssiaEventHitBox[] = [];

  for (const p of placed) {
    eventHitBoxes.push({
      eventId: p.ev.id,
      eventIndex: p.eventIndex,
      x: p.cx - 5.5,
      y: staffTopY - 7,
      width: 11,
      height: OSSIA_STAFF_HEIGHT + 12,
      startQ: p.startQ,
      durQ: p.durQ,
    });

    if (p.isRest) {
      emitStaffRest(primitives, p.ev.duration, p.cx, staffBottomY, sp);
      if (p.ev.dotted) {
        primitives.push({
          type: 'circle',
          cx: p.cx + 4.4,
          cy: staffBottomY - sp * 2.5,
          r: 0.95,
          fill: STAFF_INK,
        });
      }
      continue;
    }

    // Ledger lines (every even offset < 0 or > 8)
    const minOff = Math.min(...p.offsets);
    const maxOff = Math.max(...p.offsets);
    const hasRightShift = p.headShiftXs.some((s) => s > 0);
    const hasLeftShift = p.headShiftXs.some((s) => s < 0);
    const ledgerLeft = p.cx - (hasLeftShift ? 8.4 : 4.4);
    const ledgerRight = p.cx + (hasRightShift ? 8.4 : 4.4);

    for (let off = -2; off >= minOff; off -= 2) {
      const ly = offsetToY(off);
      primitives.push({
        type: 'line',
        x1: ledgerLeft,
        y1: ly,
        x2: ledgerRight,
        y2: ly,
        strokeWidth: 0.68,
        color: STAFF_LINE_COLOR,
      });
    }
    for (let off = 10; off <= maxOff; off += 2) {
      const ly = offsetToY(off);
      primitives.push({
        type: 'line',
        x1: ledgerLeft,
        y1: ly,
        x2: ledgerRight,
        y2: ly,
        strokeWidth: 0.68,
        color: STAFF_LINE_COLOR,
      });
    }

    // Accidentals with vertical collision staggering (top-down column packing)
    const accCols: Array<number[]> = []; // each column tracks occupied Y offsets
    for (let k = p.offsets.length - 1; k >= 0; k--) {
      const acc = p.accidentals[k];
      if (!acc) continue;
      const off = p.offsets[k];
      let colIdx = 0;
      while (colIdx < accCols.length) {
        if (accCols[colIdx].every((usedOff) => Math.abs(usedOff - off) >= 5)) {
          break;
        }
        colIdx += 1;
      }
      if (!accCols[colIdx]) accCols[colIdx] = [];
      accCols[colIdx].push(off);
      const baseAccX = p.cx - (hasLeftShift ? 9.8 : 6.0);
      emitStaffAccidental(primitives, acc, baseAccX - colIdx * 4.7, p.ys[k], 0.82);
    }

    // Noteheads + augmentation dots
    for (let k = 0; k < p.offsets.length; k++) {
      const headX = p.cx + p.headShiftXs[k];
      const headY = p.ys[k];
      emitNotehead(primitives, headX, headY, p.ev.duration);

      if (p.ev.dotted) {
        // If on a line (even offset), nudge dot slightly up into the space above
        const dotY = p.offsets[k] % 2 === 0 ? headY - halfSp * 0.72 : headY;
        const dotX = p.cx + (hasRightShift ? 9.4 : 4.7);
        primitives.push({
          type: 'circle',
          cx: dotX,
          cy: dotY,
          r: 0.95,
          fill: STAFF_INK,
        });
      }
    }

    // Un-beamed stem + flags (quarter, half, solo 8th/16th)
    if (p.ev.duration !== 'whole' && !beamedEventIndices.has(p.eventIndex)) {
      const startY = p.stemUp ? Math.max(...p.ys) - 0.5 : Math.min(...p.ys) + 0.5;
      const tipY = p.stemUp
        ? Math.min(Math.min(...p.ys) - sp * 3.1, staffBottomY - sp * 2)
        : Math.max(Math.max(...p.ys) + sp * 3.1, staffBottomY - sp * 2);
      p.stemTipY = tipY;

      primitives.push({
        type: 'line',
        x1: p.stemX,
        y1: startY,
        x2: p.stemX,
        y2: tipY,
        strokeWidth: 0.85,
        color: STAFF_INK,
      });

      if (p.beamCount > 0) {
        const dir = p.stemUp ? 1 : -1;
        for (let fl = 0; fl < p.beamCount; fl++) {
          const fy = tipY + dir * fl * 3.1;
          const d = [
            `M ${f(p.stemX)} ${f(fy)}`,
            `C ${f(p.stemX + 3.6)} ${f(fy + dir * 1.4)} ${f(p.stemX + 4.3)} ${f(fy + dir * 4.4)} ${f(p.stemX + 2.2)} ${f(fy + dir * 6.5)}`,
          ].join(' ');
          primitives.push({
            type: 'path',
            d,
            stroke: STAFF_INK,
            strokeWidth: 1.25,
            lineCap: 'round',
          });
        }
      }
    }

    // Articulations (staccato • and accent >) placed cleanly on notehead side opposite the stem
    if (p.ev.articulations && p.ev.articulations.length > 0) {
      const artDir = p.stemUp ? 1 : -1; // below notehead if stemUp, above if stemDown
      let artOff = p.stemUp ? minOff - 2 : maxOff + 2;
      // Nudge off staff lines inside the staff so staccato/accent stay crisp
      if (artOff >= 0 && artOff <= 8 && artOff % 2 === 0) {
        artOff += artDir === 1 ? -1 : 1;
      }
      let artY = offsetToY(artOff);

      if (p.ev.articulations.includes('staccato')) {
        primitives.push({
          type: 'circle',
          cx: p.cx,
          cy: artY,
          r: 1.05,
          fill: STAFF_INK,
        });
        artY += artDir * 3.6;
      }
      if (p.ev.articulations.includes('accent')) {
        const d = `M ${f(p.cx - 3.0)} ${f(artY - 1.5)} L ${f(p.cx + 3.0)} ${f(artY)} L ${f(p.cx - 3.0)} ${f(artY + 1.5)}`;
        primitives.push({
          type: 'path',
          d,
          stroke: STAFF_INK,
          strokeWidth: 0.95,
          lineCap: 'round',
          lineJoin: 'round',
        });
      }
    }
  }

  // 9. Draw beams + stems for beam groups
  const beamThickness = 2.15;
  const subBeamGap = 3.2;
  for (const group of beamGroups) {
    const first = group[0];
    const last = group[group.length - 1];
    const stemUp = first.stemUp;
    const dir = stemUp ? -1 : 1; // direction from notehead to stem tip

    // Compute gentle sloped beam endpoints while guaranteeing minimum stem length for every note in group
    const firstOuterY = stemUp ? Math.min(...first.ys) : Math.max(...first.ys);
    const lastOuterY = stemUp ? Math.min(...last.ys) : Math.max(...last.ys);
    const rawSlope = (lastOuterY - firstOuterY) / Math.max(1, last.stemX - first.stemX);
    const clampedSlope = Math.max(-0.18, Math.min(0.18, rawSlope));

    let yStart = firstOuterY + dir * (sp * 3.0);
    let yEnd = yStart + clampedSlope * (last.stemX - first.stemX);

    // Push beam outward if any inner note in the group would have too short a stem
    const minStem = sp * 2.15;
    let extraPush = 0;
    for (const g of group) {
      const t = (g.stemX - first.stemX) / Math.max(1, last.stemX - first.stemX);
      const beamYAtG = yStart + t * (yEnd - yStart);
      const gOuterY = stemUp ? Math.min(...g.ys) : Math.max(...g.ys);
      const needed = stemUp ? beamYAtG - (gOuterY - minStem) : (gOuterY + minStem) - beamYAtG;
      if (needed > extraPush) extraPush = needed;
    }
    yStart += dir * extraPush;
    yEnd += dir * extraPush;

    const beamYAt = (sx: number) => {
      const t = (sx - first.stemX) / Math.max(1, last.stemX - first.stemX);
      return yStart + t * (yEnd - yStart);
    };

    // Stems connecting each notehead stack to the beam
    for (const g of group) {
      const by = beamYAt(g.stemX);
      g.stemTipY = by;
      const startY = stemUp ? Math.max(...g.ys) - 0.5 : Math.min(...g.ys) + 0.5;
      primitives.push({
        type: 'line',
        x1: g.stemX,
        y1: startY,
        x2: g.stemX,
        y2: by,
        strokeWidth: 0.85,
        color: STAFF_INK,
      });
    }

    // Primary beam (filled tilted parallelogram for razor-sharp PDF + SVG rendering)
    const emitBeamQuad = (x1: number, y1: number, x2: number, y2: number) => {
      const dy = stemUp ? beamThickness : -beamThickness;
      const d = `M ${f(x1)} ${f(y1)} L ${f(x2)} ${f(y2)} L ${f(x2)} ${f(y2 + dy)} L ${f(x1)} ${f(y1 + dy)} Z`;
      primitives.push({ type: 'path', d, fill: STAFF_INK });
    };
    emitBeamQuad(first.stemX - 0.4, yStart, last.stemX + 0.4, yEnd);

    // Secondary beam (16th notes)
    const subOffset = stemUp ? subBeamGap : -subBeamGap;
    let k = 0;
    while (k < group.length) {
      if (group[k].beamCount < 2) {
        k += 1;
        continue;
      }
      let endK = k;
      while (endK + 1 < group.length && group[endK + 1].beamCount >= 2) {
        endK += 1;
      }
      if (endK > k) {
        const g1 = group[k];
        const g2 = group[endK];
        emitBeamQuad(
          g1.stemX - 0.3,
          beamYAt(g1.stemX) + subOffset,
          g2.stemX + 0.3,
          beamYAt(g2.stemX) + subOffset,
        );
      } else {
        // Stub beamlet for single 16th inside mixed 8th+16th group
        const g = group[k];
        const pointRight = k === 0;
        const stubLen = 4.6;
        const x1 = pointRight ? g.stemX : g.stemX - stubLen;
        const x2 = pointRight ? g.stemX + stubLen : g.stemX;
        emitBeamQuad(
          x1,
          beamYAt(x1) + subOffset,
          x2,
          beamYAt(x2) + subOffset,
        );
      }
      k = endK + 1;
    }
  }

  // 10. Triplet brackets / "3" numerals
  let ti = 0;
  while (ti < placed.length) {
    if (placed[ti].ev.tuplet !== 3) {
      ti += 1;
      continue;
    }
    const tripGroup: PlacedStaffEvent[] = [placed[ti]];
    let tj = ti + 1;
    while (tj < placed.length && placed[tj].ev.tuplet === 3 && tripGroup.length < 3) {
      tripGroup.push(placed[tj]);
      tj += 1;
    }
    if (tripGroup.length >= 2) {
      const first = tripGroup[0];
      const last = tripGroup[tripGroup.length - 1];
      const midX = (first.cx + last.cx) / 2;
      const allSameBeam = tripGroup.every((g) => beamedEventIndices.has(g.eventIndex));
      const placeAbove = first.stemUp || !allSameBeam;
      const extremeY = placeAbove
        ? Math.min(staffTopY - 2, ...tripGroup.map((g) => (g.isRest ? staffTopY : Math.min(g.stemTipY, ...g.ys)))) - 4.5
        : Math.max(staffBottomY + 2, ...tripGroup.map((g) => (g.isRest ? staffBottomY : Math.max(g.stemTipY, ...g.ys)))) + 6.5;

      primitives.push({
        type: 'text',
        x: midX,
        y: placeAbove ? extremeY + 2.2 : extremeY + 2.6,
        text: '3',
        font: 'uiSemiBold',
        fontSize: 7.5,
        color: STAFF_INK,
        align: 'center',
      });

      if (!allSameBeam) {
        const bx1 = first.cx - 3;
        const bx2 = last.cx + 3;
        const hookDir = placeAbove ? 2.5 : -2.5;
        primitives.push(
          { type: 'line', x1: bx1, y1: extremeY + hookDir, x2: bx1, y2: extremeY, strokeWidth: 0.7, color: STAFF_INK },
          { type: 'line', x1: bx1, y1: extremeY, x2: midX - 4.2, y2: extremeY, strokeWidth: 0.7, color: STAFF_INK },
          { type: 'line', x1: midX + 4.2, y1: extremeY, x2: bx2, y2: extremeY, strokeWidth: 0.7, color: STAFF_INK },
          { type: 'line', x1: bx2, y1: extremeY, x2: bx2, y2: extremeY + hookDir, strokeWidth: 0.7, color: STAFF_INK },
        );
      }
    }
    ti = tj;
  }

  // 11. Intra-measure ties (curved Bezier arcs between matching pitches)
  for (let i = 0; i < placed.length - 1; i++) {
    const curr = placed[i];
    if (!curr.ev.tieToNext || curr.isRest) continue;
    const next = placed[i + 1];
    if (next.isRest) continue;

    for (let k = 0; k < curr.ev.pitches.length; k++) {
      const pA = curr.ev.pitches[k];
      const matchIdx = next.ev.pitches.findIndex((pB) => isSamePitch(pA, pB));
      if (matchIdx === -1) continue;
      const y = curr.ys[k];
      const curveDown = curr.stemUp; // opposite stem side
      const arcDir = curveDown ? 1 : -1;
      const x1 = curr.cx + 3.0;
      const x2 = next.cx - 3.0;
      const midX = (x1 + x2) / 2;
      const sag = Math.min(4.8, Math.max(2.6, (x2 - x1) * 0.22));
      const d = `M ${f(x1)} ${f(y + arcDir * 1.3)} Q ${f(midX)} ${f(y + arcDir * (1.3 + sag))} ${f(x2)} ${f(y + arcDir * 1.3)}`;
      primitives.push({
        type: 'path',
        d,
        stroke: STAFF_INK,
        strokeWidth: 0.95,
        lineCap: 'round',
      });
    }
  }

  // 12. Optional 8va / 8vb bracket
  if (octaveShift === 1 || octaveShift === -1) {
    const label = octaveShift === 1 ? '8va' : '8vb';
    const by = octaveShift === 1 ? staffTopY - 9.5 : staffBottomY + 10.5;
    const labelX = Math.max(staffLeftX + 2, noteAreaLeftX - 2);
    primitives.push(
      {
        type: 'text',
        x: labelX,
        y: by + 2.5,
        text: label,
        font: 'uiSemiBold',
        fontSize: 7.5,
        color: STAFF_INK,
        align: 'left',
      },
      {
        type: 'line',
        x1: labelX + 14.5,
        y1: by,
        x2: staffRightX - 3,
        y2: by,
        strokeWidth: 0.75,
        color: STAFF_INK,
        dash: [2.5, 2.0],
      },
      {
        type: 'line',
        x1: staffRightX - 3,
        y1: by,
        x2: staffRightX - 3,
        y2: by + (octaveShift === 1 ? 3.2 : -3.2),
        strokeWidth: 0.75,
        color: STAFF_INK,
      },
    );
  }

  // 13. Trailing tie metadata (for cross-barline ties handled by layoutEngine)
  const lastPlaced = placed.length > 0 ? placed[placed.length - 1] : undefined;
  const trailingTie: StaffTrailingTie | undefined =
    lastPlaced && lastPlaced.ev.tieToNext && !lastPlaced.isRest
      ? {
          x: lastPlaced.cx + 3.0,
          pitches: lastPlaced.ev.pitches,
          pitchYs: lastPlaced.ys,
          stemUp: lastPlaced.stemUp,
        }
      : undefined;

  const firstSoundingPlaced = placed.find((p) => !p.isRest);
  const firstSounding = firstSoundingPlaced
    ? {
        x: firstSoundingPlaced.cx - 3.0,
        pitches: firstSoundingPlaced.ev.pitches,
        pitchYs: firstSoundingPlaced.ys,
        stemUp: firstSoundingPlaced.stemUp,
      }
    : undefined;

  const nextCaretX =
    beatCursor < timelineSpanQ - 1e-4
      ? Math.min(noteAreaRightX - 2, beatToX(beatCursor))
      : Math.min(noteAreaRightX - 1, (lastPlaced ? lastPlaced.cx + 8 : noteAreaLeftX + 6));

  const hitBox: OssiaHitBox = {
    measureIndex,
    x: staffLeftX,
    y: staffTopY - 11.5,
    width: staffRightX - staffLeftX,
    height: barTopY - 0.8 - (staffTopY - 11.5),
    staffTopY,
    staffBottomY,
    nextCaretX,
    events: eventHitBoxes,
  };

  return {
    hitBox,
    leftX: staffLeftX,
    rightX: staffRightX,
    topY: staffTopY - 12.0,
    bottomY: barTopY - 0.5,
    firstSounding,
    trailingTie,
  };
}

/**
 * Draws a cross-barline tie arc between two contiguous ossia measures (or partial tie at row break).
 */
export function emitCrossBarOssiaTie(
  primitives: RenderPrimitive[],
  x1: number,
  x2: number,
  y: number,
  stemUp: boolean,
): void {
  if (x2 <= x1 + 2) return;
  const arcDir = stemUp ? 1 : -1;
  const midX = (x1 + x2) / 2;
  const sag = Math.min(4.8, Math.max(2.5, (x2 - x1) * 0.18));
  const d = `M ${f(x1)} ${f(y + arcDir * 1.3)} Q ${f(midX)} ${f(y + arcDir * (1.3 + sag))} ${f(x2)} ${f(y + arcDir * 1.3)}`;
  primitives.push({
    type: 'path',
    d,
    stroke: STAFF_INK,
    strokeWidth: 0.95,
    lineCap: 'round',
  });
}
