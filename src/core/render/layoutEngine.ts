import type { Measure, SongDocument } from '../model/types';
import { getEffectiveTimeSignature } from '../model/defaults';
import { getEffectiveSongBpm } from '../sync/beatSyncEngine';
import { formatChordForRender, getSongWrittenKey, type FormattedChordParts } from '../chord/chordEngine';
import { formatVoltaLabel, getMeasureVoltas } from '../patterns/formUnroller';
import { parseNavJumpText, parseRepeatCountText } from '../patterns/navTextParser';
import {
  drawBreakHitArrows,
  drawCodaGlyph,
  drawDeltaGlyph,
  drawDiamondGlyph,
  drawDimGlyph,
  drawFermataGlyph,
  drawFlatGlyph,
  drawHalfDimGlyph,
  drawOneBarRepeat,
  drawRepeatEndBarline,
  drawRepeatStartBarline,
  drawSegnoGlyph,
  drawSharpGlyph,
  drawTwoBarRepeat,
} from './glyphs';
import {
  PAGE_HEIGHT,
  PAGE_WIDTH,
  type AnnotationHitBox,
  type FontKey,
  type FormHighlightBox,
  type MeasureHitBox,
  type NavJumpHitBox,
  type OssiaHitBox,
  type RenderPage,
  type RenderPrimitive,
  type RenderScene,
  type RhythmHitBox,
  type SlotHitBox,
} from './sceneTypes';
import {
  emitRhythmTieArc,
  renderRhythmAnnotationPrimitives,
  type RenderedRhythmBox,
} from './rhythmRenderer';
import {
  OSSIA_BAND_HEIGHT,
  OSSIA_BOTTOM_CLEARANCE,
  OSSIA_STAFF_HEIGHT,
  emitCrossBarOssiaTie,
  renderOssiaMeasurePrimitives,
  type RenderedOssiaResult,
  type StaffTrailingTie,
} from './staffRenderer';
import { isSamePitch, pitchToStaffOffset, resolveOssiaKeySignature } from '../staff/staffEngine';

const BLACK = '#111111';
const MUTED = '#3a3a3a';

const PAGE_MARGIN_LEFT = 24;
const PAGE_MARGIN_RIGHT = 22;
const PAGE_CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN_LEFT - PAGE_MARGIN_RIGHT;
const PAGE_GRID_LEFT = PAGE_MARGIN_LEFT + 16;
export const STANDARD_GRID_WIDTH = PAGE_CONTENT_WIDTH - 16;

/** Repeat-count ("3x", "4x", etc.) snug anchoring next to the repeat-end (:}) wings */
const REPEAT_COUNT_RIGHT_INSET = 8.5;
const REPEAT_COUNT_ABOVE_Y_OFFSET = 1.5;
const REPEAT_COUNT_BELOW_TOP_GAP = 0.6;

export interface SystemRow {
  measureIndices: number[];
  widths: number[];
}

/**
 * Estimates character advance width in Barlow Condensed / Barlow for accurate
 * deterministic layout identical across SVG and PDF.
 */
function estimateCharWidth(ch: string, fontSize: number, font: FontKey): number {
  const isCondensed = font.startsWith('chord');
  if (isCondensed) {
    if ('Il1i|!.,:;\''.includes(ch)) return fontSize * 0.22;
    if ('MW@#%'.includes(ch)) return fontSize * 0.62;
    if ('EF'.includes(ch)) return fontSize * 0.39;
    if ('ABCGD'.includes(ch)) return fontSize * 0.43;
    if ('HKNOPQRSTUVXYZ'.includes(ch)) return fontSize * 0.45;
    if ('0123456789'.includes(ch)) return fontSize * 0.40;
    if (ch === '-') return fontSize * 0.28;
    if ('()+/#'.includes(ch)) return fontSize * 0.30;
    if (ch === ' ') return fontSize * 0.22;
    return fontSize * 0.41;
  }
  if ('Il1i|!.,:;\''.includes(ch)) return fontSize * 0.28;
  if ('MW@#%'.includes(ch)) return fontSize * 0.74;
  if ('mw'.includes(ch)) return fontSize * 0.70;
  if ('ABCDEFGHKNOPQRSTUVXYZ'.includes(ch)) return fontSize * 0.58;
  if ('0123456789'.includes(ch)) return fontSize * 0.52;
  if ('()-+/#'.includes(ch)) return fontSize * 0.36;
  if (ch === ' ') return fontSize * 0.24;
  return fontSize * 0.49;
}

function estimateTextWidth(text: string, fontSize: number, font: FontKey): number {
  let w = 0;
  for (const ch of text) {
    w += estimateCharWidth(ch, fontSize, font);
  }
  return w;
}

/**
 * Centralized vertical typography metrics for stacked chord engraving (Barlow Condensed cap height ≈ 0.72).
 *
 * Fundamental invariants:
 * 1. Top tier cap top NEVER protrudes above the root's cap height (`rootBaseY - 0.72 * rootFs`).
 * 2. Leading minor `-` in stacked chords is optically lowered (`minorDashDropRatio`) so its stroke
 *    aligns near the vertical center of the root (`rootBaseY - 0.36 * rootFs`) instead of floating up high.
 * 3. Crisp vertical clearance is preserved between every tier (type / extensions / slash bass).
 */
const CHORD_STACK_METRICS = {
  /** Root vertical lift when slash bass hangs below the stack */
  bassRootLift: 0.04,
  /** 3-tier stack: chordType + extensions + /bass (e.g. Db7(#11)/Ab, G-7(9)/F) */
  threeTier: {
    typeFs: 0.38,
    typeYOffset: 0.44, // cap top = -0.714 (flush inside root cap -0.72)
    extFs: 0.32,
    extYOffset: 0.15, // cap top = -0.380 (0.060 clearance below type)
    bassFs: 0.50,
    bassYOffset: 0.27, // slash top = -0.080 (0.070 clearance below ext)
    slashHeightRatio: 0.70,
    minorDashDropRatio: 0.16,
  },
  /** 2-tier stack without bass: chordType + extensions (e.g. G7(9), G7(b9/13), GΔ#5) */
  twoTierExt: {
    typeFs: 0.46,
    typeYOffset: 0.37, // cap top = -0.701 (flush inside root cap -0.72)
    extFs: 0.38,
    extYOffset: 0.01, // cap top = -0.284 (0.086 clearance below type)
    minorDashDropRatio: 0.16,
  },
  /** 2-tier stack with slash bass: quality/ext + /bass (e.g. G-6/Bb, G-7/F, G-/F, D7/A, A7sus/E) */
  twoTierBass: {
    topFs: 0.46,
    topYOffset: 0.33, // cap top = -0.661 (below root cap -0.72), bottom at root center
    bassFs: 0.56,
    bassYOffset: 0.18, // slash top = -0.234 (0.096 clearance below top tier)
    slashHeightRatio: 0.74,
    minorDashDropRatio: 0.22, // places '-' stroke center at ~-0.376 (aligned to root center -0.36!)
  },
} as const;

/**
 * Renders a chord token string (type or extension) that may contain musical vector symbols
 * (♯, ♭, Δ, ø, °) cleanly without relying on OS font fallback.
 * When `minorDashDropRatio > 0`, a leading minor `-` is optically lowered so it aligns toward
 * the vertical center of the root note in stacked chord layouts.
 */
function renderMusicalTokens(
  text: string,
  startX: number,
  baselineY: number,
  fontSize: number,
  color: string,
  font: FontKey = 'chordSemiBold',
  minorDashDropRatio = 0,
): { primitives: RenderPrimitive[]; width: number } {
  const primitives: RenderPrimitive[] = [];
  let cx = startX;
  let buffer = '';

  const flushBuffer = () => {
    if (!buffer) return;
    primitives.push({
      type: 'text',
      x: cx,
      y: baselineY,
      text: buffer,
      font,
      fontSize,
      color,
      align: 'left',
    });
    cx += estimateTextWidth(buffer, fontSize, font);
    buffer = '';
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (i === 0 && ch === '-' && minorDashDropRatio > 0) {
      flushBuffer();
      primitives.push({
        type: 'text',
        x: cx,
        y: baselineY + fontSize * minorDashDropRatio,
        text: '-',
        font,
        fontSize,
        color,
        align: 'left',
      });
      cx += estimateCharWidth('-', fontSize, font);
    } else if (ch === '♯') {
      flushBuffer();
      const g = drawSharpGlyph(cx, baselineY - fontSize * 0.08, fontSize * 0.78, color);
      primitives.push(...g.primitives);
      cx += g.width;
    } else if (ch === '♭') {
      flushBuffer();
      const g = drawFlatGlyph(cx, baselineY - fontSize * 0.04, fontSize * 0.84, color);
      primitives.push(...g.primitives);
      cx += g.width;
    } else if (ch === 'Δ') {
      flushBuffer();
      const g = drawDeltaGlyph(cx, baselineY - fontSize * 0.04, fontSize * 0.74, color);
      primitives.push(...g.primitives);
      cx += g.width;
    } else if (ch === 'ø') {
      flushBuffer();
      const g = drawHalfDimGlyph(cx, baselineY - fontSize * 0.02, fontSize * 0.82, color);
      primitives.push(...g.primitives);
      cx += g.width;
    } else if (ch === '°') {
      flushBuffer();
      const g = drawDimGlyph(cx, baselineY - fontSize * 0.04, fontSize * 0.82, color);
      primitives.push(...g.primitives);
      cx += g.width;
    } else {
      buffer += ch;
    }
  }
  flushBuffer();

  return { primitives, width: cx - startX };
}

function drawSlashBassAt(
  bassRoot: string,
  bassAccidental: '♯' | '♭' | '' | undefined,
  startX: number,
  baselineY: number,
  bassFs: number,
  color: string,
  slashHeightRatio = 0.88,
): { primitives: RenderPrimitive[]; width: number } {
  const primitives: RenderPrimitive[] = [];
  let cx = startX;
  const slashH = bassFs * slashHeightRatio;
  const slashW = bassFs * 0.28;

  primitives.push({
    type: 'line',
    x1: cx,
    y1: baselineY + bassFs * 0.06,
    x2: cx + slashW,
    y2: baselineY - slashH,
    strokeWidth: Math.max(1.05, bassFs * 0.075),
    color,
  });
  cx += slashW + bassFs * 0.04;

  primitives.push({
    type: 'text',
    x: cx,
    y: baselineY,
    text: bassRoot,
    font: 'chordMedium',
    fontSize: bassFs,
    color,
    align: 'left',
  });
  cx += estimateTextWidth(bassRoot, bassFs, 'chordMedium');

  if (bassAccidental === '♯') {
    const g = drawSharpGlyph(cx, baselineY - bassFs * 0.18, bassFs * 0.56, color);
    primitives.push(...g.primitives);
    cx += g.width;
  } else if (bassAccidental === '♭') {
    const g = drawFlatGlyph(cx, baselineY - bassFs * 0.14, bassFs * 0.62, color);
    primitives.push(...g.primitives);
    cx += g.width;
  }

  return { primitives, width: cx - startX };
}

const MIN_CHORD_SQUEEZE_X = 0.40;

/**
 * Fits a chord horizontally into `maxWidth` using authentic iReal Pro horizontal compression
 * (`scaleX < 1, scaleY = 1`) so vertical chord height stays uniform even in narrow 2-chord bars.
 * Only drops vertical `fontScale` slightly if horizontal compression hits the readability floor (0.40x).
 */
function fitPrimitivesHorizontally(
  originX: number,
  maxWidth: number,
  builder: (fontScale: number) => { primitives: RenderPrimitive[]; width: number },
): RenderPrimitive[] {
  const full = builder(1);
  if (full.width <= maxWidth || full.width <= 0 || maxWidth <= 0) {
    return full.primitives;
  }
  const squeeze = (maxWidth / full.width) * 0.96;
  if (squeeze >= MIN_CHORD_SQUEEZE_X) {
    return [
      {
        type: 'scaleX',
        originX,
        scaleX: squeeze,
        children: full.primitives,
      },
    ];
  }
  const fontScale = Math.max(0.55, squeeze / MIN_CHORD_SQUEEZE_X);
  return [
    {
      type: 'scaleX',
      originX,
      scaleX: MIN_CHORD_SQUEEZE_X,
      children: builder(fontScale).primitives,
    },
  ];
}

/**
 * Draws a formatted chord using authentic iReal Pro proportions.
 * Automatically switches to economical multi-line STACKED ENGRAVING
 * (root on left; chordType / extensions / slash bass stacked cleanly on the right,
 * e.g. Dbsus7(#11)/Ab -> Db + sus7 / (#11) / /Ab) whenever chords are complex or tight,
 * and prioritizes horizontal compression (`scaleX`) over vertical height reduction!
 */
function renderChordAt(
  parts: FormattedChordParts,
  x: number,
  baselineY: number,
  baseFontSize: number,
  maxWidth: number,
  color = BLACK,
): RenderPrimitive[] {
  if (parts.kind === 'empty') return [];

  if (parts.kind === 'no-chord') {
    const baseFs = baseFontSize * 0.62;
    return fitPrimitivesHorizontally(x, maxWidth, (scale) => {
      const fs = Math.max(9, baseFs * scale);
      return {
        primitives: [
          {
            type: 'text',
            x,
            y: baselineY - baseFontSize * 0.08,
            text: 'N.C.',
            font: 'chordSemiBold',
            fontSize: fs,
            color,
            align: 'left',
          },
        ],
        width: estimateTextWidth('N.C.', fs, 'chordSemiBold'),
      };
    });
  }

  if (parts.kind === 'literal' && parts.literalText) {
    const literal = parts.literalText;
    const baseFs = baseFontSize * 0.68;
    return fitPrimitivesHorizontally(x, maxWidth, (scale) => {
      const fs = Math.max(8, baseFs * scale);
      return {
        primitives: [
          {
            type: 'text',
            x,
            y: baselineY - baseFontSize * 0.06,
            text: literal,
            font: 'chordMedium',
            fontSize: fs,
            color,
            align: 'left',
          },
        ],
        width: estimateTextWidth(literal, fs, 'chordMedium'),
      };
    });
  }

  // Pure slash-only bass (e.g. W/D -> invisible root spacer + smaller subscripted /D)
  // Matches the exact slash-bass typography & vertical placement of stacked slash chords (e.g. E-/D),
  // reserving invisible root width for the "W" so `/D` clearly reads as a separate beat and never
  // merges visually with the previous chord (e.g. `E-` followed by `W/D` != `E-/D`).
  if (parts.kind === 'slash-only' && parts.bassRoot) {
    const bassRoot = parts.bassRoot;
    const bassAcc = parts.bassAccidental;
    return fitPrimitivesHorizontally(x, maxWidth, (scale) => {
      const rootFs = baseFontSize * scale;
      const invisibleRootOffset = rootFs * 0.40;
      const bassFs = rootFs * 0.56;
      const bassBaselineY = baselineY + rootFs * 0.09;
      const bDraw = drawSlashBassAt(
        bassRoot,
        bassAcc,
        x + invisibleRootOffset,
        bassBaselineY,
        bassFs,
        color,
        0.76,
      );
      return {
        primitives: bDraw.primitives,
        width: invisibleRootOffset + bDraw.width,
      };
    });
  }

  const chordType = parts.chordType ?? '';
  const extensions = parts.extensions ?? '';
  const hasBass = Boolean(parts.bassRoot);
  const hasType = chordType.length > 0;
  const hasExt = extensions.length > 0;

  // Horizontal layout builder (for simple/short chords like D, B7, E-7, A7sus, C/G)
  const buildHorizontal = (scale: number): { primitives: RenderPrimitive[]; width: number } => {
    const rootFs = baseFontSize * scale;
    const extFs = rootFs * 0.66;
    const bassFs = rootFs * 0.74;
    const primitives: RenderPrimitive[] = [];
    let cx = x;

    if (parts.root) {
      primitives.push({
        type: 'text',
        x: cx,
        y: baselineY,
        text: parts.root,
        font: 'chordMedium',
        fontSize: rootFs,
        color,
        align: 'left',
      });
      cx += estimateTextWidth(parts.root, rootFs, 'chordMedium') + rootFs * 0.02;

      if (parts.accidental === '♯') {
        const g = drawSharpGlyph(cx, baselineY - rootFs * 0.24, rootFs * 0.52, color);
        primitives.push(...g.primitives);
        cx += g.width;
      } else if (parts.accidental === '♭') {
        const g = drawFlatGlyph(cx, baselineY - rootFs * 0.2, rootFs * 0.56, color);
        primitives.push(...g.primitives);
        cx += g.width;
      }

      if (parts.extension) {
        const extDraw = renderMusicalTokens(
          parts.extension,
          cx + rootFs * 0.01,
          baselineY - rootFs * 0.02,
          extFs,
          color,
        );
        primitives.push(...extDraw.primitives);
        cx += extDraw.width + rootFs * 0.02;
      }
    }

    if (parts.bassRoot) {
      const bDraw = drawSlashBassAt(
        parts.bassRoot,
        parts.bassAccidental,
        cx + rootFs * 0.02,
        baselineY + rootFs * 0.03,
        bassFs,
        color,
      );
      primitives.push(...bDraw.primitives);
      cx += bDraw.width + rootFs * 0.02;
    }

    return { primitives, width: cx - x };
  };

  // Multi-line STACKED ENGRAVING builder:
  // Root+Acc on left; chordType (top), extensions (middle), and /bass (bottom) stacked economically!
  const buildStacked = (scale: number): { primitives: RenderPrimitive[]; width: number } => {
    const rootFs = baseFontSize * scale;
    const primitives: RenderPrimitive[] = [];
    let cx = x;

    // Slight upward nudge when bass hangs beneath the stack so everything stays inside the measure
    const rootBaseY = hasBass ? baselineY - rootFs * CHORD_STACK_METRICS.bassRootLift : baselineY;

    if (parts.root) {
      primitives.push({
        type: 'text',
        x: cx,
        y: rootBaseY,
        text: parts.root,
        font: 'chordMedium',
        fontSize: rootFs,
        color,
        align: 'left',
      });
      cx += estimateTextWidth(parts.root, rootFs, 'chordMedium') + rootFs * 0.015;

      if (parts.accidental === '♯') {
        const g = drawSharpGlyph(cx, rootBaseY - rootFs * 0.22, rootFs * 0.52, color);
        primitives.push(...g.primitives);
        cx += g.width;
      } else if (parts.accidental === '♭') {
        const g = drawFlatGlyph(cx, rootBaseY - rootFs * 0.16, rootFs * 0.56, color);
        primitives.push(...g.primitives);
        cx += g.width;
      }
    }

    const stackX = cx + rootFs * 0.03;
    let maxRightX = cx;

    if (hasType && hasExt && hasBass && parts.bassRoot) {
      // 3-tier stack: chordType (top), extensions (middle), /bass (bottom) inside root cap height
      const m3 = CHORD_STACK_METRICS.threeTier;
      const typeFs = rootFs * m3.typeFs;
      const extFs = rootFs * m3.extFs;
      const bassFs = rootFs * m3.bassFs;

      const tDraw = renderMusicalTokens(
        chordType,
        stackX,
        rootBaseY - rootFs * m3.typeYOffset,
        typeFs,
        color,
        'chordSemiBold',
        m3.minorDashDropRatio,
      );
      const eDraw = renderMusicalTokens(
        extensions,
        stackX,
        rootBaseY - rootFs * m3.extYOffset,
        extFs,
        color,
        'chordMedium',
      );
      const bX = Math.max(x + rootFs * 0.30, stackX - rootFs * 0.04);
      const bDraw = drawSlashBassAt(
        parts.bassRoot,
        parts.bassAccidental,
        bX,
        rootBaseY + rootFs * m3.bassYOffset,
        bassFs,
        color,
        m3.slashHeightRatio,
      );

      primitives.push(...tDraw.primitives, ...eDraw.primitives, ...bDraw.primitives);
      maxRightX = Math.max(maxRightX, stackX + tDraw.width, stackX + eDraw.width, bX + bDraw.width);
    } else if (hasType && hasExt) {
      // 2-tier stack: chordType on top, extensions below (e.g. Dbsus7(#11), G7(b9/13))
      const m2e = CHORD_STACK_METRICS.twoTierExt;
      const typeFs = rootFs * m2e.typeFs;
      const extFs = rootFs * m2e.extFs;

      const tDraw = renderMusicalTokens(
        chordType,
        stackX,
        rootBaseY - rootFs * m2e.typeYOffset,
        typeFs,
        color,
        'chordSemiBold',
        m2e.minorDashDropRatio,
      );
      const eDraw = renderMusicalTokens(
        extensions,
        stackX,
        rootBaseY - rootFs * m2e.extYOffset,
        extFs,
        color,
        'chordMedium',
      );
      primitives.push(...tDraw.primitives, ...eDraw.primitives);
      maxRightX = Math.max(maxRightX, stackX + tDraw.width, stackX + eDraw.width);
    } else if ((hasType || hasExt) && hasBass && parts.bassRoot) {
      // 2-tier stack: quality/ext on top, /bass below (e.g. G-6/Bb, A7sus/E, E-7/D, C(add9)/E)
      const m2b = CHORD_STACK_METRICS.twoTierBass;
      const topStr = hasType ? chordType : extensions;
      const topFs = rootFs * m2b.topFs;
      const bassFs = rootFs * m2b.bassFs;

      const tDraw = renderMusicalTokens(
        topStr,
        stackX,
        rootBaseY - rootFs * m2b.topYOffset,
        topFs,
        color,
        'chordSemiBold',
        hasType ? m2b.minorDashDropRatio : 0,
      );
      const bX = Math.max(x + rootFs * 0.30, stackX - rootFs * 0.04);
      const bDraw = drawSlashBassAt(
        parts.bassRoot,
        parts.bassAccidental,
        bX,
        rootBaseY + rootFs * m2b.bassYOffset,
        bassFs,
        color,
        m2b.slashHeightRatio,
      );
      primitives.push(...tDraw.primitives, ...bDraw.primitives);
      maxRightX = Math.max(maxRightX, stackX + tDraw.width, bX + bDraw.width);
    } else {
      return buildHorizontal(scale);
    }

    return { primitives, width: maxRightX - x };
  };

  // Decide between horizontal vs stacked layout
  const horiz = buildHorizontal(1);
  const canStack = (hasType && hasExt) || ((hasType || hasExt) && hasBass);
  const preferStack =
    canStack &&
    ((hasType && hasExt && hasBass) ||
      (hasType && hasExt) ||
      horiz.width > maxWidth * 0.88);

  if (preferStack) {
    return fitPrimitivesHorizontally(x, maxWidth, buildStacked);
  }

  return fitPrimitivesHorizontally(x, maxWidth, buildHorizontal);
}

/**
 * Splits a song's measures into visual system rows using each measure's actual
 * horizontal width (`nominalBarWidth * (measure.widthScale ?? 1)`), wrapping cleanly
 * whenever adding the next bar would exceed `gridWidth` or on section/manual breaks!
 */
function groupIntoSystems(song: SongDocument, gridWidth: number): {
  rows: SystemRow[];
  nominalBarWidth: number;
} {
  const { measures, meta } = song;
  const maxCols = Math.max(2, Math.min(12, meta.barsPerSystem || 4));
  const globalScale = Math.max(0.55, Math.min(1.8, meta.measureWidthScale ?? 1.0));
  const nominalBarWidth = (gridWidth / maxCols) * globalScale;

  const rows: SystemRow[] = [];
  let currentIndices: number[] = [];
  let currentWidths: number[] = [];
  let currentTotalW = 0;

  const flushRow = () => {
    if (currentIndices.length === 0) return;
    // If single huge bar or slight floating-point overflow exceeds gridWidth, clamp cleanly
    let widths = currentWidths;
    if (currentTotalW > gridWidth + 0.5) {
      const factor = gridWidth / currentTotalW;
      widths = currentWidths.map((w) => w * factor);
    }
    rows.push({ measureIndices: currentIndices, widths });
    currentIndices = [];
    currentWidths = [];
    currentTotalW = 0;
  };

  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    const desiredW = Math.min(
      gridWidth,
      Math.max(26, nominalBarWidth * Math.max(0.4, Math.min(4.5, m.widthScale ?? 1.0))),
    );

    const prevMeasure = i > 0 ? measures[i - 1] : undefined;
    if (
      meta.breakOnSection &&
      i > 0 &&
      m.section &&
      prevMeasure?.lineBreakAfter !== false &&
      currentIndices.length > 0
    ) {
      flushRow();
    }

    if (currentIndices.length > 0 && currentTotalW + desiredW > gridWidth + 1.5) {
      flushRow();
    }

    currentIndices.push(i);
    currentWidths.push(desiredW);
    currentTotalW += desiredW;

    if (m.lineBreakAfter === true || m.pageBreakAfter === true) {
      flushRow();
    }
  }

  flushRow();
  return { rows, nominalBarWidth };
}

/**
 * Computes the exact visual system rows rendered on the page (accounting for
 * `barsPerSystem`, global `measureWidthScale`, per-measure `widthScale`,
 * `breakOnSection`, `lineBreakAfter`, and `pageBreakAfter`).
 */
export function computeSongSystemRows(song: SongDocument): SystemRow[] {
  return groupIntoSystems(song, STANDARD_GRID_WIDTH).rows;
}

export interface VerticalCursorTarget {
  measureIndex: number;
  slotIndex: number;
  anchorX: number;
}

/**
 * Resolves the target measure and beat slot when navigating vertically (`up` / `down`)
 * across the actual visual system rows rendered on the page.
 *
 * Returns `null` when already on the first row (moving `up`) or last row (moving `down`).
 */
export function findVerticalCursorTarget(
  song: SongDocument,
  currentMeasureIndex: number,
  currentSlotIndex: number,
  dir: 'up' | 'down',
  preferredX?: number | null,
): VerticalCursorTarget | null {
  const rows = computeSongSystemRows(song);
  if (rows.length === 0) return null;

  let curRowIdx = -1;
  let curColIdx = -1;
  for (let r = 0; r < rows.length; r++) {
    const c = rows[r].measureIndices.indexOf(currentMeasureIndex);
    if (c !== -1) {
      curRowIdx = r;
      curColIdx = c;
      break;
    }
  }
  if (curRowIdx === -1) return null;

  const targetRowIdx = dir === 'down' ? curRowIdx + 1 : curRowIdx - 1;
  if (targetRowIdx < 0 || targetRowIdx >= rows.length) return null;

  // Compute current slot's horizontal center within the row (independent of barline padding)
  const curRow = rows[curRowIdx];
  let curBarX = 0;
  for (let c = 0; c < curColIdx; c++) {
    curBarX += curRow.widths[c];
  }
  const curBarW = curRow.widths[curColIdx];
  const curSlotCount = Math.max(1, song.measures[currentMeasureIndex]?.slots.length ?? 1);
  const clampedCurSlot = Math.max(0, Math.min(curSlotCount - 1, currentSlotIndex));
  const computedX = curBarX + ((clampedCurSlot + 0.5) / curSlotCount) * curBarW;
  const anchorX = preferredX ?? computedX;

  // Find the measure on the target row visually aligned with anchorX
  const targetRow = rows[targetRowIdx];
  let destColIdx = targetRow.measureIndices.length - 1;
  let destBarX = 0;
  let destBarW = targetRow.widths[destColIdx];
  let hitWithinRow = false;

  let runX = 0;
  for (let c = 0; c < targetRow.measureIndices.length; c++) {
    const w = targetRow.widths[c];
    const rightX = runX + w;
    if (anchorX <= rightX + 1e-6) {
      destColIdx = c;
      destBarX = runX;
      destBarW = w;
      hitWithinRow = true;
      break;
    }
    runX = rightX;
  }

  const destMeasureIndex = targetRow.measureIndices[destColIdx];
  const destSlotCount = Math.max(1, song.measures[destMeasureIndex]?.slots.length ?? 1);

  let destSlotIndex: number;
  if (hitWithinRow && destBarW > 0) {
    const rel = Math.max(0, Math.min(1, (anchorX - destBarX) / destBarW));
    destSlotIndex = Math.max(
      0,
      Math.min(destSlotCount - 1, Math.floor(rel * destSlotCount - 1e-6)),
    );
  } else {
    // Target row ends to the left of anchorX: land on its rightmost measure keeping beat alignment
    destSlotIndex = Math.max(0, Math.min(destSlotCount - 1, clampedCurSlot));
  }

  return {
    measureIndex: destMeasureIndex,
    slotIndex: destSlotIndex,
    anchorX,
  };
}

function drawLeftBarline(
  barline: Measure['leftBarline'],
  x: number,
  topY: number,
  bottomY: number,
  isFirstInRow: boolean,
  prevRightBarline?: Measure['rightBarline'],
): RenderPrimitive[] {
  if (barline === 'invisible') return [];
  if (barline === 'repeat-start') {
    return drawRepeatStartBarline(x, topY, bottomY, BLACK);
  }
  if (barline === 'double') {
    return [
      { type: 'line', x1: x, y1: topY, x2: x, y2: bottomY, strokeWidth: 1.35, color: BLACK },
      { type: 'line', x1: x + 3.0, y1: topY, x2: x + 3.0, y2: bottomY, strokeWidth: 1.35, color: BLACK },
    ];
  }
  if (isFirstInRow || prevRightBarline === 'invisible') {
    return [{ type: 'line', x1: x, y1: topY, x2: x, y2: bottomY, strokeWidth: 1.35, color: BLACK }];
  }
  return [];
}

function drawRightBarline(
  barline: Measure['rightBarline'],
  nextLeftBarline: Measure['leftBarline'] | undefined,
  x: number,
  topY: number,
  bottomY: number,
): RenderPrimitive[] {
  if (barline === 'invisible') return [];
  if (barline === 'repeat-end') {
    return drawRepeatEndBarline(x, topY, bottomY, BLACK);
  }
  if (barline === 'final') {
    return [
      { type: 'line', x1: x - 4.4, y1: topY, x2: x - 4.4, y2: bottomY, strokeWidth: 1.15, color: BLACK },
      { type: 'line', x1: x - 1.1, y1: topY, x2: x - 1.1, y2: bottomY, strokeWidth: 3.1, color: BLACK },
    ];
  }
  if (barline === 'double') {
    return [
      { type: 'line', x1: x - 3.0, y1: topY, x2: x - 3.0, y2: bottomY, strokeWidth: 1.35, color: BLACK },
      { type: 'line', x1: x, y1: topY, x2: x, y2: bottomY, strokeWidth: 1.35, color: BLACK },
    ];
  }
  if (nextLeftBarline === 'repeat-start' || nextLeftBarline === 'double') {
    return [];
  }
  return [{ type: 'line', x1: x, y1: topY, x2: x, y2: bottomY, strokeWidth: 1.35, color: BLACK }];
}

function formatNavMarkerLabel(
  marker: NonNullable<Measure['navMarkers']>[number],
  navRepeatCount?: number,
): string | null {
  const rep = navRepeatCount ? ` (${navRepeatCount}x)` : '';
  switch (marker) {
    case 'to-coda':
      return 'To Coda';
    case 'ds':
      return `D.S.${rep}`;
    case 'dc':
      return `D.C.${rep}`;
    case 'ds-al-coda':
      return `D.S. al Coda${rep}`;
    case 'dc-al-coda':
      return `D.C. al Coda${rep}`;
    case 'ds-al-fine':
      return `D.S. al Fine${rep}`;
    case 'dc-al-fine':
      return `D.C. al Fine${rep}`;
    case 'fine':
      return 'Fine';
    case 'end':
      return 'END';
    default:
      return null;
  }
}

function wrapTextToWidth(
  text: string,
  maxWidth: number,
  fontSize: number,
  font: FontKey,
): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  if (maxWidth <= 20 || estimateTextWidth(cleaned, fontSize, font) <= maxWidth) {
    return [cleaned];
  }
  const words = cleaned.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  const pushOversizedWord = (word: string) => {
    let chunk = '';
    for (const ch of word) {
      const next = chunk + ch;
      if (chunk && estimateTextWidth(next, fontSize, font) > maxWidth) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk = next;
      }
    }
    if (chunk) current = chunk;
  };

  for (const word of words) {
    if (!current) {
      if (estimateTextWidth(word, fontSize, font) <= maxWidth) {
        current = word;
      } else {
        pushOversizedWord(word);
      }
    } else {
      const candidate = `${current} ${word}`;
      if (estimateTextWidth(candidate, fontSize, font) <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = '';
        if (estimateTextWidth(word, fontSize, font) <= maxWidth) {
          current = word;
        } else {
          pushOversizedWord(word);
        }
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

export interface LayoutSceneOptions {
  /** Measures with index >= this value are emitted into `page.ghostPrimitives` (50% opacity) */
  ghostFromMeasureIndex?: number;
  /** Renders the entire song as a single continuous horizontal strip (for Stage "Em linha" teleprompter mode) */
  singleLineStrip?: boolean;
}

/**
 * Computes how many standard measures fill 1 complete 9:16 page for the given song's
 * barsPerSystem & measureWidthScale settings (used as initial ghost-measure canvas in sync recording).
 */
export function computeFullPageMeasureCapacity(song: SongDocument): number {
  const maxCols = Math.max(2, Math.min(12, song.meta.barsPerSystem || 4));
  const globalScale = Math.max(0.55, Math.min(1.8, song.meta.measureWidthScale ?? 1.0));
  const barsPerRow = Math.max(1, Math.floor(maxCols / globalScale));
  // Page 1 usable height: PAGE_HEIGHT(1056) - marginTop(26) - marginBottom(24) - headerHeight(~86) ≈ 920pt
  // Dense row height (>11 rows) = barHeight(40) + baseTopPad(23) = 63pt -> 14 rows fit cleanly on page 1
  const usableFirstPageH = PAGE_HEIGHT - 26 - 24 - 86;
  const denseRowHeight = 40 + 23;
  const rowsPerPage = Math.max(8, Math.floor(usableFirstPageH / denseRowHeight));
  return rowsPerPage * barsPerRow;
}

/**
 * SINGLE UNIFIED LAYOUT ENGINE
 * Generates an exact vector RenderScene in 9:16 portrait page points (594 x 1056 pt).
 * Consumed identically by SheetCanvas (SVG on screen) and pdfExporter (Vector PDF)!
 */
export function layoutSongScene(
  song: SongDocument,
  options?: LayoutSceneOptions,
): RenderScene {
  const { meta, measures } = song;
  const ghostFromIdx = options?.ghostFromMeasureIndex;
  const isSingleLineStrip = options?.singleLineStrip === true;

  const marginLeft = PAGE_MARGIN_LEFT;
  const marginRight = PAGE_MARGIN_RIGHT;
  const marginTop = 26;
  const marginBottom = 24;
  const contentWidth = PAGE_CONTENT_WIDTH;
  const gridLeft = PAGE_GRID_LEFT;
  const standardGridWidth = STANDARD_GRID_WIDTH;

  let rows: SystemRow[];
  let nominalBarWidth: number;
  let effectivePageWidth = PAGE_WIDTH;
  let gridWidth = standardGridWidth;

  if (isSingleLineStrip) {
    const maxCols = Math.max(2, Math.min(8, meta.barsPerSystem || 4));
    const globalScale = Math.max(0.55, Math.min(1.8, meta.measureWidthScale ?? 1.0));
    nominalBarWidth = (standardGridWidth / Math.min(4, maxCols)) * globalScale;
    const measureIndices: number[] = [];
    const widths: number[] = [];
    let totalW = 0;
    for (let i = 0; i < measures.length; i++) {
      const m = measures[i];
      const desiredW = Math.max(
        68,
        nominalBarWidth * Math.max(0.5, Math.min(4.5, m.widthScale ?? 1.0)),
      );
      measureIndices.push(i);
      widths.push(desiredW);
      totalW += desiredW;
    }
    rows = measureIndices.length > 0 ? [{ measureIndices, widths }] : [];
    gridWidth = Math.max(standardGridWidth, totalW);
    effectivePageWidth = Math.ceil(gridLeft + gridWidth + marginRight);
  } else {
    const grouped = groupIntoSystems(song, standardGridWidth);
    rows = grouped.rows;
    nominalBarWidth = grouped.nominalBarWidth;
  }

  // Precompute Page 0 header layout so title always has priority and long composer/arranger
  // names wrap cleanly without ever colliding with the title or the first musical system!
  const titleText = meta.title.trim() || 'Sem Título';
  let titleFontSize = 31;
  const rawTitleWidth = estimateTextWidth(titleText, titleFontSize, 'chordSemiBold');
  if (rawTitleWidth > contentWidth) {
    titleFontSize = Math.max(20, Math.floor((contentWidth / rawTitleWidth) * 31));
  }
  const titleLines = wrapTextToWidth(titleText, contentWidth, titleFontSize, 'chordSemiBold');
  const titleLineHeight = Math.round(titleFontSize * 1.12);
  const titleSingleLineW =
    titleLines.length === 1
      ? estimateTextWidth(titleLines[0], titleFontSize, 'chordSemiBold')
      : contentWidth;
  const titleFirstBaselineOffset = 25;
  const titleBottomOffset =
    titleFirstBaselineOffset + (titleLines.length - 1) * titleLineHeight;

  const subtitleParts: string[] = [];
  if (meta.genre.trim()) subtitleParts.push(meta.genre.trim());
  const effectiveBpm = getEffectiveSongBpm(song).bpm;
  if (effectiveBpm && effectiveBpm > 0) subtitleParts.push(`${effectiveBpm} bpm`);
  const subtitleText = subtitleParts.length > 0 ? `(${subtitleParts.join(' · ')})` : '';
  const subtitleWidth = subtitleText ? estimateTextWidth(subtitleText, 14, 'uiRegular') : 0;
  const subtitleBaselineOffset = titleBottomOffset + 19;
  const leftBottomOffset = subtitleText ? subtitleBaselineOffset + 6 : titleBottomOffset + 8;

  const composerText = meta.composer.trim();
  const arrangerText = meta.arranger.trim()
    ? meta.arranger.trim().toLowerCase().startsWith('arr')
      ? meta.arranger.trim()
      : `arr. ${meta.arranger.trim()}`
    : '';
  const versionText = meta.version?.trim() ?? '';

  const gapBetweenTitleAndRight = 14;
  const availNextToTitle = contentWidth - titleSingleLineW - gapBetweenTitleAndRight;
  const placeRightBesideTitle = titleLines.length === 1 && availNextToTitle >= 115;

  let rightMaxWidth: number;
  let rightStartOffset: number;
  if (placeRightBesideTitle) {
    rightMaxWidth = availNextToTitle;
    rightStartOffset = 15;
  } else {
    const availBesideSubtitle = contentWidth - subtitleWidth - 16;
    if (subtitleText && availBesideSubtitle < 150) {
      rightMaxWidth = contentWidth;
      rightStartOffset = subtitleBaselineOffset + 16;
    } else {
      rightMaxWidth = subtitleText ? availBesideSubtitle : contentWidth;
      rightStartOffset = subtitleBaselineOffset;
    }
  }

  const rightHeaderLines: Array<{
    text: string;
    font: FontKey;
    fontSize: number;
    color: string;
    yOffset: number;
  }> = [];
  let rightCursorOffset = rightStartOffset;
  if (composerText) {
    const lines = wrapTextToWidth(composerText, rightMaxWidth, 15, 'uiMedium');
    for (const line of lines) {
      rightHeaderLines.push({
        text: line,
        font: 'uiMedium',
        fontSize: 15,
        color: BLACK,
        yOffset: rightCursorOffset,
      });
      rightCursorOffset += 16.5;
    }
  }
  if (arrangerText) {
    const lines = wrapTextToWidth(arrangerText, rightMaxWidth, 13.5, 'uiRegular');
    for (const line of lines) {
      rightHeaderLines.push({
        text: line,
        font: 'uiRegular',
        fontSize: 13.5,
        color: MUTED,
        yOffset: rightCursorOffset,
      });
      rightCursorOffset += 15;
    }
  }
  if (versionText) {
    const lines = wrapTextToWidth(versionText, rightMaxWidth, 12.5, 'uiRegular');
    for (const line of lines) {
      rightHeaderLines.push({
        text: line,
        font: 'uiRegular',
        fontSize: 12.5,
        color: MUTED,
        yOffset: rightCursorOffset,
      });
      rightCursorOffset += 14;
    }
  }
  const rightBottomOffset =
    rightHeaderLines.length > 0
      ? rightHeaderLines[rightHeaderLines.length - 1].yOffset + 8
      : 0;

  const headerHeight = Math.max(64, Math.ceil(Math.max(leftBottomOffset, rightBottomOffset) + 12));
  const usableFirstPageH = PAGE_HEIGHT - marginTop - marginBottom - headerHeight;
  const usableNextPageH = PAGE_HEIGHT - marginTop - marginBottom - 26;

  // Taller iReal Pro measures with clean mobile-legible inter-row breathing room!
  // Users can add intentional vertical breathing space above any row via ↓ / ↓↓ / ↓↓↓.
  const totalRows = Math.max(1, rows.length);
  const barHeight = isSingleLineStrip ? 50 : totalRows <= 8 ? 50 : totalRows <= 11 ? 45 : 40;
  const baseTopPad = isSingleLineStrip ? 27 : totalRows <= 10 ? 27 : 23; // clean room for larger mobile-legible symbols & text
  const baseRowHeight = barHeight + baseTopPad;

  const extraSpacePt = (level: number): number => {
    if (level === 1) return 18;
    if (level === 2) return 36;
    if (level === 3) return 58;
    return 0;
  };

  const rowHasBelowContent = (row: SystemRow | undefined): boolean => {
    if (!row) return false;
    for (const mIdx of row.measureIndices) {
      const m = measures[mIdx];
      if (!m) continue;
      if (m.annotations?.some((a) => a.position === 'below' && a.text.trim().length > 0)) return true;
      if (m.rhythmAnnotations?.some((r) => r.position === 'below')) return true;
      if (
        m.navJumpPosition === 'below' &&
        m.navMarkers?.some((nm) => nm !== 'segno' && nm !== 'coda' && nm !== 'to-coda')
      ) {
        return true;
      }
    }
    return false;
  };

  const rowExtraAbove = (row: SystemRow, prevRow?: SystemRow): number => {
    let maxLvl = 0;
    let hasOssia = false;
    let hasAboveTextOrForm = false;
    let maxOssiaNoteOffset = 0;

    for (const mIdx of row.measureIndices) {
      const m = measures[mIdx];
      if (!m) continue;
      const lvl = m.spaceAbove ?? 0;
      if (lvl > maxLvl) maxLvl = lvl;

      if (m.ossia) {
        hasOssia = true;
        if (m.ossia.octaveShift === 1) hasAboveTextOrForm = true;
        for (const ev of m.ossia.events ?? []) {
          if (ev.isRest) continue;
          for (const p of ev.pitches) {
            const off = pitchToStaffOffset(p, m.ossia.clef);
            if (off > maxOssiaNoteOffset) maxOssiaNoteOffset = off;
          }
        }
      }

      if (m.section) hasAboveTextOrForm = true;
      if (m.volta || (m.voltas && m.voltas.length > 0)) hasAboveTextOrForm = true;
      if (m.rightBarline === 'repeat-end' && (m.repeatCount ?? 0) > 2) hasAboveTextOrForm = true;
      if (m.annotations?.some((a) => a.position !== 'below' && a.text.trim().length > 0)) {
        hasAboveTextOrForm = true;
      }
      if (m.rhythmAnnotations?.some((r) => r.position !== 'below')) {
        hasAboveTextOrForm = true;
      }
      if (m.slots.some((s) => Boolean(s.secondaryChord?.trim()))) {
        hasAboveTextOrForm = true;
      }
      if (m.navMarkers && m.navMarkers.length > 0) {
        const hasAboveNav = m.navMarkers.some(
          (nm) =>
            nm === 'segno' ||
            nm === 'coda' ||
            nm === 'to-coda' ||
            (m.navJumpPosition ?? 'above') !== 'below',
        );
        if (hasAboveNav) hasAboveTextOrForm = true;
      }
    }

    let ossiaExtra = 0;
    if (hasOssia) {
      if (hasAboveTextOrForm) {
        ossiaExtra = OSSIA_BAND_HEIGHT;
      } else {
        // Clean ossia row (no above-staff text, form badge, volta, or nav symbols):
        // reuse `baseTopPad` instead of stacking the full OSSIA_BAND_HEIGHT on top of it!
        const ledgerPad = maxOssiaNoteOffset > 10 ? Math.min(14, (maxOssiaNoteOffset - 10) * 2.1) : 0;
        const prevBelowPad = rowHasBelowContent(prevRow) ? 11 : 0;
        const desiredTotalAboveBar = OSSIA_BAND_HEIGHT + 4.5 + ledgerPad + prevBelowPad;
        ossiaExtra = Math.max(0, desiredTotalAboveBar - baseTopPad);
      }
    }

    return extraSpacePt(maxLvl) + ossiaExtra;
  };

  const songKeyLabel = getSongWrittenKey(song).label;

  const pagedRows: Array<Array<{ row: SystemRow; extraAbove: number }>> = [];
  if (isSingleLineStrip) {
    pagedRows.push(rows.map((row) => ({ row, extraAbove: rowExtraAbove(row, undefined) })));
  } else {
    let currPageRows: Array<{ row: SystemRow; extraAbove: number }> = [];
    let accH = 0;

    for (let rowIdx = 0; rowIdx < rows.length; rowIdx += 1) {
      const row = rows[rowIdx];
      const limit = pagedRows.length === 0 ? usableFirstPageH : usableNextPageH;
      const prevRowOnPage =
        currPageRows.length > 0 ? currPageRows[currPageRows.length - 1].row : undefined;
      const extraAbove = rowExtraAbove(row, prevRowOnPage);
      const neededH = baseRowHeight + extraAbove;
      if (currPageRows.length > 0 && accH + neededH > limit) {
        pagedRows.push(currPageRows);
        currPageRows = [];
        accH = 0;
        const firstOnNewPageExtra = rowExtraAbove(row, undefined);
        currPageRows.push({ row, extraAbove: firstOnNewPageExtra });
        accH += baseRowHeight + firstOnNewPageExtra;
        continue;
      }
      currPageRows.push({ row, extraAbove });
      accH += neededH;

      const lastMeasureInRow = measures[row.measureIndices[row.measureIndices.length - 1]];
      if (lastMeasureInRow?.pageBreakAfter === true && rowIdx < rows.length - 1) {
        pagedRows.push(currPageRows);
        currPageRows = [];
        accH = 0;
      }
    }
    if (currPageRows.length > 0 || pagedRows.length === 0) {
      pagedRows.push(currPageRows);
    }
  }

  const pages: RenderPage[] = [];
  let carryRowRhythmTies: Array<{ position: 'above' | 'below'; rStack: number }> = [];
  let carryRowOssiaTie: StaffTrailingTie | null = null;

  pagedRows.forEach((pageRows, pageIndex) => {
    const primitives: RenderPrimitive[] = [];
    const ghostPrimitives: RenderPrimitive[] = [];
    const measureBoxes: MeasureHitBox[] = [];
    const formHighlights: FormHighlightBox[] = [];
    const addFormHighlight = (
      x: number,
      y: number,
      width: number,
      height: number,
      kind: FormHighlightBox['kind'],
      category: FormHighlightBox['category'],
      seedBase: number,
    ) => {
      if (width <= 0 || height <= 0) return;
      const seed =
        ((pageIndex + 1) * 73856093) ^
        (Math.round(x * 10) * 19349663) ^
        (Math.round(y * 10) * 83492791) ^
        (seedBase * 2654435761);
      formHighlights.push({ x, y, width, height, kind, category, seed: seed >>> 0 });
    };

    primitives.push({
      type: 'rect',
      x: 0,
      y: 0,
      width: effectivePageWidth,
      height: PAGE_HEIGHT,
      fill: '#ffffff',
    });

    let cursorY = isSingleLineStrip ? 14 : marginTop;

    if (pageIndex === 0) {
      if (!isSingleLineStrip) {
        titleLines.forEach((line, lIdx) => {
          primitives.push({
            type: 'text',
            x: marginLeft,
            y: cursorY + titleFirstBaselineOffset + lIdx * titleLineHeight,
            text: line,
            font: 'chordSemiBold',
            fontSize: titleFontSize,
            color: BLACK,
            align: 'left',
          });
        });

        if (subtitleText) {
          primitives.push({
            type: 'text',
            x: marginLeft + 1,
            y: cursorY + subtitleBaselineOffset,
            text: subtitleText,
            font: 'uiRegular',
            fontSize: 14,
            color: MUTED,
            align: 'left',
          });
        }

        const rightEdge = PAGE_WIDTH - marginRight;
        for (const rLine of rightHeaderLines) {
          primitives.push({
            type: 'text',
            x: rightEdge,
            y: cursorY + rLine.yOffset,
            text: rLine.text,
            font: rLine.font,
            fontSize: rLine.fontSize,
            color: rLine.color,
            align: 'right',
          });
        }

        cursorY += headerHeight;
      }
    } else {
      primitives.push({
        type: 'text',
        x: marginLeft,
        y: cursorY + 12,
        text: `${meta.title || 'Sem Título'} — pág. ${pageIndex + 1}`,
        font: 'uiRegular',
        fontSize: 9.5,
        color: MUTED,
        align: 'left',
      });
      cursorY += 22;
    }

    pageRows.forEach(({ row, extraAbove }, localRowIdx) => {
      cursorY += extraAbove;
      const systemTopY = cursorY;
      const barTopY = systemTopY + baseTopPad;
      const barBottomY = barTopY + barHeight;
      const chordBaselineY = barBottomY - barHeight * 0.16;

      if (pageIndex === 0 && localRowIdx === 0) {
        const tsX = gridLeft - 9.5;
        const firstTs = measures[row.measureIndices[0]]?.timeSignature ?? meta.timeSignature;
        const tsSize = barHeight * 0.54;
        primitives.push(
          {
            type: 'text',
            x: tsX,
            y: barTopY + tsSize * 0.80,
            text: String(firstTs.beats),
            font: 'chordSemiBold',
            fontSize: tsSize,
            color: BLACK,
            align: 'center',
          },
          {
            type: 'text',
            x: tsX,
            y: barBottomY - 1,
            text: String(firstTs.beatType),
            font: 'chordSemiBold',
            fontSize: tsSize,
            color: BLACK,
            align: 'center',
          },
        );
      }

      const rowPrimitivesStartIdx = primitives.length;
      const rowVoltaSpans: Array<{ volta: number; label?: string; x1: number; x2: number }> = [];
      const rowRhythmEntries: Array<{
        colIdx: number;
        mIdx: number;
        position: 'above' | 'below';
        rStack: number;
        barRightX: number;
        startsAtBeatOne: boolean;
        box: RenderedRhythmBox;
      }> = [];
      const rowVoltaObstacles: Array<{ x1: number; x2: number; y1: number; y2: number }> = [];
      const rowAboveFixedObstacles: Array<{
        x1: number;
        x2: number;
        y1: number;
        y2: number;
        isSecondary?: boolean;
        isOssia?: boolean;
      }> = [];
      const rowOssiaEntries: Array<{
        colIdx: number;
        mIdx: number;
        barRightX: number;
        res: RenderedOssiaResult;
      }> = [];
      const deferredAboveAnns: Array<{
        ann: NonNullable<Measure['annotations']>[number];
        m: Measure;
        mIdx: number;
        barRightX: number;
        innerX: number;
        innerW: number;
        slotCount: number;
        aboveSymbolClearX: number;
        hasSecChords: boolean;
        stackIdx: number;
        annBoxes: AnnotationHitBox[];
      }> = [];
      let activeVolta: number | undefined;
      let activeVoltaLabel: string | undefined;
      let voltaStartX = 0;

      const flushVolta = (endX: number) => {
        if (activeVolta === undefined) return;
        rowVoltaSpans.push({
          volta: activeVolta,
          label: activeVoltaLabel,
          x1: voltaStartX,
          x2: endX,
        });
        activeVolta = undefined;
        activeVoltaLabel = undefined;
      };

      let runningX = gridLeft;
      const gridRight = gridLeft + gridWidth;

      row.measureIndices.forEach((mIdx, colIdx) => {
        const isGhostMeasure = ghostFromIdx !== undefined && mIdx >= ghostFromIdx;
        const measurePrimStart = primitives.length;
        const m = measures[mIdx];
        const barWidth = row.widths[colIdx];
        const nextMIdx =
          colIdx + 1 < row.measureIndices.length ? row.measureIndices[colIdx + 1] : null;
        const nextM = nextMIdx !== null ? measures[nextMIdx] : undefined;
        const prevM = colIdx > 0 ? measures[row.measureIndices[colIdx - 1]] : undefined;

        const barX = runningX;
        const barRightX = barX + barWidth;
        runningX = barRightX;

        const mVoltas = getMeasureVoltas(m);
        const hasVolta = mVoltas.length > 0;
        const mVoltaLabel = hasVolta ? formatVoltaLabel(mVoltas, m.voltaLabel) : undefined;
        const sectionBadgeW = m.section ? (m.section.length > 1 ? 23 : 18) : 0;
        const voltaOriginX = m.section ? barX + sectionBadgeW + 3.5 : barX;

        if (hasVolta) {
          if (activeVolta !== mVoltas[0] || activeVoltaLabel !== mVoltaLabel) {
            flushVolta(barX);
            activeVolta = mVoltas[0];
            activeVoltaLabel = mVoltaLabel;
            voltaStartX = voltaOriginX;
          }
        } else if (activeVolta !== undefined) {
          if (
            m.section ||
            m.leftBarline === 'repeat-start' ||
            (m.leftBarline === 'invisible' && m.rightBarline === 'invisible')
          ) {
            flushVolta(barX);
          }
        }

        primitives.push(
          ...drawLeftBarline(
            m.leftBarline,
            barX,
            barTopY,
            barBottomY,
            colIdx === 0,
            prevM?.rightBarline,
          ),
        );

        if (m.leftBarline === 'repeat-start') {
          addFormHighlight(barX - 1.5, barTopY - 1, 13.5, barBottomY - barTopY + 2, 'barline', 'repeats', mIdx * 17 + 1);
        }

        primitives.push(
          ...drawRightBarline(m.rightBarline, nextM?.leftBarline, barRightX, barTopY, barBottomY),
        );

        if (m.rightBarline === 'repeat-end') {
          addFormHighlight(barRightX - 12, barTopY - 1, 13.5, barBottomY - barTopY + 2, 'barline', 'repeats', mIdx * 17 + 2);
        }

        const hasRepeatTextAnn = Boolean(
          m.rightBarline === 'repeat-end' &&
            m.annotations?.some((a) => parseRepeatCountText(a.text) !== null),
        );
        const hasNavJumpTextAnn = Boolean(
          m.annotations?.some((a) => parseNavJumpText(a.text) !== null),
        );

        const padLeftBase =
          m.leftBarline === 'repeat-start' ? 11.5 : m.leftBarline === 'double' ? 6.5 : 4.5;
        const padRight =
          m.rightBarline === 'repeat-end' ? 11.5 : m.rightBarline === 'final' ? 7.5 : 4.0;

        // Render Occasional Musical Staff (Ossia) directly above barTopY FIRST so every other
        // above-measure symbol (section badge, voltas, Segno/Coda, texts, 3x) clears it cleanly!
        let ossiaRes: RenderedOssiaResult | undefined;
        let ossiaBox: OssiaHitBox | undefined;
        if (m.ossia) {
          const prevKeySig = prevM?.ossia
            ? resolveOssiaKeySignature(prevM.ossia, songKeyLabel).keyLabel
            : null;
          const currKeySig = resolveOssiaKeySignature(m.ossia, songKeyLabel).keyLabel;
          const prevKeyMode = prevM?.ossia?.keySignatureMode ?? null;
          const isPassageStart =
            colIdx === 0 ||
            !prevM?.ossia ||
            prevM.ossia.clef !== m.ossia.clef ||
            prevKeyMode !== m.ossia.keySignatureMode ||
            prevKeySig !== currKeySig;
          const hasRightOssiaNeighbor = Boolean(nextM?.ossia);
          const nextMeasureGlobal = measures[mIdx + 1];
          const isPassageEnd = !nextMeasureGlobal?.ossia;
          const effTsOssia = getEffectiveTimeSignature(measures, song.meta.timeSignature, mIdx);
          const preInnerX = barX + padLeftBase;
          const preInnerW = Math.max(12, barWidth - padLeftBase - padRight);
          // Allow overhang into left page margin (down to x=6) or over the empty top-right of previous bar
          const minLeftX = colIdx === 0 ? 6 : Math.max(gridLeft, barX - 58);

          ossiaRes = renderOssiaMeasurePrimitives(
            {
              ossia: m.ossia,
              measureIndex: mIdx,
              barX,
              barRightX,
              innerX: preInnerX,
              innerW: preInnerW,
              barTopY,
              timeSignature: effTsOssia,
              songKeyLabel,
              isPassageStart,
              isPassageEnd,
              hasRightOssiaNeighbor,
              minLeftX,
            },
            primitives,
          );
          ossiaBox = ossiaRes.hitBox;
          rowOssiaEntries.push({ colIdx, mIdx, barRightX, res: ossiaRes });

          const ossiaObstacle = {
            x1: ossiaRes.leftX,
            x2: ossiaRes.rightX,
            y1: ossiaRes.topY,
            y2: ossiaRes.bottomY,
            isOssia: true,
          };
          rowVoltaObstacles.push(ossiaObstacle);
          rowAboveFixedObstacles.push(ossiaObstacle);
        }

        const aboveTopY = m.ossia ? barTopY - OSSIA_BAND_HEIGHT + 2 : barTopY;

        if (m.rightBarline === 'repeat-end' && m.repeatCount && m.repeatCount > 2 && !hasRepeatTextAnn) {
          const repLabel = `${m.repeatCount}x`;
          const repFs = 16.5;
          const repW = estimateTextWidth(repLabel, repFs, 'uiSemiBold');
          const repRightX = barRightX - REPEAT_COUNT_RIGHT_INSET;
          const repY = m.ossia ? aboveTopY - 2.0 : barTopY + REPEAT_COUNT_ABOVE_Y_OFFSET;
          const repBox = {
            x1: repRightX - repW,
            x2: repRightX,
            y1: repY - repFs * 0.72,
            y2: repY + 1.5,
          };
          rowVoltaObstacles.push(repBox);
          rowAboveFixedObstacles.push(repBox);
          addFormHighlight(
            repBox.x1,
            repY - repFs * 0.85,
            repW,
            repFs * 0.98,
            'text',
            'voltasAndCounts',
            mIdx * 17 + 3,
          );
          primitives.push(
            {
              type: 'text',
              x: repRightX,
              y: repY,
              text: repLabel,
              font: 'uiSemiBold',
              fontSize: repFs,
              color: BLACK,
              align: 'right',
            },
          );
        }

        // Track right edge of left-side above-staff symbols (section badge, volta label, Segno/Coda)
        // so above-staff text stays on the exact same baseline and shifts cleanly to the right!
        let aboveSymbolClearX = barX;
        const voltaLabelW = hasVolta ? estimateTextWidth(mVoltaLabel ?? '', 13, 'uiSemiBold') : 0;
        if (hasVolta) {
          aboveSymbolClearX = Math.max(aboveSymbolClearX, voltaOriginX + 5.5 + voltaLabelW + 4.5);
        }

        if (m.section) {
          const badgeText = m.section;
          const badgeW = badgeText.length > 1 ? 23 : 18;
          const badgeH = 18;
          let bx = barX - 1;
          let by = barTopY - badgeH - (m.leftBarline === 'repeat-start' ? 5.5 : 3.5);
          if (m.ossia && ossiaRes) {
            if (colIdx === 0 && ossiaRes.leftX - 4 - badgeW >= 6) {
              // Sit neatly to the left of the clef on the staff line (matching reference chart!)
              bx = ossiaRes.leftX - badgeW - 4;
              by = barTopY - OSSIA_BOTTOM_CLEARANCE - OSSIA_STAFF_HEIGHT - 0.5;
            } else {
              // Lift cleanly above the staff band when margin is occupied by a long key signature or mid-row
              bx = barX - 1;
              by = aboveTopY - badgeH - 2;
              aboveSymbolClearX = Math.max(aboveSymbolClearX, bx + badgeW + 4.5);
            }
          } else {
            aboveSymbolClearX = Math.max(aboveSymbolClearX, bx + badgeW + 4.5);
          }
          const secBadgeBox = { x1: bx, x2: bx + badgeW, y1: by, y2: by + badgeH };
          rowVoltaObstacles.push(secBadgeBox);
          rowAboveFixedObstacles.push(secBadgeBox);
          primitives.push(
            { type: 'rect', x: bx, y: by, width: badgeW, height: badgeH, fill: BLACK, rx: 2 },
            {
              type: 'text',
              x: bx + badgeW / 2,
              y: by + badgeH - 3.6,
              text: badgeText,
              font: 'chordBold',
              fontSize: 14.5,
              color: '#ffffff',
              align: 'center',
            },
          );
        }

        // Pre-detect secondary chords so right-aligned nav markers (To Coda, D.C. al Fine) avoid colliding with them
        const filledSecondary = m.slots
          .map((slot, sIdx) => ({ slot, sIdx }))
          .filter(({ slot }) => Boolean(slot.secondaryChord?.trim()));
        const hasSecChords = filledSecondary.length > 0;
        const secFontSizeEst = Math.min(20.5, barHeight * 0.46);
        let secMaxRightX = barX;
        if (hasSecChords) {
          const prePadL =
            m.leftBarline === 'repeat-start' ? 11.5 : m.leftBarline === 'double' ? 6.5 : 4.5;
          const prePadR =
            m.rightBarline === 'repeat-end' ? 11.5 : m.rightBarline === 'final' ? 7.5 : 4.0;
          const preInnerW = Math.max(12, barWidth - prePadL - prePadR);
          const preSlotCount = Math.max(1, m.slots.length);
          const preSlotW = preInnerW / preSlotCount;
          for (const { slot, sIdx } of filledSecondary) {
            const rawX = barX + prePadL + sIdx * preSlotW + 0.5;
            const estW = Math.max(
              14,
              estimateTextWidth(slot.secondaryChord!, secFontSizeEst * 0.85, 'chordSemiBold'),
            );
            secMaxRightX = Math.max(secMaxRightX, Math.max(rawX, aboveSymbolClearX) + estW);
          }
        }

        let navJumpBox: NavJumpHitBox | undefined;
        if (m.navMarkers && m.navMarkers.length > 0) {
          let labelRightX = barRightX - 2;
          let belowRightX = barRightX - 2;
          const hasVoltaAtStart = hasVolta;
          let leftMarkerX = m.section ? barX + 29 : barX + 9;
          if (hasVoltaAtStart) {
            leftMarkerX = Math.max(leftMarkerX, voltaOriginX + 5.5 + voltaLabelW + 10);
          }
          const jumpPos = m.navJumpPosition ?? 'above';
          for (const marker of m.navMarkers) {
            if (marker === 'segno') {
              const segnoBox = {
                x1: leftMarkerX - 8,
                x2: leftMarkerX + 8,
                y1: aboveTopY - 23,
                y2: aboveTopY - 4,
              };
              rowVoltaObstacles.push(segnoBox);
              rowAboveFixedObstacles.push(segnoBox);
              addFormHighlight(
                segnoBox.x1,
                segnoBox.y1 + 1,
                segnoBox.x2 - segnoBox.x1,
                segnoBox.y2 - segnoBox.y1 - 2,
                'symbol',
                'nav',
                mIdx * 17 + 4,
              );
              primitives.push(...drawSegnoGlyph(leftMarkerX, aboveTopY - 13.5, 18.5, BLACK));
              aboveSymbolClearX = Math.max(aboveSymbolClearX, leftMarkerX + 13.5);
            } else if (marker === 'coda') {
              const codaBox = {
                x1: leftMarkerX - 9,
                x2: leftMarkerX + 9,
                y1: aboveTopY - 23,
                y2: aboveTopY - 4,
              };
              rowVoltaObstacles.push(codaBox);
              rowAboveFixedObstacles.push(codaBox);
              addFormHighlight(
                codaBox.x1,
                codaBox.y1 + 1,
                codaBox.x2 - codaBox.x1,
                codaBox.y2 - codaBox.y1 - 2,
                'symbol',
                'nav',
                mIdx * 17 + 5,
              );
              primitives.push(...drawCodaGlyph(leftMarkerX, aboveTopY - 13.5, 18.5, BLACK));
              aboveSymbolClearX = Math.max(aboveSymbolClearX, leftMarkerX + 14.5);
            } else {
              const label = formatNavMarkerLabel(marker, m.navRepeatCount);
              if (label) {
                const isJumpMarker =
                  marker === 'ds' ||
                  marker === 'dc' ||
                  marker === 'ds-al-coda' ||
                  marker === 'dc-al-coda' ||
                  marker === 'ds-al-fine' ||
                  marker === 'dc-al-fine';
                if (isJumpMarker && hasNavJumpTextAnn) {
                  continue;
                }
                const placeBelow = isJumpMarker && jumpPos === 'below';
                const markerFont: FontKey = isJumpMarker ? 'uiSemiBold' : 'chordSemiBold';
                const baseMarkerFontSize = isJumpMarker ? 16.5 : 13.5;
                const baseTextW = estimateTextWidth(label, baseMarkerFontSize, markerFont);

                if (placeBelow) {
                  const textY = barBottomY + 17.5;
                  addFormHighlight(
                    belowRightX - baseTextW,
                    textY - baseMarkerFontSize * 0.85,
                    baseTextW,
                    baseMarkerFontSize * 0.98,
                    'text',
                    'nav',
                    mIdx * 17 + 6,
                  );
                  primitives.push({
                    type: 'text',
                    x: belowRightX,
                    y: textY,
                    text: label,
                    font: markerFont,
                    fontSize: baseMarkerFontSize,
                    color: BLACK,
                    align: 'right',
                  });
                  navJumpBox = {
                    measureIndex: mIdx,
                    x: belowRightX - baseTextW - 2,
                    y: textY - 15,
                    width: baseTextW + 4,
                    height: 18,
                    position: 'below',
                    label,
                  };
                  belowRightX -= baseTextW + 6;
                } else {
                  const baseGlyphW = marker === 'to-coda' ? 16 : 0;
                  const baseLeftEdge = labelRightX - baseGlyphW - baseTextW;
                  const voltaTightClearX = hasVoltaAtStart ? barX + 17 : aboveSymbolClearX;
                  const collidesWithSec = hasSecChords && baseLeftEdge < secMaxRightX + 2;
                  const collidesWithVolta = hasVoltaAtStart && baseLeftEdge < voltaTightClearX + 1;
                  const collidesWithLeftOrSec = collidesWithSec || collidesWithVolta;

                  // Try compact sizing first on the EXACT staff-text baseline (barTopY - 3.0) so To Coda
                  // stays snugly anchored to its own measure instead of floating toward the row above!
                  const compactFontSize = isJumpMarker ? 13.5 : 10.8;
                  const compactTextW = estimateTextWidth(label, compactFontSize, markerFont);
                  const compactGlyphSize = marker === 'to-coda' ? 11.2 : 0;
                  const compactGlyphW = marker === 'to-coda' ? 13.5 : 0;
                  const compactLeftEdge = labelRightX - compactGlyphW - compactTextW;
                  const compactFitsOnBaseline =
                    marker === 'to-coda' &&
                    (!hasSecChords || compactLeftEdge >= secMaxRightX + 1.5) &&
                    (!hasVoltaAtStart || compactLeftEdge >= voltaTightClearX + 1);

                  const shouldLift = collidesWithLeftOrSec && !compactFitsOnBaseline;
                  const markerFontSize = collidesWithLeftOrSec ? compactFontSize : baseMarkerFontSize;
                  const textW = collidesWithLeftOrSec ? compactTextW : baseTextW;
                  const glyphSize =
                    marker === 'to-coda' ? (collidesWithLeftOrSec ? compactGlyphSize : 13.2) : 0;
                  const glyphW =
                    marker === 'to-coda' ? (collidesWithLeftOrSec ? compactGlyphW : 16) : 0;
                  const rightEdgeBox = labelRightX;
                  const leftEdgeBox = labelRightX - glyphW - textW;
                  const textY = shouldLift
                    ? isJumpMarker
                      ? aboveTopY - 18.5
                      : aboveTopY - 16.2
                    : aboveTopY - 3.0;
                  const markerBox = {
                    x1: leftEdgeBox,
                    x2: rightEdgeBox,
                    y1: textY - markerFontSize * 0.95,
                    y2: textY + 2,
                  };
                  rowVoltaObstacles.push(markerBox);
                  rowAboveFixedObstacles.push(markerBox);
                  addFormHighlight(
                    markerBox.x1,
                    markerBox.y1 + 1.5,
                    markerBox.x2 - markerBox.x1,
                    markerBox.y2 - markerBox.y1 - 2.0,
                    'text',
                    'nav',
                    mIdx * 17 + 7,
                  );
                  if (marker === 'to-coda') {
                    const glyphY = textY - glyphSize * 0.36;
                    primitives.push(
                      ...drawCodaGlyph(labelRightX - glyphSize * 0.55, glyphY, glyphSize, BLACK),
                    );
                    labelRightX -= glyphW;
                  }
                  primitives.push({
                    type: 'text',
                    x: labelRightX,
                    y: textY,
                    text: label,
                    font: markerFont,
                    fontSize: markerFontSize,
                    color: BLACK,
                    align: 'right',
                  });
                  if (isJumpMarker) {
                    navJumpBox = {
                      measureIndex: mIdx,
                      x: labelRightX - textW - 2,
                      y: textY - 15,
                      width: textW + 4,
                      height: 18,
                      position: 'above',
                      label,
                    };
                  }
                  labelRightX -= textW + 6;
                }
              }
            }
          }
        }

        // Mid-song Time Signature change rendering (1:1 identical on Screen SVG & Vector PDF!)
        let midRowTsExtraPad = 0;
        const hasMidSongTs = m.timeSignature !== undefined && !(pageIndex === 0 && localRowIdx === 0 && colIdx === 0);
        if (hasMidSongTs && m.timeSignature) {
          const tsSize = barHeight * 0.50;
          if (colIdx === 0) {
            // Start of a new system row -> draw stacked time signature cleanly to the left of the barline!
            const tsX = gridLeft - 9.5;
            primitives.push(
              {
                type: 'text',
                x: tsX,
                y: barTopY + tsSize * 0.84,
                text: String(m.timeSignature.beats),
                font: 'chordSemiBold',
                fontSize: tsSize,
                color: BLACK,
                align: 'center',
              },
              {
                type: 'text',
                x: tsX,
                y: barBottomY - 1.5,
                text: String(m.timeSignature.beatType),
                font: 'chordSemiBold',
                fontSize: tsSize,
                color: BLACK,
                align: 'center',
              },
            );
          } else {
            // Mid-row change -> draw stacked time signature right after the left barline, pushing chord right!
            const tsX = barX + padLeftBase + 6.5;
            midRowTsExtraPad = m.timeSignature.beats >= 10 || m.timeSignature.beatType >= 10 ? 20 : 16.5;
            primitives.push(
              {
                type: 'text',
                x: tsX,
                y: barTopY + tsSize * 0.84,
                text: String(m.timeSignature.beats),
                font: 'chordSemiBold',
                fontSize: tsSize,
                color: BLACK,
                align: 'center',
              },
              {
                type: 'text',
                x: tsX,
                y: barBottomY - 1.5,
                text: String(m.timeSignature.beatType),
                font: 'chordSemiBold',
                fontSize: tsSize,
                color: BLACK,
                align: 'center',
              },
            );
          }
        }

        const padLeft = padLeftBase + midRowTsExtraPad;
        const innerX = barX + padLeft;
        const innerW = Math.max(12, barWidth - padLeft - padRight);

        const slotCount = Math.max(1, m.slots.length);
        const slotW = innerW / slotCount;
        const slotBoxes: SlotHitBox[] = m.slots.map((slot, sIdx) => ({
          measureIndex: mIdx,
          slotIndex: sIdx,
          beat: slot.beat,
          x: innerX + sIdx * slotW,
          y: barTopY,
          width: slotW,
          height: barHeight,
        }));

        const isSecondHalfOfTwoBar = prevM?.repeatSymbol === 'two-bar';

        if (m.repeatSymbol === 'one-bar') {
          primitives.push(
            ...drawOneBarRepeat(barX + barWidth / 2, barTopY + barHeight / 2, barHeight * 0.72, BLACK),
          );
        } else if (m.repeatSymbol === 'two-bar') {
          const symX = nextM !== undefined ? barRightX : barX + barWidth / 2;
          primitives.push(
            ...drawTwoBarRepeat(symX, barTopY + barHeight / 2, barHeight * 0.76, BLACK),
          );
        } else if (!isSecondHalfOfTwoBar) {
          const filledSlots = m.slots
            .map((slot, sIdx) => ({ slot, sIdx }))
            .filter(({ slot }) => slot.rawText.trim().length > 0);

          const isNarrowBar = barWidth < 74;
          // Size chords based on actual available horizontal room per chord rather than blindly
          // penalizing 3+/5+ chord counts — so stretching a measure wider (or placing 1-2 wide
          // measures on a row) lets all chords grow smoothly up to full typography height!
          const filledCount = Math.max(1, filledSlots.length);
          const avgChordW = innerW / filledCount;
          const spaceRatio = avgChordW / Math.max(1, barHeight);
          const baseChordSize =
            filledCount <= 1
              ? barHeight * (isNarrowBar ? 0.94 : 0.98)
              : spaceRatio >= 0.85
                ? barHeight * (isNarrowBar ? 0.92 : 0.96)
                : spaceRatio >= 0.58
                  ? barHeight * (0.86 + ((spaceRatio - 0.58) / 0.27) * (isNarrowBar ? 0.06 : 0.10))
                  : barHeight * Math.max(0.74, 0.74 + (spaceRatio / 0.58) * 0.12);

          for (let fIdx = 0; fIdx < filledSlots.length; fIdx++) {
            const { slot, sIdx } = filledSlots[fIdx];
            const nextFilledIdx =
              fIdx + 1 < filledSlots.length ? filledSlots[fIdx + 1].sIdx : slotCount;
            const availableSlots = Math.max(1, nextFilledIdx - sIdx);
            const maxChordW = availableSlots * slotW - 2;
            const chordX = innerX + sIdx * slotW + 0.5;
            // Relax iReal `slot.small` reduction smoothly as available slot width grows
            const smallFactor = slot.small
              ? Math.min(1.0, Math.max(0.78, 0.78 + ((maxChordW / Math.max(1, barHeight) - 0.42) / 0.40) * 0.22))
              : 1.0;
            const chordFs = baseChordSize * smallFactor;

            const parts = formatChordForRender(slot.rawText, meta.chordStyle);
            primitives.push(...renderChordAt(parts, chordX, chordBaselineY, chordFs, maxChordW, BLACK));

            const cueCx = chordX + Math.min(maxChordW * 0.35, 14);
            if (slot.fermata) {
              primitives.push(...drawFermataGlyph(cueCx, barTopY - 4, 16, BLACK));
            }
            if (slot.diamond) {
              primitives.push(...drawDiamondGlyph(cueCx, barTopY - 8.5, 12.5, BLACK));
            }
            if (slot.breakHit) {
              primitives.push(...drawBreakHitArrows(cueCx, barTopY - 14, slot.breakHit, 13, BLACK));
            }
          }
        }

        // iReal Pro Alternate / Secondary Chords rendered in smaller chord typography right ABOVE the measure!
        if (filledSecondary.length > 0) {
          const secBaselineY = barTopY - 3.0;
          const secFontSize = Math.min(20.5, barHeight * 0.46);
          for (let fIdx = 0; fIdx < filledSecondary.length; fIdx++) {
            const { slot, sIdx } = filledSecondary[fIdx];
            const nextFilledIdx =
              fIdx + 1 < filledSecondary.length ? filledSecondary[fIdx + 1].sIdx : slotCount;
            const availableSlots = Math.max(1, nextFilledIdx - sIdx);
            const rawSecX = innerX + sIdx * slotW + 0.5;
            const secX = Math.max(rawSecX, aboveSymbolClearX);
            const maxSecW = Math.max(14, availableSlots * slotW - (secX - rawSecX) - 2);
            const secParts = formatChordForRender(slot.secondaryChord!, meta.chordStyle);
            const secEstW = Math.min(
              maxSecW,
              Math.max(12, estimateTextWidth(slot.secondaryChord!, secFontSize * 0.85, 'chordSemiBold')),
            );
            const secBox = {
              x1: secX,
              x2: secX + secEstW,
              y1: secBaselineY - secFontSize * 0.85,
              y2: secBaselineY + 1,
              isSecondary: true,
            };
            rowVoltaObstacles.push(secBox);
            rowAboveFixedObstacles.push(secBox);
            primitives.push(
              ...renderChordAt(secParts, secX, secBaselineY, secFontSize, maxSecW, BLACK),
            );
          }
        }

        // Free-form text annotations (Ctrl+T inline on-sheet!)
        // Above-staff annotations are deferred until after all bars' fixed badges/markers/secondary chords
        // on the row are laid out so wide text cleanly dodges neighboring bars' symbols & secondary chords!
        const annBoxes: AnnotationHitBox[] = [];
        let aboveAnnCount = 0;
        let aboveRepeatAnnCount = 0;
        let belowAnnCount = 0;
        if (m.annotations && m.annotations.length > 0) {
          const baseAnnFontSize = 16.5;
          const belowRegularAnns: NonNullable<Measure['annotations']> = [];
          const belowRepeatAnns: NonNullable<Measure['annotations']> = [];

          m.annotations.forEach((ann) => {
            const isBelow = ann.position === 'below';
            const isRepeatCountAnn =
              m.rightBarline === 'repeat-end' &&
              parseNavJumpText(ann.text) === null &&
              parseRepeatCountText(ann.text) !== null;
            if (!isBelow) {
              deferredAboveAnns.push({
                ann,
                m,
                mIdx,
                barRightX,
                innerX,
                innerW,
                slotCount,
                aboveSymbolClearX,
                hasSecChords,
                stackIdx: isRepeatCountAnn ? aboveRepeatAnnCount++ : aboveAnnCount++,
                annBoxes,
              });
              return;
            }
            if (isRepeatCountAnn) {
              belowRepeatAnns.push(ann);
            } else {
              belowRegularAnns.push(ann);
            }
          });

          const placedBelowBoxes: Array<{ x1: number; x2: number; y1: number; y2: number }> = [];
          const orderedBelowAnns = [...belowRegularAnns, ...belowRepeatAnns];

          orderedBelowAnns.forEach((ann) => {
            const annFontSize = ann.fontScale
              ? Math.max(10.5, Math.min(18, baseAnnFontSize * ann.fontScale))
              : baseAnnFontSize;
            const navParsed = parseNavJumpText(ann.text);
            const repParsed =
              !navParsed && m.rightBarline === 'repeat-end'
                ? parseRepeatCountText(ann.text)
                : null;
            const directive = navParsed ?? repParsed;

            const boldPart = directive ? `${directive.leading}${directive.boldPrefix}` : '';
            const trailPart = directive ? directive.trailing : '';
            const textW = directive
              ? estimateTextWidth(boldPart, annFontSize, 'uiSemiBold') +
                estimateTextWidth(trailPart, annFontSize, 'uiMedium')
              : estimateTextWidth(ann.text, annFontSize, 'uiMedium');

            let annY: number;
            let leftEdgeX: number;
            let textDrawX: number;
            let textAlign: 'left' | 'right';

            if (repParsed) {
              const repeatAnchorRightX = barRightX - REPEAT_COUNT_RIGHT_INSET;
              const fitsRightAligned = repeatAnchorRightX - textW >= gridLeft;
              leftEdgeX = Math.max(gridLeft, repeatAnchorRightX - textW);
              textDrawX = fitsRightAligned ? repeatAnchorRightX : leftEdgeX;
              textAlign = fitsRightAligned ? 'right' : 'left';
              annY = barBottomY + annFontSize * 0.72 + REPEAT_COUNT_BELOW_TOP_GAP;
              let bumps = 0;
              while (
                bumps < 4 &&
                placedBelowBoxes.some(
                  (b) =>
                    b.x1 < leftEdgeX + textW + 2 &&
                    b.x2 > leftEdgeX - 2 &&
                    b.y1 < annY + 1.5 &&
                    b.y2 > annY - annFontSize * 0.85,
                )
              ) {
                annY += 17.5;
                bumps += 1;
              }
            } else {
              const stackIdx = belowAnnCount++;
              annY = barBottomY + 17.5 + stackIdx * 17.5;
              const rawAnnX =
                ann.beat && slotCount > 1
                  ? innerX + ((Math.min(slotCount, Math.max(1, ann.beat)) - 1) / slotCount) * innerW
                  : innerX;
              const clampedToRight = rawAnnX + textW > gridRight;
              leftEdgeX = clampedToRight
                ? Math.max(gridLeft, gridRight - textW)
                : rawAnnX;
              const fitsWithinRow = textW <= gridRight - gridLeft;
              textDrawX = clampedToRight && fitsWithinRow ? gridRight : leftEdgeX;
              textAlign = clampedToRight && fitsWithinRow ? 'right' : 'left';
            }

            placedBelowBoxes.push({
              x1: leftEdgeX,
              x2: leftEdgeX + textW,
              y1: annY - annFontSize * 0.85,
              y2: annY + 1.5,
            });
            const w = Math.max(28, textW + 5);

            if (directive && trailPart.trim().length > 0) {
              const boldW = estimateTextWidth(boldPart, annFontSize, 'uiSemiBold');
              addFormHighlight(
                leftEdgeX,
                annY - annFontSize * 0.85,
                boldW,
                annFontSize * 0.98,
                'text',
                navParsed ? 'nav' : 'voltasAndCounts',
                mIdx * 17 + 8,
              );
              primitives.push(
                {
                  type: 'text',
                  x: leftEdgeX,
                  y: annY,
                  text: boldPart,
                  font: 'uiSemiBold',
                  fontSize: annFontSize,
                  color: BLACK,
                  align: 'left',
                },
                {
                  type: 'text',
                  x: leftEdgeX + boldW,
                  y: annY,
                  text: trailPart,
                  font: 'uiMedium',
                  fontSize: annFontSize,
                  color: MUTED,
                  align: 'left',
                },
              );
            } else if (directive) {
              addFormHighlight(
                leftEdgeX,
                annY - annFontSize * 0.85,
                textW,
                annFontSize * 0.98,
                'text',
                navParsed ? 'nav' : 'voltasAndCounts',
                mIdx * 17 + 9,
              );
              primitives.push({
                type: 'text',
                x: textDrawX,
                y: annY,
                text: ann.text,
                font: 'uiSemiBold',
                fontSize: annFontSize,
                color: BLACK,
                align: textAlign,
              });
            } else {
              primitives.push({
                type: 'text',
                x: textDrawX,
                y: annY,
                text: ann.text,
                font: 'uiMedium',
                fontSize: annFontSize,
                color: MUTED,
                align: textAlign,
              });
            }

            annBoxes.push({
              annotationId: ann.id,
              measureIndex: mIdx,
              x: leftEdgeX - 2,
              y: repParsed ? Math.max(barBottomY - 1, annY - 14.5) : annY - 16,
              width: w,
              height: repParsed ? 17.5 : 19,
              position: ann.position,
              text: ann.text,
            });
          });
        }

        // Tablature-style rhythmic notation (Ctrl+R · stems + beams, no noteheads, inverted when below)
        const rhythmBoxes: RhythmHitBox[] = [];
        if (m.rhythmAnnotations && m.rhythmAnnotations.length > 0) {
          const aboveLanes: Array<Array<[number, number]>> = [];
          const belowLanes: Array<Array<[number, number]>> = [];
          const effTs = getEffectiveTimeSignature(measures, song.meta.timeSignature, mIdx);

          const allocRhythmLane = (
            lanes: Array<Array<[number, number]>>,
            x1: number,
            x2: number,
          ): number => {
            for (let laneIdx = 0; laneIdx < lanes.length; laneIdx += 1) {
              const overlaps = lanes[laneIdx].some(([a, b]) => x1 < b + 2 && x2 > a - 2);
              if (!overlaps) {
                lanes[laneIdx].push([x1, x2]);
                return laneIdx;
              }
            }
            lanes.push([[x1, x2]]);
            return lanes.length - 1;
          };

          m.rhythmAnnotations.forEach((rhy) => {
            if (!rhy.events || rhy.events.length === 0) return;
            const isBelow = rhy.position === 'below';
            const offsetQ = Math.max(0, rhy.startBeatOffset ?? 0);
            // When starting at beat 1 (offset 0), clear left-side above symbols (section badge, Segno).
            // When starting mid-measure (offset > 0), anchor to innerX so beats align directly with chord cells!
            const startX =
              isBelow || offsetQ > 1e-4 ? innerX : Math.max(innerX, aboveSymbolClearX);
            const maxW = Math.max(26, barRightX - startX - 2);

            // Probe horizontal span first to pack non-overlapping mid-bar rhythms on the same vertical row
            const probePrims: RenderPrimitive[] = [];
            const probeBox = renderRhythmAnnotationPrimitives(
              rhy,
              startX,
              0,
              maxW,
              probePrims,
              effTs,
              true,
            );
            if (!probeBox) return;

            const rStack = allocRhythmLane(
              isBelow ? belowLanes : aboveLanes,
              probeBox.x,
              probeBox.x + probeBox.width,
            );

            // Positioned snugly next to its measure (above or below) for unambiguous visual anchoring
            const yTop = isBelow
              ? barBottomY + 0.5 + belowAnnCount * 14.5 + rStack * 17.0
              : aboveTopY - (hasSecChords ? 33.0 : 16.5) - aboveAnnCount * 14.0 - rStack * 17.0;

            const rhyPrims: RenderPrimitive[] = [];
            const box = renderRhythmAnnotationPrimitives(
              rhy,
              startX,
              yTop,
              maxW,
              rhyPrims,
              effTs,
              true,
            );
            if (!box) return;

            rowRhythmEntries.push({
              colIdx,
              mIdx,
              position: rhy.position,
              rStack,
              barRightX,
              startsAtBeatOne: offsetQ < 1e-4,
              box,
            });

            if (!isBelow) {
              rowVoltaObstacles.push({
                x1: box.x,
                x2: box.x + box.width,
                y1: box.y - 1.5,
                y2: box.y + box.height + 1.0,
              });
              primitives.push({
                type: 'rect',
                x: box.x - 1.5,
                y: box.y - 1.5,
                width: box.width + 3,
                height: box.height + 2.5,
                fill: '#ffffff',
              });
            }

            primitives.push(...rhyPrims);
            rhythmBoxes.push({
              rhythmId: rhy.id,
              measureIndex: mIdx,
              x: box.x - 1.5,
              y: box.y - 1.5,
              width: box.width + 3,
              height: box.height + 3,
              position: rhy.position,
              nextCaretX: box.nextCaretX,
              events: box.events,
            });
          });
        }

        if (
          activeVolta !== undefined &&
          (m.rightBarline === 'repeat-end' ||
            m.rightBarline === 'double' ||
            m.rightBarline === 'final')
        ) {
          flushVolta(barRightX);
        }

        measureBoxes.push({
          measureIndex: mIdx,
          systemIndex: localRowIdx,
          x: barX,
          y: barTopY,
          width: barWidth,
          height: barHeight,
          nominalBarWidth,
          rightNeighborMeasureIndex: nextMIdx,
          slots: slotBoxes,
          annotations: annBoxes,
          rhythmBoxes,
          ossiaBox,
          navJumpBox,
          ...(isGhostMeasure ? { isGhost: true } : {}),
        });

        if (isGhostMeasure && primitives.length > measurePrimStart) {
          ghostPrimitives.push(...primitives.splice(measurePrimStart));
        }
      });

      if (activeVolta !== undefined) {
        flushVolta(runningX);
      }

      // Draw deferred cross-barline rhythm ties ON TOP of all measure rhythm backgrounds so
      // ties from the last note of a bar connect cleanly to the first note of the next bar!
      if (carryRowRhythmTies.length > 0) {
        for (const carry of carryRowRhythmTies) {
          const firstEntry =
            rowRhythmEntries.find(
              (e) =>
                e.colIdx === 0 &&
                e.startsAtBeatOne &&
                e.position === carry.position &&
                e.rStack === carry.rStack,
            ) ??
            rowRhythmEntries.find(
              (e) =>
                e.colIdx === 0 &&
                e.startsAtBeatOne &&
                e.position === carry.position &&
                e.rStack === 0,
            );
          if (firstEntry && !firstEntry.box.firstEventIsRest) {
            const x2 = firstEntry.box.firstEventX - 1.0;
            const y = firstEntry.box.firstEventTieY;
            emitRhythmTieArc(primitives, x2 - 9.0, y, x2, y, carry.position === 'below');
          }
        }
      }

      const nextCarryRowTies: Array<{ position: 'above' | 'below'; rStack: number }> = [];
      for (const entry of rowRhythmEntries) {
        const tie = entry.box.trailingTie;
        if (!tie) continue;

        const isLastColInRow = entry.colIdx === row.measureIndices.length - 1;
        if (!isLastColInRow) {
          const nextEntry =
            rowRhythmEntries.find(
              (e) =>
                e.colIdx === entry.colIdx + 1 &&
                e.startsAtBeatOne &&
                e.position === entry.position &&
                e.rStack === entry.rStack,
            ) ??
            rowRhythmEntries.find(
              (e) =>
                e.colIdx === entry.colIdx + 1 &&
                e.startsAtBeatOne &&
                e.position === entry.position &&
                e.rStack === 0,
            );
          if (nextEntry && !nextEntry.box.firstEventIsRest) {
            emitRhythmTieArc(
              primitives,
              tie.x + 1.0,
              tie.tieY,
              nextEntry.box.firstEventX - 1.0,
              nextEntry.box.firstEventTieY,
              tie.isBelow,
            );
          } else {
            // Next bar has no rhythm figure (or starts with rest): extend cleanly to barline
            emitRhythmTieArc(
              primitives,
              tie.x + 1.0,
              tie.tieY,
              Math.max(tie.x + 10.0, entry.barRightX - 2.0),
              tie.tieY,
              tie.isBelow,
            );
          }
        } else {
          // End of system row: draw outgoing half-tie and carry into the next system row
          const outX2 = Math.min(entry.barRightX + 4.0, Math.max(tie.x + 11.0, entry.barRightX - 1.0));
          emitRhythmTieArc(primitives, tie.x + 1.0, tie.tieY, outX2, tie.tieY, tie.isBelow);
          nextCarryRowTies.push({ position: entry.position, rStack: entry.rStack });
        }
      }
      carryRowRhythmTies = nextCarryRowTies;

      // Draw cross-barline ossia ties (including across system row breaks!)
      if (carryRowOssiaTie) {
        const firstEntry = rowOssiaEntries.find((e) => e.colIdx === 0);
        if (firstEntry?.res.firstSounding) {
          const fs = firstEntry.res.firstSounding;
          for (let k = 0; k < carryRowOssiaTie.pitches.length; k++) {
            const pA = carryRowOssiaTie.pitches[k];
            const matchIdx = fs.pitches.findIndex((pB) => isSamePitch(pA, pB));
            if (matchIdx === -1) continue;
            emitCrossBarOssiaTie(
              primitives,
              Math.max(firstEntry.res.leftX + 10, fs.x - 10),
              fs.x,
              fs.pitchYs[matchIdx],
              fs.stemUp,
            );
          }
        }
        carryRowOssiaTie = null;
      }

      for (const entry of rowOssiaEntries) {
        const tie = entry.res.trailingTie;
        if (!tie) continue;
        const nextEntry = rowOssiaEntries.find((e) => e.colIdx === entry.colIdx + 1);
        if (nextEntry?.res.firstSounding) {
          const fs = nextEntry.res.firstSounding;
          for (let k = 0; k < tie.pitches.length; k++) {
            const pA = tie.pitches[k];
            const matchIdx = fs.pitches.findIndex((pB) => isSamePitch(pA, pB));
            if (matchIdx === -1) continue;
            emitCrossBarOssiaTie(primitives, tie.x, fs.x, tie.pitchYs[k], tie.stemUp);
          }
        } else if (entry.colIdx === row.measureIndices.length - 1) {
          // Outgoing half-tie at end of row, carried to next system row
          for (let k = 0; k < tie.pitches.length; k++) {
            emitCrossBarOssiaTie(
              primitives,
              tie.x,
              Math.min(entry.barRightX + 3, Math.max(tie.x + 8, entry.barRightX - 1)),
              tie.pitchYs[k],
              tie.stemUp,
            );
          }
          carryRowOssiaTie = tie;
        }
      }

      // Render deferred above-staff text annotations with row-wide collision avoidance
      // against fixed symbols, To Coda, and secondary chords (including neighboring bars!)
      if (deferredAboveAnns.length > 0) {
        const baseAnnFontSize = 16.5;
        const overlapsAny = (x1: number, x2: number, y1: number, y2: number) =>
          rowAboveFixedObstacles.filter(
            (o) => o.x1 < x2 + 2 && o.x2 > x1 - 2 && o.y1 < y2 && o.y2 > y1,
          );

        for (const item of deferredAboveAnns) {
          const {
            ann,
            m,
            mIdx,
            barRightX,
            innerX,
            innerW,
            slotCount,
            aboveSymbolClearX,
            hasSecChords,
            stackIdx,
            annBoxes,
          } = item;
          const annFontSize = ann.fontScale
            ? Math.max(10.5, Math.min(18, baseAnnFontSize * ann.fontScale))
            : baseAnnFontSize;
          const navParsed = parseNavJumpText(ann.text);
          const repParsed =
            !navParsed && m.rightBarline === 'repeat-end'
              ? parseRepeatCountText(ann.text)
              : null;
          const directive = navParsed ?? repParsed;

          const boldPart = directive ? `${directive.leading}${directive.boldPrefix}` : '';
          const trailPart = directive ? directive.trailing : '';
          const textW = directive
            ? estimateTextWidth(boldPart, annFontSize, 'uiSemiBold') +
              estimateTextWidth(trailPart, annFontSize, 'uiMedium')
            : estimateTextWidth(ann.text, annFontSize, 'uiMedium');

          let annY = repParsed
            ? (m.ossia
                ? barTopY - OSSIA_BAND_HEIGHT + 2 - 2.0
                : barTopY + REPEAT_COUNT_ABOVE_Y_OFFSET) - stackIdx * 17.5
            : (m.ossia ? barTopY - OSSIA_BAND_HEIGHT + 2 : barTopY) -
              (hasSecChords ? 23.0 : 3.0) -
              stackIdx * 17.5;

          const repeatAnchorRightX = barRightX - REPEAT_COUNT_RIGHT_INSET;
          let clampedToRight = false;
          let rightAlignedX: number | null = null;
          let leftEdgeX: number;

          if (repParsed) {
            leftEdgeX = Math.max(gridLeft, repeatAnchorRightX - textW);
            if (repeatAnchorRightX - textW >= gridLeft) {
              rightAlignedX = repeatAnchorRightX;
            }
          } else {
            const rawAnnX =
              ann.beat && slotCount > 1
                ? innerX + ((Math.min(slotCount, Math.max(1, ann.beat)) - 1) / slotCount) * innerW
                : innerX;
            const initialAnnX = Math.max(rawAnnX, aboveSymbolClearX);
            clampedToRight = initialAnnX + textW > gridRight;
            leftEdgeX = clampedToRight
              ? Math.max(gridLeft, gridRight - textW)
              : initialAnnX;
          }

          // Check collision against fixed above-staff obstacles on this row
          const hBandTop = annY - annFontSize * 0.9;
          const hBandBot = annY + 1.5;
          const blockers = overlapsAny(leftEdgeX, leftEdgeX + textW, hBandTop, hBandBot);
          if (blockers.length > 0) {
            if (repParsed) {
              // Keep repeat count right-aligned to the ritornello and bump cleanly above colliding symbols
              let bumps = 0;
              while (
                bumps < 4 &&
                overlapsAny(leftEdgeX, leftEdgeX + textW, annY - annFontSize * 0.9, annY + 1.5).length > 0
              ) {
                annY -= 16.0;
                bumps += 1;
              }
            } else {
              // Try sliding left to clear the leftmost blocking obstacle on the right
              const minBlockerX1 = Math.min(...blockers.map((b) => b.x1));
              const shiftedX = minBlockerX1 - 10 - textW;
              if (
                shiftedX >= gridLeft &&
                overlapsAny(shiftedX, shiftedX + textW, hBandTop, hBandBot).length === 0
              ) {
                leftEdgeX = shiftedX;
                clampedToRight = false;
              } else {
                // Otherwise bump cleanly onto the upper vertical tier
                let bumps = 0;
                while (
                  bumps < 4 &&
                  overlapsAny(leftEdgeX, leftEdgeX + textW, annY - annFontSize * 0.9, annY + 1.5).length > 0
                ) {
                  annY -= 16.0;
                  bumps += 1;
                }
              }
            }
          }

          const fitsWithinRow = textW <= gridRight - gridLeft;
          const textDrawX =
            rightAlignedX !== null
              ? rightAlignedX
              : clampedToRight && fitsWithinRow
                ? gridRight
                : leftEdgeX;
          const textAlign: 'left' | 'right' =
            rightAlignedX !== null || (clampedToRight && fitsWithinRow) ? 'right' : 'left';
          const w = Math.max(28, textW + 5);

          const placedBox = {
            x1: leftEdgeX,
            x2: Math.min(gridRight, leftEdgeX + textW),
            y1: annY - annFontSize * (repParsed ? 0.72 : 0.9),
            y2: annY + 1.5,
          };
          rowVoltaObstacles.push(placedBox);
          rowAboveFixedObstacles.push(placedBox);

          if (directive && trailPart.trim().length > 0) {
            const boldW = estimateTextWidth(boldPart, annFontSize, 'uiSemiBold');
            addFormHighlight(
              leftEdgeX,
              annY - annFontSize * 0.85,
              boldW,
              annFontSize * 0.98,
              'text',
              navParsed ? 'nav' : 'voltasAndCounts',
              mIdx * 17 + 10,
            );
            primitives.push(
              {
                type: 'text',
                x: leftEdgeX,
                y: annY,
                text: boldPart,
                font: 'uiSemiBold',
                fontSize: annFontSize,
                color: BLACK,
                align: 'left',
              },
              {
                type: 'text',
                x: leftEdgeX + boldW,
                y: annY,
                text: trailPart,
                font: 'uiMedium',
                fontSize: annFontSize,
                color: MUTED,
                align: 'left',
              },
            );
          } else if (directive) {
            addFormHighlight(
              leftEdgeX,
              annY - annFontSize * 0.85,
              textW,
              annFontSize * 0.98,
              'text',
              navParsed ? 'nav' : 'voltasAndCounts',
              mIdx * 17 + 11,
            );
            primitives.push({
              type: 'text',
              x: textDrawX,
              y: annY,
              text: ann.text,
              font: 'uiSemiBold',
              fontSize: annFontSize,
              color: BLACK,
              align: textAlign,
            });
          } else {
            primitives.push({
              type: 'text',
              x: textDrawX,
              y: annY,
              text: ann.text,
              font: 'uiMedium',
              fontSize: annFontSize,
              color: MUTED,
              align: textAlign,
            });
          }

          annBoxes.push({
            annotationId: ann.id,
            measureIndex: mIdx,
            x: leftEdgeX - 2,
            y: annY - 16,
            width: w,
            height: 19,
            position: ann.position,
            text: ann.text,
          });
        }
      }

      // Emit Volta brackets BEFORE row symbols/text, with horizontal line interrupted around every colliding
      // symbol/text bounding box (To Coda, Coda, Segno, D.S., Fine, annotations, section badges, etc.)!
      if (rowVoltaSpans.length > 0) {
        const voltaPrimitives: RenderPrimitive[] = [];
        const pad = 3.5;

        for (const span of rowVoltaSpans) {
          const hasSecondaryInSpan = rowAboveFixedObstacles.some(
            (o) => o.isSecondary && o.x2 > span.x1 && o.x1 < span.x2,
          );
          const hasOssiaInSpan = rowAboveFixedObstacles.some(
            (o) => o.isOssia && o.x2 > span.x1 && o.x1 < span.x2,
          );
          const vy = hasOssiaInSpan
            ? barTopY - OSSIA_BAND_HEIGHT - 10.5
            : hasSecondaryInSpan
              ? barTopY - 22.0
              : barTopY - 14.5;
          const vxStart = span.x1 + 1.5;
          const vxEnd = span.x2 - 2;
          const voltaText = span.label !== undefined ? span.label : `${span.volta}.`;
          voltaPrimitives.push({
            type: 'line',
            x1: vxStart,
            y1: vy + 9,
            x2: vxStart,
            y2: vy,
            strokeWidth: 1.35,
            color: BLACK,
          });
          if (voltaText.length > 0) {
            const voltaLabelWidth = estimateTextWidth(voltaText, 13, 'uiSemiBold');
            addFormHighlight(
              vxStart - 1,
              vy - 0.5,
              Math.max(15, voltaLabelWidth + 7),
              13.5,
              'volta',
              'voltasAndCounts',
              Math.round(span.x1) * 13 + span.volta,
            );
            voltaPrimitives.push({
              type: 'text',
              x: span.x1 + 5.0,
              y: vy + 12.0,
              text: voltaText,
              font: 'uiSemiBold',
              fontSize: 13,
              color: BLACK,
              align: 'left',
            });
          }

          // Subtract any obstacle intervals overlapping [vy - 2, vy + 2]
          const cuts = rowVoltaObstacles
            .filter((o) => o.y1 <= vy + 2 && o.y2 >= vy - 2)
            .map((o) => [Math.max(vxStart, o.x1 - pad), Math.min(vxEnd, o.x2 + pad)] as [number, number])
            .filter(([a, b]) => b > a)
            .sort((a, b) => a[0] - b[0]);

          const mergedCuts: Array<[number, number]> = [];
          for (const c of cuts) {
            const last = mergedCuts[mergedCuts.length - 1];
            if (last && c[0] <= last[1]) {
              last[1] = Math.max(last[1], c[1]);
            } else {
              mergedCuts.push([c[0], c[1]]);
            }
          }

          let cursorX = vxStart;
          for (const [cutA, cutB] of mergedCuts) {
            if (cutA - cursorX >= 1.5) {
              voltaPrimitives.push({
                type: 'line',
                x1: cursorX,
                y1: vy,
                x2: cutA,
                y2: vy,
                strokeWidth: 1.15,
                color: BLACK,
              });
            }
            cursorX = Math.max(cursorX, cutB);
          }
          if (vxEnd - cursorX >= 1.5) {
            voltaPrimitives.push({
              type: 'line',
              x1: cursorX,
              y1: vy,
              x2: vxEnd,
              y2: vy,
              strokeWidth: 1.15,
              color: BLACK,
            });
          }
        }

        primitives.splice(rowPrimitivesStartIdx, 0, ...voltaPrimitives);
      }

      cursorY += baseRowHeight;
    });

    let pageHeight = PAGE_HEIGHT;
    if (isSingleLineStrip) {
      let maxBottomY = cursorY;
      for (const mb of measureBoxes) {
        maxBottomY = Math.max(maxBottomY, mb.y + mb.height);
        for (const ab of mb.annotations) {
          maxBottomY = Math.max(maxBottomY, ab.y + ab.height);
        }
        for (const rb of mb.rhythmBoxes ?? []) {
          maxBottomY = Math.max(maxBottomY, rb.y + rb.height);
        }
        if (mb.navJumpBox) {
          maxBottomY = Math.max(maxBottomY, mb.navJumpBox.y + mb.navJumpBox.height);
        }
      }
      pageHeight = Math.max(112, Math.ceil(maxBottomY + 22));
      if (primitives[0] && primitives[0].type === 'rect') {
        primitives[0] = {
          ...primitives[0],
          width: effectivePageWidth,
          height: pageHeight,
        };
      }
    }

    if (!isSingleLineStrip && pagedRows.length > 1) {
      primitives.push({
        type: 'text',
        x: PAGE_WIDTH - marginRight,
        y: PAGE_HEIGHT - 10,
        text: `${pageIndex + 1}/${pagedRows.length}`,
        font: 'uiRegular',
        fontSize: 12.5,
        color: MUTED,
        align: 'right',
        isPageFooter: true,
      });
    }

    pages.push({
      pageIndex,
      width: effectivePageWidth,
      height: pageHeight,
      primitives,
      ...(ghostPrimitives.length > 0 ? { ghostPrimitives } : {}),
      measureBoxes,
      formHighlights,
    });
  });

  return {
    width: effectivePageWidth,
    height: isSingleLineStrip ? (pages[0]?.height ?? PAGE_HEIGHT) : PAGE_HEIGHT,
    pages,
  };
}

/**
 * Computes the trimmed vertical page height used by both Visualization Mode and PDF Export,
 * removing unused blank paper below the lowest musical content while preserving clean bottom padding
 * (and space for the page number footer on multi-page charts).
 */
export function computeTrimmedPageHeight(page: RenderPage, totalPages: number): number {
  if (page.measureBoxes.length === 0) return page.height;
  let maxBottomY = 0;
  for (const mb of page.measureBoxes) {
    maxBottomY = Math.max(maxBottomY, mb.y + mb.height);
    for (const ab of mb.annotations) {
      maxBottomY = Math.max(maxBottomY, ab.y + ab.height);
    }
    for (const rb of mb.rhythmBoxes ?? []) {
      maxBottomY = Math.max(maxBottomY, rb.y + rb.height);
    }
    if (mb.navJumpBox) {
      maxBottomY = Math.max(maxBottomY, mb.navJumpBox.y + mb.navJumpBox.height);
    }
  }
  if (maxBottomY <= 0) return page.height;
  const bottomPad = totalPages > 1 ? 30 : 24;
  return Math.min(page.height, Math.max(220, Math.ceil(maxBottomY + bottomPad)));
}
