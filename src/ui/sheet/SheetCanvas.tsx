import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import {
  resolveRhythmSelection,
  resolveStaffSelection,
  useCifraStore,
} from '../../store/useCifraStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import {
  buildHighlighterStrokePath,
  getFormHighlightSwatch,
} from '../../core/render/formHighlight';
import {
  createEmptyMeasure,
  getEffectiveTimeSignature,
} from '../../core/model/defaults';
import { measureCapacityInQuarterBeats } from '../../core/render/rhythmRenderer';
import {
  computeFullPageMeasureCapacity,
  computeTrimmedPageHeight,
  layoutSongScene,
} from '../../core/render/layoutEngine';
import { transposeSongForView } from '../../core/chord/chordEngine';
import type { PatternSuggestion } from '../../core/patterns/patternEngine';
import { buildLinearViewSong } from '../../core/patterns/formUnroller';
import { parseNavJumpText, parseRepeatCountText } from '../../core/patterns/navTextParser';
import {
  PAGE_WIDTH,
  type FontKey,
  type MeasureHitBox,
  type RenderPage,
  type RenderPrimitive,
} from '../../core/render/sceneTypes';
import {
  findActiveTimedEventIndex,
  getAudioTimeForPosition,
  getAudioTimeForUnrolledPosition,
} from '../../core/sync/beatSyncEngine';
import type { CifraAudioController } from '../../audio/audioController';

interface SheetCanvasProps {
  audioController: CifraAudioController | null;
  readOnly?: boolean;
  transposeSemitones?: number;
  preferFlat?: boolean;
  onStagePinchStart?: () => void;
  onStagePinchEnd?: () => void;
  onStagePanEnd?: () => void;
}

interface BarlineDragState {
  measureIndex: number;
  startClientX: number;
  startWidthScale: number;
  nominalBarWidth: number;
  svgWidthPx: number;
  pushedUndo: boolean;
}

interface SuggestionSpanSegment {
  systemIndex: number;
  x1: number;
  x2: number;
  barTopY: number;
  lineY: number;
  hasTrueStart: boolean;
  hasTrueEnd: boolean;
}

interface SuggestionBubblePlacement {
  anchorX: number;
  anchorY: number;
  stemX: number;
  stemBottomY: number;
  label: string;
}

interface LaidOutPageSuggestion {
  suggestion: PatternSuggestion;
  segments: SuggestionSpanSegment[];
  coveredBoxes: MeasureHitBox[];
  bubble: SuggestionBubblePlacement | null;
}

function getCompactSuggestionLabel(s: PatternSuggestion): string {
  switch (s.payload.kind) {
    case 'one-bar-repeat':
      return '%';
    case 'two-bar-repeat':
      return '//';
    case 'simple-repeat':
      return s.payload.repeatCount > 2
        ? `{: :} ${s.payload.repeatCount}x`
        : '{: :} Retornello';
    case 'volta-repeat':
      return `Casas ${s.payload.endings.map((_, idx) => idx + 1).join(', ')}`;
    case 'segno-coda': {
      const isDc = s.payload.useDaCapo;
      const rep =
        s.payload.navRepeatCount && s.payload.navRepeatCount > 1
          ? ` (${s.payload.navRepeatCount}x)`
          : '';
      if (s.payload.isPlainJump) {
        return `${isDc ? 'D.C.' : 'D.S.'}${rep}`;
      }
      if (s.title.includes('Fine')) {
        return `${isDc ? 'D.C.' : 'D.S.'} al Fine${rep}`;
      }
      return isDc ? `D.C. al Coda${rep}` : `Segno + Coda${rep}`;
    }
    default:
      return s.title;
  }
}

function layoutPageSuggestions(
  page: RenderPage,
  suggestions: PatternSuggestion[],
): LaidOutPageSuggestion[] {
  if (suggestions.length === 0 || page.measureBoxes.length === 0) return [];

  // Process narrower/local suggestions first so they sit closest to the barline (lane 0),
  // while wider macro suggestions (Retornello, Casas, Segno+Coda) float cleanly right above them!
  const sorted = [...suggestions].sort((a, b) => {
    const spanA = a.endIndex - a.startIndex;
    const spanB = b.endIndex - b.startIndex;
    if (spanA !== spanB) return spanA - spanB;
    return a.startIndex - b.startIndex;
  });

  // Track occupied horizontal ranges per visual row for both yellow lines and floating bubbles
  const lineLanesByRow = new Map<number, Array<Array<[number, number]>>>();
  const bubbleLanesByRow = new Map<number, Array<Array<[number, number]>>>();

  const allocLane = (
    map: Map<number, Array<Array<[number, number]>>>,
    rowIdx: number,
    left: number,
    right: number,
    pad: number,
  ): number => {
    const lanes = map.get(rowIdx) ?? [];
    for (let lane = 0; lane < lanes.length; lane++) {
      const collides = lanes[lane].some(([a, b]) => left - pad < b && right + pad > a);
      if (!collides) {
        lanes[lane].push([left, right]);
        map.set(rowIdx, lanes);
        return lane;
      }
    }
    lanes.push([[left, right]]);
    map.set(rowIdx, lanes);
    return lanes.length - 1;
  };

  const laidOut: LaidOutPageSuggestion[] = [];

  for (const s of sorted) {
    const coveredBoxes = page.measureBoxes.filter(
      (mb) => mb.measureIndex >= s.startIndex && mb.measureIndex <= s.endIndex,
    );
    if (coveredBoxes.length === 0) continue;

    // Group covered boxes by visual row (systemIndex)
    const byRow = new Map<number, MeasureHitBox[]>();
    for (const mb of coveredBoxes) {
      const list = byRow.get(mb.systemIndex) ?? [];
      list.push(mb);
      byRow.set(mb.systemIndex, list);
    }

    const rowEntries = Array.from(byRow.entries()).sort((a, b) => a[0] - b[0]);
    const segments: SuggestionSpanSegment[] = rowEntries.map(([systemIndex, rowBoxes]) => {
      rowBoxes.sort((a, b) => a.measureIndex - b.measureIndex);
      const first = rowBoxes[0];
      const last = rowBoxes[rowBoxes.length - 1];
      const x1 = first.x + 1.5;
      const x2 = last.x + last.width - 1.5;
      const lineLane = allocLane(lineLanesByRow, systemIndex, x1, x2, 2);
      const lineY = first.y - 2.5 - lineLane * 3.8;
      return {
        systemIndex,
        x1,
        x2,
        barTopY: first.y,
        lineY,
        hasTrueStart: first.measureIndex === s.startIndex,
        hasTrueEnd: last.measureIndex === s.endIndex,
      };
    });

    // Anchor the floating bubble on the page where this suggestion starts
    let bubble: SuggestionBubblePlacement | null = null;
    const firstSeg = segments[0];
    if (firstSeg && firstSeg.hasTrueStart) {
      const label = getCompactSuggestionLabel(s);
      const estPillWidthPt = Math.max(46, label.length * 4.7 + (s.barsSaved > 0 ? 24 : 0) + 36);
      const rawCenterX = (firstSeg.x1 + firstSeg.x2) / 2;
      const minX = Math.min(page.width / 2, estPillWidthPt / 2 + 12);
      const maxX = Math.max(page.width / 2, page.width - estPillWidthPt / 2 - 12);
      const anchorX = Math.max(minX, Math.min(maxX, rawCenterX));
      const bubbleLane = allocLane(
        bubbleLanesByRow,
        firstSeg.systemIndex,
        anchorX - estPillWidthPt / 2,
        anchorX + estPillWidthPt / 2,
        5,
      );
      const anchorY = firstSeg.lineY - 3 - bubbleLane * 16.5;
      const stemX = Math.max(firstSeg.x1 + 4, Math.min(firstSeg.x2 - 4, anchorX));
      bubble = {
        anchorX,
        anchorY,
        stemX,
        stemBottomY: firstSeg.lineY,
        label,
      };
    }

    laidOut.push({ suggestion: s, segments, coveredBoxes, bubble });
  }

  return laidOut;
}

function fontProps(font: FontKey): { fontFamily: string; fontWeight: number } {
  switch (font) {
    case 'chordBold':
      return { fontFamily: 'CifraChord, sans-serif', fontWeight: 700 };
    case 'chordSemiBold':
      return { fontFamily: 'CifraChord, sans-serif', fontWeight: 600 };
    case 'chordMedium':
      return { fontFamily: 'CifraChord, sans-serif', fontWeight: 500 };
    case 'uiSemiBold':
      return { fontFamily: 'CifraUI, sans-serif', fontWeight: 600 };
    case 'uiMedium':
      return { fontFamily: 'CifraUI, sans-serif', fontWeight: 500 };
    case 'uiRegular':
    default:
      return { fontFamily: 'CifraUI, sans-serif', fontWeight: 400 };
  }
}

function alignToAnchor(align: 'left' | 'center' | 'right'): 'start' | 'middle' | 'end' {
  if (align === 'center') return 'middle';
  if (align === 'right') return 'end';
  return 'start';
}

function renderSvgPrimitive(
  prim: RenderPrimitive,
  idx: number,
  effectivePageHeight?: number,
): React.ReactNode {
  if (prim.type === 'rect') {
    return (
      <rect
        key={idx}
        x={prim.x}
        y={prim.y}
        width={prim.width}
        height={prim.height}
        rx={prim.rx}
        fill={prim.fill ?? 'none'}
        stroke={prim.stroke}
        strokeWidth={prim.strokeWidth}
      />
    );
  }
  if (prim.type === 'line') {
    return (
      <line
        key={idx}
        x1={prim.x1}
        y1={prim.y1}
        x2={prim.x2}
        y2={prim.y2}
        stroke={prim.color}
        strokeWidth={prim.strokeWidth}
        strokeDasharray={prim.dash?.join(' ')}
      />
    );
  }
  if (prim.type === 'circle') {
    return (
      <circle
        key={idx}
        cx={prim.cx}
        cy={prim.cy}
        r={prim.r}
        fill={prim.fill ?? 'none'}
        stroke={prim.stroke}
        strokeWidth={prim.strokeWidth}
      />
    );
  }
  if (prim.type === 'path') {
    return (
      <path
        key={idx}
        d={prim.d}
        fill={prim.fill ?? 'none'}
        stroke={prim.stroke}
        strokeWidth={prim.strokeWidth}
        strokeLinecap={prim.lineCap}
        strokeLinejoin={prim.lineJoin}
      />
    );
  }
  if (prim.type === 'scaleX') {
    return (
      <g
        key={idx}
        transform={`translate(${prim.originX} 0) scale(${prim.scaleX} 1) translate(${-prim.originX} 0)`}
      >
        {prim.children.map((child, cIdx) => renderSvgPrimitive(child, cIdx))}
      </g>
    );
  }
  if (prim.type === 'text') {
    const fp = fontProps(prim.font);
    const y =
      prim.isPageFooter && effectivePageHeight !== undefined
        ? effectivePageHeight - 10
        : prim.y;
    return (
      <text
        key={idx}
        data-testid={prim.isPageFooter ? 'sheet-page-number' : undefined}
        x={prim.x}
        y={y}
        fontFamily={fp.fontFamily}
        fontWeight={fp.fontWeight}
        fontSize={prim.fontSize}
        fill={prim.color}
        textAnchor={alignToAnchor(prim.align)}
        style={{ userSelect: 'none' }}
      >
        {prim.text}
      </text>
    );
  }
  return null;
}

export const SheetCanvas: React.FC<SheetCanvasProps> = React.memo(({
  audioController,
  readOnly = false,
  transposeSemitones = 0,
  preferFlat = false,
  onStagePinchStart,
  onStagePinchEnd,
  onStagePanEnd,
}) => {
  const songs = useCifraStore((s) => s.songs);
  const formHighlightColor = useSettingsStore((s) => s.formHighlightColor);
  const formHighlightGroups = useSettingsStore((s) => s.formHighlightGroups);
  const stagePageLayout = useSettingsStore((s) => s.stagePageLayout);
  const stagePaperTheme = useSettingsStore((s) => s.stagePaperTheme);
  const formHighlightSwatch = useMemo(
    () => (readOnly ? getFormHighlightSwatch(formHighlightColor) : null),
    [readOnly, formHighlightColor],
  );
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const cursor = useCifraStore((s) => s.cursor);
  const selection = useCifraStore((s) => s.selection);
  const ghostSectionPaste = useCifraStore((s) => s.ghostSectionPaste);
  const inlineTextEdit = useCifraStore((s) => s.inlineTextEdit);
  const secondaryChordEdit = useCifraStore((s) => s.secondaryChordEdit);
  const selectedNavJumpMeasure = useCifraStore((s) => s.selectedNavJumpMeasure);
  const syncMode = useCifraStore((s) => s.syncMode);
  const audioIsPlaying = useCifraStore((s) => s.audioRuntime.isPlaying);
  const syncCheckpoints = useCifraStore((s) => s.syncCheckpoints);
  const syncGhostEstimatedTotal = useCifraStore((s) => s.syncGhostEstimatedTotal);
  const pickingAnchor = useCifraStore((s) => s.pickingAnchor);
  const activeSyncPosition = useCifraStore((s) => s.activeSyncPosition);
  const liveSuggestions = useCifraStore((s) => s.liveSuggestions);
  const linearView = useCifraStore((s) => s.linearView);
  const sheetZoom = useCifraStore((s) => s.sheetZoom);
  const adjustSheetZoom = useCifraStore((s) => s.adjustSheetZoom);
  const stageZoom = useCifraStore((s) => s.stageZoom);
  const setStageZoom = useCifraStore((s) => s.setStageZoom);
  const adjustStageZoom = useCifraStore((s) => s.adjustStageZoom);
  const stageCurrentPage = useCifraStore((s) => s.stageCurrentPage);
  const setStageTotalPages = useCifraStore((s) => s.setStageTotalPages);

  const setCursor = useCifraStore((s) => s.setCursor);
  const setSelectionRange = useCifraStore((s) => s.setSelectionRange);
  const setMeasureWidthScales = useCifraStore((s) => s.setMeasureWidthScales);
  const startInlineTextEdit = useCifraStore((s) => s.startInlineTextEdit);
  const updateInlineTextEdit = useCifraStore((s) => s.updateInlineTextEdit);
  const commitInlineTextEdit = useCifraStore((s) => s.commitInlineTextEdit);
  const cancelInlineTextEdit = useCifraStore((s) => s.cancelInlineTextEdit);
  const updateSecondaryChordEdit = useCifraStore((s) => s.updateSecondaryChordEdit);
  const commitSecondaryChordEdit = useCifraStore((s) => s.commitSecondaryChordEdit);
  const cancelSecondaryChordEdit = useCifraStore((s) => s.cancelSecondaryChordEdit);
  const rhythmEdit = useCifraStore((s) => s.rhythmEdit);
  const startRhythmEdit = useCifraStore((s) => s.startRhythmEdit);
  const retargetRhythmEdit = useCifraStore((s) => s.retargetRhythmEdit);
  const selectRhythmEvent = useCifraStore((s) => s.selectRhythmEvent);
  const selectAllRhythmEvents = useCifraStore((s) => s.selectAllRhythmEvents);
  const staffEdit = useCifraStore((s) => s.staffEdit);
  const startStaffEdit = useCifraStore((s) => s.startStaffEdit);
  const selectStaffEvent = useCifraStore((s) => s.selectStaffEvent);
  const selectStaffMeasure = useCifraStore((s) => s.selectStaffMeasure);
  const closeStaffEdit = useCifraStore((s) => s.closeStaffEdit);
  const setSelectedNavJumpMeasure = useCifraStore((s) => s.setSelectedNavJumpMeasure);
  const anchorSyncToMeasure = useCifraStore((s) => s.anchorSyncToMeasure);
  const anchorSyncToUnrolledIndex = useCifraStore((s) => s.anchorSyncToUnrolledIndex);
  const recordSyncMeasureClick = useCifraStore((s) => s.recordSyncMeasureClick);
  const acceptGhostSectionPaste = useCifraStore((s) => s.acceptGhostSectionPaste);
  const dismissGhostSectionPaste = useCifraStore((s) => s.dismissGhostSectionPaste);
  const applySuggestion = useCifraStore((s) => s.applySuggestion);
  const dismissSuggestion = useCifraStore((s) => s.dismissSuggestion);
  const toggleLinearView = useCifraStore((s) => s.toggleLinearView);
  const expandChartToLinear = useCifraStore((s) => s.expandChartToLinear);
  const showToast = useCifraStore((s) => s.showToast);

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );

  const resolvedStaffSel = useMemo(
    () => resolveStaffSelection(song, staffEdit),
    [song, staffEdit],
  );
  const selectedStaffMeasureSet = useMemo(
    () =>
      new Set(resolvedStaffSel.kind === 'measures' ? resolvedStaffSel.measureIndices : []),
    [resolvedStaffSel],
  );
  const selectedStaffEventKeys = useMemo(
    () =>
      new Set(
        resolvedStaffSel.kind === 'events'
          ? resolvedStaffSel.events.map((e) => `${e.measureIndex}:${e.eventIndex}`)
          : [],
      ),
    [resolvedStaffSel],
  );

  const resolvedRhythmSel = useMemo(
    () => resolveRhythmSelection(song, rhythmEdit),
    [song, rhythmEdit],
  );
  const selectedRhythmEventKeys = useMemo(
    () =>
      new Set(
        resolvedRhythmSel.kind === 'events'
          ? resolvedRhythmSel.events.map(
              (e) => `${e.measureIndex}:${e.rhythmId}:${e.eventIndex}`,
            )
          : [],
      ),
    [resolvedRhythmSel],
  );

  const rhythmDragRef = useRef<{
    anchorMeasure: number;
    anchorRhythmId: string;
    anchorEventIndex: number;
  } | null>(null);

  const staffDragRef = useRef<{
    mode: 'event' | 'measure';
    anchorMeasure: number;
    anchorEventIndex: number | null;
  } | null>(null);

  useEffect(() => {
    const clearMusicalDrags = () => {
      staffDragRef.current = null;
      rhythmDragRef.current = null;
    };
    window.addEventListener('pointerup', clearMusicalDrags);
    window.addEventListener('pointercancel', clearMusicalDrags);
    return () => {
      window.removeEventListener('pointerup', clearMusicalDrags);
      window.removeEventListener('pointercancel', clearMusicalDrags);
    };
  }, []);

  // Non-destructive Linear View unfolds repeats/voltas/segno/coda visually while keeping song.measures untouched!
  const { viewSong, linearSteps } = useMemo(() => {
    if (!linearView) return { viewSong: song, linearSteps: null };
    const { linearSong, steps } = buildLinearViewSong(song);
    return { viewSong: linearSong, linearSteps: steps };
  }, [song, linearView]);

  const displayedSong = useMemo(
    () =>
      transposeSemitones !== 0
        ? transposeSongForView(viewSong, transposeSemitones, preferFlat)
        : viewSong,
    [viewSong, transposeSemitones, preferFlat],
  );

  // Activate ephemeral ghost measures as soon as Play starts in Sync Recording mode,
  // keeping them visible during temporary pauses until the user exits Recording mode.
  const [recordingPlaybackActivated, setRecordingPlaybackActivated] = useState(false);
  const [hoveredSyncRecordMeasure, setHoveredSyncRecordMeasure] = useState<number | null>(null);

  useEffect(() => {
    if (syncMode !== 'recording') {
      setRecordingPlaybackActivated(false);
      setHoveredSyncRecordMeasure(null);
      return;
    }
    if (audioIsPlaying || syncCheckpoints.length > 0) {
      setRecordingPlaybackActivated(true);
    }
  }, [syncMode, audioIsPlaying, syncCheckpoints.length]);

  const showSyncGhosts =
    !readOnly &&
    !linearView &&
    syncMode === 'recording' &&
    (recordingPlaybackActivated || audioIsPlaying || syncCheckpoints.length > 0);

  const checkpointMeasureSet = useMemo(
    () => new Set(syncCheckpoints.map((cp) => cp.measureIndex)),
    [syncCheckpoints],
  );
  const syncedMeasureRange = useMemo(() => {
    if (syncMode !== 'recording' || syncCheckpoints.length === 0) return null;
    const first = syncCheckpoints[0].measureIndex;
    const last = syncCheckpoints[syncCheckpoints.length - 1].measureIndex;
    return { min: Math.min(first, last), max: Math.max(first, last) };
  }, [syncMode, syncCheckpoints]);

  // Single RenderScene consumed 1:1 by both this SVG viewer and pdfExporter.ts!
  // During Sync Recording playback, append ephemeral ghost measures (50% opacity) without mutating song.measures.
  const scene = useMemo(() => {
    if (!showSyncGhosts) {
      return layoutSongScene(displayedSong);
    }
    const realCount = displayedSong.measures.length;
    const fullPageCap = computeFullPageMeasureCapacity(displayedSong);
    let targetTotal: number;
    if (syncGhostEstimatedTotal !== null) {
      targetTotal = Math.max(realCount, syncGhostEstimatedTotal);
    } else if (realCount < fullPageCap) {
      targetTotal = fullPageCap;
    } else {
      targetTotal = Math.ceil((realCount + 1) / fullPageCap) * fullPageCap;
    }
    const ghostCount = Math.max(0, targetTotal - realCount);
    if (ghostCount === 0) {
      return layoutSongScene(displayedSong);
    }
    const trailingTs = getEffectiveTimeSignature(
      displayedSong.measures,
      displayedSong.meta.timeSignature,
      Math.max(0, realCount - 1),
    );
    const clonedReal = displayedSong.measures.map((m, idx) =>
      idx === realCount - 1 && m.rightBarline === 'double'
        ? { ...m, rightBarline: 'single' as const }
        : m,
    );
    const ghostMeasures = Array.from({ length: ghostCount }, (_, idx) =>
      createEmptyMeasure(trailingTs, {
        leftBarline: 'single',
        rightBarline: idx === ghostCount - 1 ? 'double' : 'single',
      }),
    );
    const augmentedSong = {
      ...displayedSong,
      measures: [...clonedReal, ...ghostMeasures],
    };
    return layoutSongScene(augmentedSong, { ghostFromMeasureIndex: realCount });
  }, [displayedSong, showSyncGhosts, syncGhostEstimatedTotal]);

  const isSinglePageStage = readOnly && stagePageLayout === 'single';
  const clampedStagePage = Math.max(0, Math.min(scene.pages.length - 1, stageCurrentPage));
  const visiblePages = useMemo(() => {
    if (!isSinglePageStage) return scene.pages;
    const single = scene.pages[clampedStagePage];
    return single ? [single] : scene.pages.slice(0, 1);
  }, [isSinglePageStage, scene.pages, clampedStagePage]);

  // Keep total page count synchronized with store for stage page navigation
  useEffect(() => {
    if (readOnly) {
      setStageTotalPages(scene.pages.length);
    }
  }, [readOnly, scene.pages.length, setStageTotalPages]);

  // Click + Drag selection anchor (tracks start coordinates so dragging >=6px inside 1 measure selects that whole measure!)
  const dragSelectRef = useRef<{
    measureIndex: number;
    startX: number;
    startY: number;
    activated: boolean;
  } | null>(null);
  // Touch tap vs scroll vs long-press measure selection state (preserves native vertical scrolling on touch!)
  const touchSlotTapRef = useRef<{
    pointerId: number;
    measureIndex: number;
    sourceMeasureIndex: number;
    slotIndex: number;
    beat: number;
    startX: number;
    startY: number;
    moved: boolean;
    longPressed: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);
  const activateSlotRef = useRef<
    (measureIndex: number, slotIndex: number, beat: number, shiftKey: boolean) => void
  >(() => {});
  // Click + Drag barline resize state
  const barlineDragRef = useRef<BarlineDragState | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [stageViewport, setStageViewport] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  // Reset scroll position when turning pages in single-page Visualization Mode
  useEffect(() => {
    if (!isSinglePageStage) return;
    const el = containerRef.current;
    if (el) {
      el.scrollLeft = 0;
      el.scrollTop = 0;
    }
  }, [isSinglePageStage, clampedStagePage]);

  // Measure available stage container size in Visualization Mode so the sheet ALWAYS fits 100% on screen
  useEffect(() => {
    if (!readOnly) return;
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageViewport({ w: rect.width, h: rect.height });
      }
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [readOnly]);

  // Ctrl+Scroll / Cmd+Scroll (and trackpad pinch) page zoom in BOTH Editor & Visualization Mode
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const target = el.parentElement ?? el;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const rawStep = -e.deltaY * 0.002;
      const step = Math.max(-0.18, Math.min(0.18, rawStep));
      if (step !== 0) {
        if (readOnly) {
          adjustStageZoom(step);
        } else {
          adjustSheetZoom(step);
        }
      }
    };
    target.addEventListener('wheel', onWheel, { passive: false });
    return () => target.removeEventListener('wheel', onWheel);
  }, [adjustSheetZoom, adjustStageZoom, readOnly]);

  // Two-finger pinch-to-zoom on tablet/smartphone in Visualization Mode:
  // Uses GPU CSS transform scale() during touchmove (zero React/SVG re-renders while pinching!),
  // then commits exact crisp vector `stageZoom` anchored to the pinch midpoint on touchend!
  const stagePinchWrapRef = useRef<HTMLDivElement | null>(null);
  const pinchRef = useRef<{
    startDist: number;
    startZoom: number;
    pendingZoom: number;
  } | null>(null);
  const zoomFocalRef = useRef<{ relX: number; relY: number } | null>(null);

  useEffect(() => {
    if (!readOnly) return;
    const el = containerRef.current;
    if (!el) return;

    const touchDist = (touches: TouchList): number => {
      if (touches.length < 2) return 0;
      return Math.hypot(
        touches[1].clientX - touches[0].clientX,
        touches[1].clientY - touches[0].clientY,
      );
    };

    const updateFocal = (touches: TouchList) => {
      if (touches.length < 2) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const midX = (touches[0].clientX + touches[1].clientX) / 2;
      const midY = (touches[0].clientY + touches[1].clientY) / 2;
      zoomFocalRef.current = {
        relX: Math.max(0, Math.min(rect.width, midX - rect.left)),
        relY: Math.max(0, Math.min(rect.height, midY - rect.top)),
      };
      const wrap = stagePinchWrapRef.current;
      if (wrap) {
        const wRect = wrap.getBoundingClientRect();
        if (wRect.width > 0 && wRect.height > 0) {
          const ox = Math.max(0, Math.min(wRect.width, midX - wRect.left));
          const oy = Math.max(0, Math.min(wRect.height, midY - wRect.top));
          wrap.style.transformOrigin = `${ox.toFixed(1)}px ${oy.toFixed(1)}px`;
        }
      }
    };

    const clearPinchTransform = () => {
      const wrap = stagePinchWrapRef.current;
      if (wrap) {
        wrap.style.transform = '';
        wrap.style.transformOrigin = '';
        wrap.style.willChange = '';
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dist = touchDist(e.touches);
        if (dist > 10) {
          e.preventDefault();
          const currentZoom = useCifraStore.getState().stageZoom;
          updateFocal(e.touches);
          if (stagePinchWrapRef.current) {
            stagePinchWrapRef.current.style.willChange = 'transform';
          }
          pinchRef.current = {
            startDist: dist,
            startZoom: currentZoom,
            pendingZoom: currentZoom,
          };
          onStagePinchStart?.();
        }
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchRef.current) {
        e.preventDefault();
        const dist = touchDist(e.touches);
        if (dist > 10) {
          updateFocal(e.touches);
          const ratio = dist / Math.max(10, pinchRef.current.startDist);
          const clampedZoom = Math.max(
            0.5,
            Math.min(3.0, Math.round(pinchRef.current.startZoom * ratio * 100) / 100),
          );
          pinchRef.current.pendingZoom = clampedZoom;
          const wrap = stagePinchWrapRef.current;
          if (wrap) {
            const visualScale = clampedZoom / Math.max(0.5, pinchRef.current.startZoom);
            wrap.style.transform = `scale(${visualScale.toFixed(4)})`;
          }
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (pinchRef.current && e.touches.length < 2) {
        const finalZoom = pinchRef.current.pendingZoom;
        const startZoom = pinchRef.current.startZoom;
        pinchRef.current = null;
        clearPinchTransform();
        if (Math.abs(finalZoom - startZoom) >= 0.005) {
          setStageZoom(finalZoom);
        }
        queueMicrotask(() => {
          zoomFocalRef.current = null;
        });
        onStagePinchEnd?.();
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    return () => {
      clearPinchTransform();
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [readOnly, setStageZoom, onStagePinchStart, onStagePinchEnd]);

  // Keep viewport anchored smoothly on the pinch midpoint (or viewport center) when stageZoom changes
  const prevStageZoomRef = useRef(stageZoom);
  useEffect(() => {
    const prev = prevStageZoomRef.current;
    prevStageZoomRef.current = stageZoom;
    if (!readOnly || Math.abs(stageZoom - prev) < 0.001) return;
    const el = containerRef.current;
    if (!el) return;
    if (stageZoom <= 1) {
      el.scrollLeft = 0;
      el.scrollTop = 0;
      return;
    }
    const ratio = stageZoom / Math.max(0.5, prev);
    const focalX = zoomFocalRef.current ? zoomFocalRef.current.relX : el.clientWidth / 2;
    const focalY = zoomFocalRef.current ? zoomFocalRef.current.relY : el.clientHeight / 2;
    const cx = el.scrollLeft + focalX;
    const cy = el.scrollTop + focalY;
    el.scrollLeft = Math.max(0, cx * ratio - focalX);
    el.scrollTop = Math.max(0, cy * ratio - focalY);
  }, [readOnly, stageZoom]);

  // Click-and-drag panning in Visualization Mode when zoomed in (stageZoom > 1)
  const stagePanRef = useRef<{
    startX: number;
    startY: number;
    startScrollLeft: number;
    startScrollTop: number;
    moved: boolean;
  } | null>(null);
  const [isStagePanning, setIsStagePanning] = useState(false);

  useEffect(() => {
    if (!readOnly || stageZoom <= 1.001) {
      stagePanRef.current = null;
      setIsStagePanning(false);
      return;
    }

    const onPointerMove = (e: PointerEvent) => {
      const pan = stagePanRef.current;
      const el = containerRef.current;
      if (!pan || !el) return;
      const dx = e.clientX - pan.startX;
      const dy = e.clientY - pan.startY;
      if (!pan.moved && Math.hypot(dx, dy) >= 4) {
        pan.moved = true;
        setIsStagePanning(true);
      }
      if (pan.moved) {
        e.preventDefault();
        el.scrollLeft = pan.startScrollLeft - dx;
        el.scrollTop = pan.startScrollTop - dy;
      }
    };

    const onPointerEnd = () => {
      const pan = stagePanRef.current;
      if (!pan) return;
      const didMove = pan.moved;
      stagePanRef.current = null;
      setIsStagePanning(false);
      if (didMove) {
        onStagePanEnd?.();
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
    };
  }, [readOnly, stageZoom, onStagePanEnd]);
  const [hoveredBarlineIdx, setHoveredBarlineIdx] = useState<number | null>(null);
  const [hoveredSuggestionId, setHoveredSuggestionId] = useState<string | null>(null);
  const [hoveredAnchorTarget, setHoveredAnchorTarget] = useState<{
    measureIndex: number;
    slotIndex: number;
    beat: number;
  } | null>(null);
  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const secChordInputRef = useRef<HTMLInputElement | null>(null);

  // Clear anchor hover badge whenever Anchor Picking mode ends
  useEffect(() => {
    if (!pickingAnchor) {
      setHoveredAnchorTarget(null);
    }
  }, [pickingAnchor]);

  // Preserve the sheet's scroll container position across focus/blur/unmount transitions
  // (prevents WebKit/WKWebView & Chromium from jumping scrollTop upward when clicking a measure to finish text editing)
  const preserveSheetScroll = (action: () => void) => {
    const scroller = containerRef.current?.closest('main') ?? containerRef.current?.parentElement;
    if (!scroller) {
      action();
      return;
    }
    const savedTop = scroller.scrollTop;
    const savedLeft = scroller.scrollLeft;
    let userScrolled = false;
    const onUserScrollIntent = () => {
      userScrolled = true;
    };
    scroller.addEventListener('wheel', onUserScrollIntent, { passive: true, once: true });
    scroller.addEventListener('touchmove', onUserScrollIntent, { passive: true, once: true });

    const restore = () => {
      if (userScrolled) return;
      if (scroller.scrollTop !== savedTop) scroller.scrollTop = savedTop;
      if (scroller.scrollLeft !== savedLeft) scroller.scrollLeft = savedLeft;
    };

    action();
    restore();
    queueMicrotask(restore);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        restore();
        requestAnimationFrame(() => {
          restore();
          scroller.removeEventListener('wheel', onUserScrollIntent);
          scroller.removeEventListener('touchmove', onUserScrollIntent);
        });
      });
    } else {
      scroller.removeEventListener('wheel', onUserScrollIntent);
      scroller.removeEventListener('touchmove', onUserScrollIntent);
    }
  };

  // Auto-focus inline on-sheet text input whenever opened or repositioned (↑/↓)
  useEffect(() => {
    if (inlineTextEdit) {
      const timer = setTimeout(() => {
        preserveSheetScroll(() => {
          inlineInputRef.current?.focus({ preventScroll: true });
        });
      }, 10);
      return () => clearTimeout(timer);
    }
  }, [inlineTextEdit?.measureIndex, inlineTextEdit?.annotationId, inlineTextEdit?.position]);

  // Auto-focus inline secondary chord input whenever opened or advanced with Tab
  useEffect(() => {
    if (secondaryChordEdit) {
      const timer = setTimeout(() => {
        preserveSheetScroll(() => {
          secChordInputRef.current?.focus({ preventScroll: true });
          secChordInputRef.current?.select();
        });
      }, 10);
      return () => clearTimeout(timer);
    }
  }, [secondaryChordEdit?.measureIndex, secondaryChordEdit?.slotIndex]);

  // Global window pointer listeners for smooth Click+Drag selection, Touch tap/long-press & Barline resizing!
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const touchTap = touchSlotTapRef.current;
      if (touchTap && e.pointerId === touchTap.pointerId) {
        if (!touchTap.longPressed) {
          const dist = Math.hypot(e.clientX - touchTap.startX, e.clientY - touchTap.startY);
          if (dist >= 10) {
            touchTap.moved = true;
            if (touchTap.timer !== null) {
              clearTimeout(touchTap.timer);
              touchTap.timer = null;
            }
          }
        } else if (typeof document !== 'undefined' && typeof document.elementFromPoint === 'function') {
          const el = document.elementFromPoint(e.clientX, e.clientY);
          const slotEl = el?.closest?.('[data-slot-measure]');
          const idxAttr = slotEl?.getAttribute('data-slot-measure');
          if (idxAttr !== null && idxAttr !== undefined) {
            const targetIdx = Number(idxAttr);
            if (Number.isInteger(targetIdx)) {
              setSelectionRange({
                startMeasure: Math.min(touchTap.sourceMeasureIndex, targetIdx),
                endMeasure: Math.max(touchTap.sourceMeasureIndex, targetIdx),
              });
            }
          }
        }
      }

      const drag = dragSelectRef.current;
      if (drag && !drag.activated) {
        const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
        if (dist >= 6) {
          drag.activated = true;
          setSelectionRange({
            startMeasure: drag.measureIndex,
            endMeasure: drag.measureIndex,
          });
        }
      }

      const resize = barlineDragRef.current;
      if (resize) {
        const deltaPx = e.clientX - resize.startClientX;
        const deltaPt = deltaPx * (PAGE_WIDTH / Math.max(100, resize.svgWidthPx));
        const deltaScale = deltaPt / Math.max(24, resize.nominalBarWidth);

        const pushUndo = !resize.pushedUndo;
        resize.pushedUndo = true;

        // Always resize ONLY the measure ending at this barline; all following measures
        // shift together keeping their exact widths!
        const nextScale = Math.max(0.4, Math.min(4.5, resize.startWidthScale + deltaScale));
        setMeasureWidthScales(
          [{ measureIndex: resize.measureIndex, widthScale: nextScale }],
          pushUndo,
        );
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const touchTap = touchSlotTapRef.current;
      if (touchTap && e.pointerId === touchTap.pointerId) {
        if (touchTap.timer !== null) {
          clearTimeout(touchTap.timer);
          touchTap.timer = null;
        }
        const shouldTap = !touchTap.moved && !touchTap.longPressed;
        touchSlotTapRef.current = null;
        if (shouldTap) {
          activateSlotRef.current(touchTap.measureIndex, touchTap.slotIndex, touchTap.beat, false);
        }
      }
      dragSelectRef.current = null;
      barlineDragRef.current = null;
    };

    const onPointerCancel = (e: PointerEvent) => {
      const touchTap = touchSlotTapRef.current;
      if (touchTap && e.pointerId === touchTap.pointerId) {
        if (touchTap.timer !== null) {
          clearTimeout(touchTap.timer);
          touchTap.timer = null;
        }
        touchSlotTapRef.current = null;
      }
      dragSelectRef.current = null;
      barlineDragRef.current = null;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    return () => {
      if (touchSlotTapRef.current?.timer !== null && touchSlotTapRef.current?.timer !== undefined) {
        clearTimeout(touchSlotTapRef.current.timer);
      }
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
    };
  }, [setMeasureWidthScales, setSelectionRange]);

  const activateSlot = (
    measureIndex: number,
    slotIndex: number,
    beat: number,
    shiftKey: boolean,
  ) => {
    preserveSheetScroll(() => {
      // Cleanly blur any active text input (inline sheet text, Inspector, Sidebar) BEFORE unmounting it
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (
        activeEl instanceof HTMLElement &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable)
      ) {
        activeEl.blur();
      }

      // Commit any active inline text or secondary chord edit if blur didn't already commit it
      const latest = useCifraStore.getState();
      if (latest.inlineTextEdit) {
        commitInlineTextEdit();
      }
      if (latest.secondaryChordEdit) {
        commitSecondaryChordEdit(false);
      }
      if (latest.staffEdit) {
        closeStaffEdit();
      }
      if (selectedNavJumpMeasure !== null) {
        setSelectedNavJumpMeasure(null);
      }

      if (pickingAnchor) {
        if (linearView) {
          anchorSyncToUnrolledIndex(measureIndex, Math.floor(beat));
        } else {
          anchorSyncToMeasure(measureIndex, Math.floor(beat));
        }
        return;
      }

      // In Linear View, map clicked real bar back to its source measure in song.measures
      const sourceMeasureIndex =
        linearView && linearSteps ? (linearSteps[measureIndex]?.measureIndex ?? measureIndex) : measureIndex;

      if (rhythmEdit) {
        retargetRhythmEdit(sourceMeasureIndex, slotIndex);
      } else {
        setCursor({ measureIndex: sourceMeasureIndex, slotIndex }, !linearView && shiftKey);
      }

      if (syncMode === 'active' && audioController && song.audio?.syncMap) {
        const targetMs = linearView
          ? getAudioTimeForUnrolledPosition(
              song.measures,
              song.meta.timeSignature,
              song.audio.syncMap,
              measureIndex,
              beat,
            )
          : getAudioTimeForPosition(
              song.measures,
              song.meta.timeSignature,
              song.audio.syncMap,
              measureIndex,
              beat,
            );
        if (targetMs !== null) {
          // Add +12ms interior nudge so audio hardware frame rounding never lands 0.2ms before the beat boundary
          audioController.seekToMs(targetMs + 12);
        }
      }
    });
  };
  activateSlotRef.current = activateSlot;

  const handleSlotPointerDown = (
    e: React.PointerEvent,
    measureIndex: number,
    slotIndex: number,
    beat: number,
  ) => {
    if (e.button !== 0) return;

    // On touch devices (tablets/smartphones), do NOT call preventDefault() or start drag-select
    // on pointerdown so native vertical scrolling stays silky smooth! Clean taps select the slot
    // on pointerup, while holding stationary for 380ms starts measure-range selection.
    if (e.pointerType === 'touch') {
      if (touchSlotTapRef.current?.timer !== null && touchSlotTapRef.current?.timer !== undefined) {
        clearTimeout(touchSlotTapRef.current.timer);
      }
      const sourceMeasureIndex =
        linearView && linearSteps ? (linearSteps[measureIndex]?.measureIndex ?? measureIndex) : measureIndex;
      const tapState = {
        pointerId: e.pointerId,
        measureIndex,
        sourceMeasureIndex,
        slotIndex,
        beat,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        longPressed: false,
        timer: null as ReturnType<typeof setTimeout> | null,
      };
      if (!linearView && !pickingAnchor) {
        tapState.timer = setTimeout(() => {
          if (touchSlotTapRef.current !== tapState || tapState.moved) return;
          tapState.longPressed = true;
          tapState.timer = null;
          setSelectionRange({
            startMeasure: sourceMeasureIndex,
            endMeasure: sourceMeasureIndex,
          });
          try {
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
              navigator.vibrate(15);
            }
          } catch {
            // ignore
          }
        }, 380);
      }
      touchSlotTapRef.current = tapState;
      return;
    }

    e.stopPropagation();
    // Prevent browser focus/scroll jump when clicking an SVG slot while a text input is focused
    e.preventDefault();

    // Begin click+drag measure selection (Normal View only, mouse/pen)
    if (!linearView && !pickingAnchor) {
      dragSelectRef.current = {
        measureIndex,
        startX: e.clientX,
        startY: e.clientY,
        activated: false,
      };
    }

    activateSlot(measureIndex, slotIndex, beat, e.shiftKey);
  };

  const handleMeasurePointerEnter = (measureIndex: number) => {
    const drag = dragSelectRef.current;
    if (!drag) return;
    drag.activated = true;
    setSelectionRange({
      startMeasure: Math.min(drag.measureIndex, measureIndex),
      endMeasure: Math.max(drag.measureIndex, measureIndex),
    });
  };

  const handleBarlinePointerDown = (e: React.PointerEvent, mbox: MeasureHitBox) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();

    const svgEl = (e.currentTarget as SVGElement).ownerSVGElement;
    const svgWidthPx = svgEl ? svgEl.getBoundingClientRect().width : 780;
    const m = song.measures[mbox.measureIndex];

    barlineDragRef.current = {
      measureIndex: mbox.measureIndex,
      startClientX: e.clientX,
      startWidthScale: m?.widthScale ?? 1.0,
      nominalBarWidth: mbox.nominalBarWidth,
      svgWidthPx,
      pushedUndo: false,
    };
  };

  const handleBarlineDoubleClick = (e: React.MouseEvent, mbox: MeasureHitBox) => {
    e.stopPropagation();
    setMeasureWidthScales([{ measureIndex: mbox.measureIndex, widthScale: 1.0 }], true);
    showToast(`Largura do compasso ${mbox.measureIndex + 1} restaurada`);
  };

  const renderPage = (page: RenderPage) => {
    // Compute floating smart pattern suggestions & yellow span lines for this page (Normal editor mode only)
    const pageSuggestions =
      !readOnly && !linearView && !pickingAnchor && !ghostSectionPaste
        ? layoutPageSuggestions(page, liveSuggestions)
        : [];

    // Locate MeasureHitBox for active inline text edit if it belongs on this page
    const activeInlineBox =
      inlineTextEdit !== null
        ? page.measureBoxes.find((mb) => mb.measureIndex === inlineTextEdit.measureIndex) ?? null
        : null;

    let inlineLeftPct = 0;
    let inlineTopPct = 0;
    if (activeInlineBox && inlineTextEdit) {
      const m = song.measures[inlineTextEdit.measureIndex];
      const existingAnnBox = inlineTextEdit.annotationId
        ? activeInlineBox.annotations.find((ab) => ab.annotationId === inlineTextEdit.annotationId)
        : undefined;
      const isRepeatCountEdit =
        m?.rightBarline === 'repeat-end' &&
        parseNavJumpText(inlineTextEdit.text) === null &&
        parseRepeatCountText(inlineTextEdit.text) !== null;
      const slotCount = Math.max(1, activeInlineBox.slots.length);
      const slotTarget =
        activeInlineBox.slots[
          Math.min(slotCount - 1, Math.max(0, Math.floor(inlineTextEdit.beat - 1)))
        ] ?? activeInlineBox.slots[0];
      const rawAnnX = slotTarget ? slotTarget.x : activeInlineBox.x + 4;
      let clearX = activeInlineBox.x;
      if (m?.section) {
        const badgeW = m.section.length > 1 ? 23 : 18;
        clearX = Math.max(clearX, activeInlineBox.x - 1 + badgeW + 4.5);
      }
      if (m?.volta !== undefined || (m?.voltas && m.voltas.length > 0)) {
        const voltaOrigin = m.section ? activeInlineBox.x + (m.section.length > 1 ? 23 : 18) + 3.5 : activeInlineBox.x;
        const voltaCount = m.voltas && m.voltas.length > 0 ? m.voltas.length : 1;
        clearX = Math.max(clearX, voltaOrigin + 18.5 + (voltaCount - 1) * 12);
      }
      if (m?.navMarkers?.includes('segno') || m?.navMarkers?.includes('coda')) {
        const leftMarkerX = m.section ? activeInlineBox.x + 24 : activeInlineBox.x + 7;
        clearX = Math.max(clearX, leftMarkerX + 11);
      }
      const annX = isRepeatCountEdit
        ? existingAnnBox
          ? existingAnnBox.x
          : Math.max(activeInlineBox.x, activeInlineBox.x + activeInlineBox.width - 36)
        : inlineTextEdit.position === 'below'
          ? rawAnnX
          : Math.max(rawAnnX, clearX);
      const annY = isRepeatCountEdit
        ? inlineTextEdit.position === 'below'
          ? activeInlineBox.y + activeInlineBox.height - 2
          : activeInlineBox.y - 11
        : inlineTextEdit.position === 'below'
          ? activeInlineBox.y + activeInlineBox.height + 2
          : activeInlineBox.y - 14;
      inlineLeftPct = Math.min(78, (annX / page.width) * 100);
      inlineTopPct = (annY / page.height) * 100;
    }

    // Locate MeasureHitBox for active inline secondary chord edit (Ctrl+K)
    const activeSecBox =
      secondaryChordEdit !== null
        ? page.measureBoxes.find((mb) => mb.measureIndex === secondaryChordEdit.measureIndex) ?? null
        : null;
    let secLeftPct = 0;
    let secTopPct = 0;
    if (activeSecBox && secondaryChordEdit) {
      const m = song.measures[secondaryChordEdit.measureIndex];
      const slotTarget =
        activeSecBox.slots[
          Math.min(activeSecBox.slots.length - 1, Math.max(0, secondaryChordEdit.slotIndex))
        ] ?? activeSecBox.slots[0];
      const rawSecX = slotTarget ? slotTarget.x : activeSecBox.x + 4;
      let clearX = activeSecBox.x;
      if (m?.section) clearX = Math.max(clearX, activeSecBox.x - 1 + (m.section.length > 1 ? 23 : 18) + 4.5);
      if (m?.volta !== undefined || (m?.voltas && m.voltas.length > 0)) {
        const voltaOrigin = m.section ? activeSecBox.x + (m.section.length > 1 ? 23 : 18) + 3.5 : activeSecBox.x;
        const voltaCount = m.voltas && m.voltas.length > 0 ? m.voltas.length : 1;
        clearX = Math.max(clearX, voltaOrigin + 18.5 + (voltaCount - 1) * 12);
      }
      const secX = Math.max(rawSecX, clearX);
      secLeftPct = (secX / page.width) * 100;
      secTopPct = ((activeSecBox.y - 2) / page.height) * 100;
    }

    // In Visualization Mode (readOnly), trim unused bottom whitespace below the lowest musical content
    // using the exact same shared helper as PDF export so screen and PDF match 1:1!
    const effectivePageHeight = readOnly
      ? computeTrimmedPageHeight(page, scene.pages.length)
      : page.height;
    const basePageWidthPx = 840;
    const scaledPageWidthPx = Math.round(basePageWidthPx * sheetZoom);

    let pageStyle: React.CSSProperties;
    if (readOnly) {
      const pageCount = isSinglePageStage ? 1 : Math.max(1, scene.pages.length);
      const gapTotal = (pageCount - 1) * 12;
      const availW = Math.max(0, stageViewport.w - 16 - gapTotal) / pageCount;
      const availH = Math.max(0, stageViewport.h - 16);
      if (availW > 40 && availH > 40) {
        const scale = Math.min(availW / page.width, availH / effectivePageHeight) * stageZoom;
        pageStyle = {
          width: `${Math.floor(page.width * scale)}px`,
          height: `${Math.floor(effectivePageHeight * scale)}px`,
        };
      } else {
        pageStyle = {
          aspectRatio: `${page.width} / ${effectivePageHeight}`,
          height: `${Math.round(stageZoom * 100)}%`,
          width: 'auto',
          ...(stageZoom <= 1 ? { maxWidth: '100%', maxHeight: '100%' } : {}),
        };
      }
    } else {
      pageStyle = {
        width:
          sheetZoom > 1 ? `${scaledPageWidthPx}px` : `min(100%, ${scaledPageWidthPx}px)`,
        aspectRatio: `${page.width} / ${page.height}`,
      };
    }

    const paperThemeFilterClass = !readOnly
      ? ''
      : stagePaperTheme === 'dark'
        ? '[filter:invert(0.91)_hue-rotate(180deg)_contrast(1.06)]'
        : stagePaperTheme === 'warm'
          ? '[filter:brightness(0.78)_sepia(0.52)_saturate(1.42)_contrast(1.03)]'
          : '';
    const paperContainerBg = !readOnly
      ? 'bg-white'
      : stagePaperTheme === 'dark'
        ? 'bg-[#171717] ring-1 ring-white/10'
        : stagePaperTheme === 'warm'
          ? 'bg-[#f4ddb4]'
          : 'bg-white';

    return (
      <div
        key={page.pageIndex}
        data-testid="sheet-page"
        data-paper-theme={readOnly ? stagePaperTheme : 'white'}
        className={`relative mx-auto shrink-0 rounded-[4px] ${paperContainerBg} shadow-[0_12px_36px_rgba(0,0,0,0.45)] overflow-hidden`}
        style={pageStyle}
      >
        <svg
          viewBox={`0 0 ${page.width} ${effectivePageHeight}`}
          className={`h-full w-full block select-none transition-[filter] duration-200 ${paperThemeFilterClass}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* 1. Pure Vector Sheet Paper + Optional Stage Form Highlighter Layer + Ink Layer */}
          <g pointerEvents="none">
            {page.primitives[0] && renderSvgPrimitive(page.primitives[0], 0)}
            {readOnly &&
              formHighlightSwatch &&
              page.formHighlights &&
              page.formHighlights.length > 0 && (() => {
                const visibleHighlights = page.formHighlights.filter(
                  (box) => formHighlightGroups[box.category],
                );
                if (visibleHighlights.length === 0) return null;
                return (
                  <g
                    data-testid="form-highlights-layer"
                    data-color={formHighlightSwatch.id}
                  >
                    {visibleHighlights.map((box, hIdx) => (
                      <path
                        key={hIdx}
                        data-testid="form-highlight-stroke"
                        data-kind={box.kind}
                        data-category={box.category}
                        d={buildHighlighterStrokePath(box)}
                        fill={formHighlightSwatch.fill}
                        fillOpacity={formHighlightSwatch.opacity}
                      />
                    ))}
                  </g>
                );
              })()}
            {page.primitives
              .slice(1)
              .map((prim, idx) => renderSvgPrimitive(prim, idx + 1, effectivePageHeight))}
            {page.ghostPrimitives && page.ghostPrimitives.length > 0 && (
              <g opacity={0.5} data-testid="ghost-measures-layer">
                {page.ghostPrimitives.map((prim, idx) => renderSvgPrimitive(prim, idx))}
              </g>
            )}
          </g>

          {/* 2. Interactive Editor Overlay Layer (Hidden completely in Read-Only Visualization Mode!) */}
          {!readOnly && (
          <g>
            {page.measureBoxes.map((mbox) => {
              const sourceMeasureIdx =
                linearView && linearSteps
                  ? (linearSteps[mbox.measureIndex]?.measureIndex ?? mbox.measureIndex)
                  : mbox.measureIndex;
              const isSelected =
                !linearView &&
                selection !== null &&
                mbox.measureIndex >= selection.startMeasure &&
                mbox.measureIndex <= selection.endMeasure;
              const isCurrentMeasure = linearView
                ? syncMode === 'active' && activeSyncPosition !== null
                  ? activeSyncPosition.unrolledIndex === mbox.measureIndex
                  : cursor.measureIndex === sourceMeasureIdx
                : cursor.measureIndex === mbox.measureIndex;
              const isGhostTarget =
                !linearView &&
                ghostSectionPaste !== null &&
                mbox.measureIndex >= ghostSectionPaste.targetMeasureIndex &&
                mbox.measureIndex <
                  ghostSectionPaste.targetMeasureIndex + ghostSectionPaste.sourceMeasures.length;
              const isHoveredBarline =
                !linearView && !pickingAnchor && hoveredBarlineIdx === mbox.measureIndex;
              const isHoveredAnchorMeasure =
                pickingAnchor && hoveredAnchorTarget?.measureIndex === mbox.measureIndex;
              const isSyncRecordingMode = !linearView && syncMode === 'recording';
              const isSyncCheckpoint = isSyncRecordingMode && checkpointMeasureSet.has(mbox.measureIndex);
              const isSyncInterpolated =
                isSyncRecordingMode &&
                !isSyncCheckpoint &&
                syncedMeasureRange !== null &&
                mbox.measureIndex >= syncedMeasureRange.min &&
                mbox.measureIndex <= syncedMeasureRange.max;
              const isHoveredSyncMeasure =
                isSyncRecordingMode && hoveredSyncRecordMeasure === mbox.measureIndex;

              if (isSyncRecordingMode) {
                return (
                  <g
                    key={mbox.measureIndex}
                    data-testid={`sync-record-measure-${mbox.measureIndex}`}
                    data-ghost={mbox.isGhost ? 'true' : 'false'}
                    className="cursor-pointer"
                    onPointerEnter={() => setHoveredSyncRecordMeasure(mbox.measureIndex)}
                    onPointerLeave={() =>
                      setHoveredSyncRecordMeasure((prev) =>
                        prev === mbox.measureIndex ? null : prev,
                      )
                    }
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      e.preventDefault();
                      const nowMs = audioController
                        ? audioController.getCurrentTimeMs()
                        : useCifraStore.getState().audioRuntime.currentTimeMs;
                      recordSyncMeasureClick(mbox.measureIndex, nowMs);
                    }}
                  >
                    <rect
                      x={mbox.x + 0.5}
                      y={mbox.y - 3}
                      width={Math.max(1, mbox.width - 1)}
                      height={mbox.height + 6}
                      rx={3}
                      fill={
                        isHoveredSyncMeasure
                          ? 'rgba(14, 165, 233, 0.22)'
                          : isSyncCheckpoint
                            ? 'rgba(14, 165, 233, 0.14)'
                            : isSyncInterpolated
                              ? 'rgba(16, 185, 129, 0.10)'
                              : 'transparent'
                      }
                      stroke={
                        isHoveredSyncMeasure
                          ? '#0284c7'
                          : isSyncCheckpoint
                            ? '#0284c7'
                            : isSyncInterpolated
                              ? 'rgba(16, 185, 129, 0.45)'
                              : mbox.isGhost
                                ? 'rgba(100, 116, 139, 0.2)'
                                : 'transparent'
                      }
                      strokeWidth={isHoveredSyncMeasure || isSyncCheckpoint ? 1.5 : 0.8}
                      strokeDasharray={
                        isHoveredSyncMeasure || isSyncCheckpoint
                          ? undefined
                          : mbox.isGhost
                            ? '2.5 2.5'
                            : undefined
                      }
                    />
                    {isSyncCheckpoint && (
                      <circle
                        cx={mbox.x + 7}
                        cy={mbox.y + 4}
                        r={3.2}
                        fill="#0284c7"
                        pointerEvents="none"
                      />
                    )}
                    {isHoveredSyncMeasure && (
                      <g pointerEvents="none">
                        <rect
                          x={Math.max(
                            4,
                            Math.min(page.width - 48, mbox.x + mbox.width / 2 - 22),
                          )}
                          y={Math.max(2, mbox.y - 15)}
                          width={44}
                          height={11}
                          rx={3}
                          fill="#0284c7"
                        />
                        <text
                          x={Math.max(
                            26,
                            Math.min(page.width - 26, mbox.x + mbox.width / 2),
                          )}
                          y={Math.max(10, mbox.y - 7)}
                          textAnchor="middle"
                          fontFamily="Inter, system-ui, sans-serif"
                          fontWeight={700}
                          fontSize={6.8}
                          fill="#ffffff"
                        >
                          {`c.${mbox.measureIndex + 1}`}
                        </text>
                      </g>
                    )}
                  </g>
                );
              }

              return (
                <g
                  key={mbox.measureIndex}
                  onPointerEnter={() => handleMeasurePointerEnter(mbox.measureIndex)}
                >
                  {/* Range selection highlight (Shift+Arrows OR Click+Drag!) */}
                  {isSelected && (
                    <rect
                      x={mbox.x + 1}
                      y={mbox.y - 2}
                      width={mbox.width - 2}
                      height={mbox.height + 4}
                      rx={3}
                      fill="rgba(59, 130, 246, 0.16)"
                      stroke="rgba(59, 130, 246, 0.6)"
                      strokeWidth={0.95}
                      pointerEvents="none"
                    />
                  )}

                  {/* Anchor picking measure frame (visual only — seamless beat slots below handle 100% of hover & click!) */}
                  {pickingAnchor && (
                    <rect
                      x={mbox.x + 0.5}
                      y={mbox.y - 3}
                      width={Math.max(1, mbox.width - 1)}
                      height={mbox.height + 6}
                      rx={3}
                      fill={
                        isHoveredAnchorMeasure
                          ? 'rgba(16, 185, 129, 0.12)'
                          : 'rgba(16, 185, 129, 0.05)'
                      }
                      stroke={
                        isHoveredAnchorMeasure ? '#059669' : 'rgba(16, 185, 129, 0.55)'
                      }
                      strokeWidth={isHoveredAnchorMeasure ? 1.4 : 0.9}
                      strokeDasharray={isHoveredAnchorMeasure ? undefined : '3 2'}
                      pointerEvents="none"
                    />
                  )}

                  {/* Ghost Section Paste Preview overlay */}
                  {isGhostTarget && ghostSectionPaste && (
                    <g pointerEvents="none">
                      <rect
                        x={mbox.x + 1}
                        y={mbox.y - 1}
                        width={mbox.width - 2}
                        height={mbox.height + 2}
                        rx={3}
                        fill="rgba(245, 158, 11, 0.14)"
                        stroke="rgba(217, 119, 6, 0.6)"
                        strokeWidth={1}
                        strokeDasharray="3 2"
                      />
                      <text
                        x={mbox.x + 7}
                        y={mbox.y + mbox.height * 0.72}
                        fontFamily="CifraChord, sans-serif"
                        fontWeight={500}
                        fontSize={16}
                        fill="rgba(180, 83, 9, 0.55)"
                      >
                        {ghostSectionPaste.sourceMeasures[
                          mbox.measureIndex - ghostSectionPaste.targetMeasureIndex
                        ]?.repeatSymbol === 'one-bar'
                          ? '%'
                          : ghostSectionPaste.sourceMeasures[
                              mbox.measureIndex - ghostSectionPaste.targetMeasureIndex
                            ]?.slots
                              .map((s) => s.rawText)
                              .filter(Boolean)
                              .join(' ')}
                      </text>
                    </g>
                  )}

                  {/* Beat slots interactive targets + cursor + live Audio Sync highlight + Anchor Picking hover */}
                  {mbox.slots.map((sbox, idx) => {
                    const isActiveCursor =
                      isCurrentMeasure && cursor.slotIndex === sbox.slotIndex;
                    const isSyncPlayhead =
                      syncMode === 'active' &&
                      activeSyncPosition !== null &&
                      (linearView
                        ? activeSyncPosition.unrolledIndex === sbox.measureIndex
                        : activeSyncPosition.measureIndex === sbox.measureIndex) &&
                      activeSyncPosition.slotIndex === sbox.slotIndex;
                    const isHoveredAnchorSlot =
                      pickingAnchor &&
                      hoveredAnchorTarget?.measureIndex === sbox.measureIndex &&
                      hoveredAnchorTarget?.slotIndex === sbox.slotIndex;

                    // Seamless edge-to-edge hit geometry in Anchor Picking mode so 100% of every measure
                    // (including barline margins & inter-slot gaps) shows pointer hand and highlights its beat!
                    const prevSlot = idx > 0 ? mbox.slots[idx - 1] : null;
                    const nextSlot = idx < mbox.slots.length - 1 ? mbox.slots[idx + 1] : null;
                    const anchorHitX = prevSlot
                      ? (prevSlot.x + prevSlot.width + sbox.x) / 2
                      : mbox.x;
                    const anchorHitRight = nextSlot
                      ? (sbox.x + sbox.width + nextSlot.x) / 2
                      : mbox.x + mbox.width;
                    const hitX = pickingAnchor ? anchorHitX : sbox.x;
                    const hitWidth = pickingAnchor
                      ? Math.max(1, anchorHitRight - anchorHitX)
                      : sbox.width;
                    const hitY = pickingAnchor ? mbox.y - 4 : sbox.y - 2;
                    const hitHeight = pickingAnchor ? mbox.height + 8 : sbox.height + 4;

                    return (
                      <g
                        key={sbox.slotIndex}
                        data-testid={
                          pickingAnchor
                            ? `anchor-slot-${sbox.measureIndex}-${sbox.slotIndex}`
                            : undefined
                        }
                        className={pickingAnchor ? 'cursor-pointer' : 'cursor-text'}
                        style={pickingAnchor ? { cursor: 'pointer' } : undefined}
                        onPointerEnter={() => {
                          if (pickingAnchor) {
                            setHoveredAnchorTarget({
                              measureIndex: sbox.measureIndex,
                              slotIndex: sbox.slotIndex,
                              beat: sbox.beat,
                            });
                          }
                        }}
                        onPointerMove={() => {
                          if (
                            pickingAnchor &&
                            (hoveredAnchorTarget?.measureIndex !== sbox.measureIndex ||
                              hoveredAnchorTarget?.slotIndex !== sbox.slotIndex)
                          ) {
                            setHoveredAnchorTarget({
                              measureIndex: sbox.measureIndex,
                              slotIndex: sbox.slotIndex,
                              beat: sbox.beat,
                            });
                          }
                        }}
                        onPointerLeave={() => {
                          if (pickingAnchor) {
                            setHoveredAnchorTarget((prev) =>
                              prev &&
                              prev.measureIndex === sbox.measureIndex &&
                              prev.slotIndex === sbox.slotIndex
                                ? null
                                : prev,
                            );
                          }
                        }}
                        onPointerDown={(e) =>
                          handleSlotPointerDown(e, sbox.measureIndex, sbox.slotIndex, sbox.beat)
                        }
                      >
                        <rect
                          data-slot-measure={sbox.measureIndex}
                          x={hitX}
                          y={hitY}
                          width={hitWidth}
                          height={hitHeight}
                          fill="transparent"
                          className={pickingAnchor ? 'cursor-pointer' : 'cursor-text'}
                          style={pickingAnchor ? { cursor: 'pointer' } : undefined}
                        />

                        {/* Subtle beat divider inside hovered measure when picking an anchor */}
                        {isHoveredAnchorMeasure && idx > 0 && (
                          <line
                            x1={anchorHitX}
                            y1={mbox.y}
                            x2={anchorHitX}
                            y2={mbox.y + mbox.height}
                            stroke="rgba(5, 150, 105, 0.35)"
                            strokeWidth={0.8}
                            strokeDasharray="2 2"
                            pointerEvents="none"
                          />
                        )}

                        {/* Crisp beat highlight + indicator pill when hovering a beat to anchor */}
                        {isHoveredAnchorSlot && (
                          <g pointerEvents="none" data-testid="anchor-hover-highlight">
                            <rect
                              x={hitX + 0.5}
                              y={mbox.y - 2.5}
                              width={Math.max(2, hitWidth - 1)}
                              height={mbox.height + 5}
                              rx={3}
                              fill="rgba(16, 185, 129, 0.32)"
                              stroke="#059669"
                              strokeWidth={1.8}
                            />
                            <rect
                              x={Math.max(
                                4,
                                Math.min(page.width - 42, hitX + hitWidth / 2 - 19),
                              )}
                              y={Math.max(2, mbox.y - 15)}
                              width={38}
                              height={11}
                              rx={3}
                              fill="#059669"
                            />
                            <text
                              x={Math.max(
                                23,
                                Math.min(page.width - 23, hitX + hitWidth / 2),
                              )}
                              y={Math.max(10, mbox.y - 7)}
                              textAnchor="middle"
                              fontFamily="Inter, system-ui, sans-serif"
                              fontWeight={700}
                              fontSize={6.8}
                              fill="#ffffff"
                            >
                              {`c.${sbox.measureIndex + 1} · t.${Math.floor(sbox.beat)}`}
                            </text>
                          </g>
                        )}

                        {!pickingAnchor && isCurrentMeasure && sbox.slotIndex > 0 && (() => {
                          const isMainBeat = Math.abs(sbox.beat - Math.round(sbox.beat)) < 0.02;
                          return (
                            <line
                              x1={sbox.x}
                              y1={sbox.y + (isMainBeat ? 2.5 : 5)}
                              x2={sbox.x}
                              y2={sbox.y + sbox.height - (isMainBeat ? 2.5 : 5)}
                              stroke={
                                isMainBeat
                                  ? 'rgba(245, 158, 11, 0.50)'
                                  : 'rgba(245, 158, 11, 0.25)'
                              }
                              strokeWidth={isMainBeat ? 0.9 : 0.65}
                              strokeDasharray={isMainBeat ? '2.5 2' : '1.5 2'}
                              pointerEvents="none"
                            />
                          );
                        })()}

                        {isSyncPlayhead && (
                          <rect
                            x={sbox.x - 1}
                            y={sbox.y - 2}
                            width={sbox.width + 2}
                            height={sbox.height + 4}
                            rx={3}
                            fill="rgba(16, 185, 129, 0.24)"
                            stroke="#059669"
                            strokeWidth={1.6}
                            pointerEvents="none"
                          />
                        )}

                        {isActiveCursor && !pickingAnchor && (
                          <>
                            <rect
                              x={sbox.x - 1}
                              y={sbox.y - 2}
                              width={sbox.width + 2}
                              height={sbox.height + 4}
                              rx={3}
                              fill={
                                isSyncPlayhead
                                  ? 'rgba(16, 185, 129, 0.28)'
                                  : 'rgba(245, 158, 11, 0.16)'
                              }
                              stroke={isSyncPlayhead ? '#059669' : '#d97706'}
                              strokeWidth={1.3}
                              pointerEvents="none"
                            />
                            <rect
                              x={sbox.x + 1}
                              y={sbox.y + sbox.height + 1.5}
                              width={Math.max(6, sbox.width - 2)}
                              height={2.2}
                              rx={1}
                              fill={isSyncPlayhead ? '#059669' : '#d97706'}
                              className="cifra-caret"
                              pointerEvents="none"
                            />
                          </>
                        )}
                      </g>
                    );
                  })}

                  {/* Clickable existing text annotations (disabled during Anchor Picking so nothing steals hover/click) */}
                  {!pickingAnchor &&
                    mbox.annotations.map((abox) => {
                      const isEditingThis =
                        inlineTextEdit?.annotationId === abox.annotationId &&
                        inlineTextEdit.measureIndex === abox.measureIndex;
                      if (isEditingThis) {
                        return (
                          <rect
                            key={abox.annotationId}
                            x={abox.x}
                            y={abox.y}
                            width={abox.width + 8}
                            height={abox.height}
                            fill="#ffffff"
                          />
                        );
                      }
                      return (
                        <rect
                          key={abox.annotationId}
                          data-testid={`ann-hit-${abox.measureIndex}`}
                          x={abox.x}
                          y={abox.y}
                          width={abox.width}
                          height={abox.height}
                          rx={2}
                          fill="transparent"
                          className="cursor-text hover:fill-amber-400/20"
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            startInlineTextEdit(abox.measureIndex, abox.annotationId);
                          }}
                        />
                      );
                    })}

                  {/* Interactive tablature rhythmic annotations: click any figure to edit in-place, Shift+click/drag for multi-select, click background to append at end */}
                  {!linearView &&
                    !pickingAnchor &&
                    (mbox.rhythmBoxes ?? []).map((rbox) => {
                      const isSelectedRhythm =
                        rhythmEdit?.rhythmId === rbox.rhythmId &&
                        rhythmEdit.measureIndex === rbox.measureIndex;
                      const showAppendCaret =
                        isSelectedRhythm &&
                        rhythmEdit?.selectedEventIndex === null &&
                        !rhythmEdit?.selection;
                      return (
                        <g key={rbox.rhythmId}>
                          {/* Block background target: click = focus & append at end; double-click = select all figures in this block */}
                          <rect
                            data-testid={`rhythm-hit-${rbox.measureIndex}`}
                            x={rbox.x}
                            y={rbox.y}
                            width={Math.max(rbox.width, rbox.nextCaretX - rbox.x + 8)}
                            height={rbox.height}
                            rx={2.5}
                            fill={isSelectedRhythm ? 'rgba(245, 158, 11, 0.09)' : 'transparent'}
                            stroke={isSelectedRhythm ? 'rgba(217, 119, 6, 0.55)' : 'transparent'}
                            strokeWidth={0.95}
                            className="cursor-pointer hover:fill-amber-400/15"
                            onPointerDown={(e) => {
                              if (e.button !== 0) return;
                              e.stopPropagation();
                              e.preventDefault();
                              if (rhythmEdit) {
                                selectRhythmEvent(rbox.measureIndex, rbox.rhythmId, null, false);
                              } else {
                                startRhythmEdit(rbox.measureIndex, rbox.rhythmId, undefined, null);
                              }
                            }}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              if (!rhythmEdit || rhythmEdit.rhythmId !== rbox.rhythmId) {
                                startRhythmEdit(rbox.measureIndex, rbox.rhythmId, undefined, 0);
                              }
                              selectAllRhythmEvents();
                            }}
                          >
                            <title>
                              Escrita rítmica · Clique numa figura para editar · Clique no espaço vazio para continuar ao fim · Duplo clique seleciona tudo
                            </title>
                          </rect>

                          {/* Individual rhythmic figure hit targets (mirroring Ossia staff interaction!) */}
                          {rbox.events.map((evBox) => {
                            const isSelectedEv = selectedRhythmEventKeys.has(
                              `${rbox.measureIndex}:${rbox.rhythmId}:${evBox.eventIndex}`,
                            );
                            const showInsertBeforeCaret =
                              isSelectedRhythm &&
                              rhythmEdit?.insertMode &&
                              !rhythmEdit?.selection &&
                              rhythmEdit.selectedEventIndex === evBox.eventIndex;
                            return (
                              <g key={evBox.eventId}>
                                <rect
                                  data-testid={`rhythm-event-${rbox.measureIndex}-${evBox.eventIndex}`}
                                  data-rhythm-id={rbox.rhythmId}
                                  data-selected={isSelectedEv ? 'true' : 'false'}
                                  x={evBox.x}
                                  y={evBox.y}
                                  width={evBox.width}
                                  height={evBox.height}
                                  rx={2.5}
                                  fill={
                                    isSelectedEv
                                      ? showInsertBeforeCaret
                                        ? 'rgba(245, 158, 11, 0.14)'
                                        : 'rgba(245, 158, 11, 0.30)'
                                      : 'transparent'
                                  }
                                  stroke={isSelectedEv ? '#d97706' : 'transparent'}
                                  strokeWidth={isSelectedEv ? 1.15 : 0}
                                  className="cursor-pointer hover:fill-amber-400/20"
                                  onPointerDown={(e) => {
                                    if (e.button !== 0) return;
                                    e.stopPropagation();
                                    e.preventDefault();
                                    if (e.shiftKey) {
                                      selectRhythmEvent(
                                        rbox.measureIndex,
                                        rbox.rhythmId,
                                        evBox.eventIndex,
                                        true,
                                      );
                                      return;
                                    }
                                    if (rhythmEdit) {
                                      selectRhythmEvent(
                                        rbox.measureIndex,
                                        rbox.rhythmId,
                                        evBox.eventIndex,
                                        false,
                                      );
                                    } else {
                                      startRhythmEdit(
                                        rbox.measureIndex,
                                        rbox.rhythmId,
                                        undefined,
                                        evBox.eventIndex,
                                      );
                                    }
                                    rhythmDragRef.current = {
                                      anchorMeasure: rbox.measureIndex,
                                      anchorRhythmId: rbox.rhythmId,
                                      anchorEventIndex: evBox.eventIndex,
                                    };
                                  }}
                                  onPointerEnter={() => {
                                    const drag = rhythmDragRef.current;
                                    if (!drag) return;
                                    if (
                                      drag.anchorMeasure !== rbox.measureIndex ||
                                      drag.anchorRhythmId !== rbox.rhythmId ||
                                      drag.anchorEventIndex !== evBox.eventIndex
                                    ) {
                                      selectRhythmEvent(
                                        rbox.measureIndex,
                                        rbox.rhythmId,
                                        evBox.eventIndex,
                                        true,
                                      );
                                    }
                                  }}
                                />
                                {showInsertBeforeCaret && (
                                  <rect
                                    pointerEvents="none"
                                    data-testid="rhythm-insert-before-caret"
                                    x={evBox.x - 1.2}
                                    y={evBox.y}
                                    width={2.2}
                                    height={evBox.height}
                                    rx={1}
                                    fill="#d97706"
                                    className="cifra-caret"
                                  />
                                )}
                              </g>
                            );
                          })}

                          {/* Live blinking amber insertion caret when appending at end of the active rhythm block */}
                          {showAppendCaret && (
                            <rect
                              pointerEvents="none"
                              data-testid="rhythm-append-caret"
                              x={rbox.nextCaretX - 1.1}
                              y={rbox.y}
                              width={2.2}
                              height={rbox.height}
                              rx={1}
                              fill="#d97706"
                              className="cifra-caret"
                            />
                          )}
                        </g>
                      );
                    })}

                  {/* Interactive Occasional Musical Staff (Ossia) click, Shift+click, drag & double-click selection */}
                  {!linearView && !pickingAnchor && mbox.ossiaBox && (() => {
                    const obox = mbox.ossiaBox;
                    const isActiveOssiaBar = staffEdit?.measureIndex === obox.measureIndex;
                    const isWholeBarSelected = selectedStaffMeasureSet.has(obox.measureIndex);
                    return (
                      <g data-testid={`ossia-hit-${obox.measureIndex}`}>
                        {/* Whole staff click target: click = append caret; double-click = select whole bar; Shift+click or drag across bars = multi-bar selection */}
                        <rect
                          data-testid={`ossia-bar-bg-${obox.measureIndex}`}
                          x={obox.x}
                          y={obox.y}
                          width={obox.width}
                          height={obox.height}
                          rx={3}
                          fill={
                            isWholeBarSelected
                              ? 'rgba(245, 158, 11, 0.22)'
                              : isActiveOssiaBar
                                ? 'rgba(245, 158, 11, 0.08)'
                                : 'transparent'
                          }
                          stroke={
                            isWholeBarSelected
                              ? '#d97706'
                              : isActiveOssiaBar
                                ? 'rgba(217, 119, 6, 0.50)'
                                : 'transparent'
                          }
                          strokeWidth={isWholeBarSelected ? 1.35 : 0.9}
                          className="cursor-pointer hover:fill-amber-400/12"
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            e.preventDefault();
                            if (e.shiftKey) {
                              selectStaffMeasure(obox.measureIndex, true);
                              return;
                            }
                            if (staffEdit) {
                              selectStaffEvent(obox.measureIndex, null, false);
                            } else {
                              startStaffEdit(obox.measureIndex, null);
                            }
                            staffDragRef.current = {
                              mode: 'measure',
                              anchorMeasure: obox.measureIndex,
                              anchorEventIndex: null,
                            };
                          }}
                          onPointerEnter={() => {
                            const drag = staffDragRef.current;
                            if (!drag) return;
                            if (drag.mode === 'measure' && obox.measureIndex !== drag.anchorMeasure) {
                              selectStaffMeasure(obox.measureIndex, true);
                            }
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            selectStaffMeasure(obox.measureIndex, false);
                          }}
                        >
                          <title>
                            Clique para editar · Duplo clique seleciona o compasso · Shift+clique ou arraste seleciona vários compassos
                          </title>
                        </rect>

                        {/* Individual event hit targets: click = select note; Shift+click or drag = multi-note selection */}
                        {obox.events.map((evBox) => {
                          const isSelectedEv = selectedStaffEventKeys.has(
                            `${obox.measureIndex}:${evBox.eventIndex}`,
                          );
                          return (
                            <rect
                              key={evBox.eventId}
                              data-testid={`ossia-event-${obox.measureIndex}-${evBox.eventIndex}`}
                              data-selected={isSelectedEv ? 'true' : 'false'}
                              x={evBox.x}
                              y={evBox.y}
                              width={evBox.width}
                              height={evBox.height}
                              rx={2.5}
                              fill={isSelectedEv ? 'rgba(245, 158, 11, 0.30)' : 'transparent'}
                              stroke={isSelectedEv ? '#d97706' : 'transparent'}
                              strokeWidth={1.15}
                              className="cursor-pointer hover:fill-amber-400/20"
                              onPointerDown={(e) => {
                                if (e.button !== 0) return;
                                e.stopPropagation();
                                e.preventDefault();
                                if (e.shiftKey) {
                                  selectStaffEvent(obox.measureIndex, evBox.eventIndex, true);
                                  return;
                                }
                                if (staffEdit) {
                                  selectStaffEvent(obox.measureIndex, evBox.eventIndex, false);
                                } else {
                                  startStaffEdit(obox.measureIndex, evBox.eventIndex);
                                }
                                staffDragRef.current = {
                                  mode: 'event',
                                  anchorMeasure: obox.measureIndex,
                                  anchorEventIndex: evBox.eventIndex,
                                };
                              }}
                              onPointerEnter={() => {
                                const drag = staffDragRef.current;
                                if (!drag) return;
                                if (drag.mode === 'event') {
                                  selectStaffEvent(obox.measureIndex, evBox.eventIndex, true);
                                } else if (
                                  drag.mode === 'measure' &&
                                  obox.measureIndex !== drag.anchorMeasure
                                ) {
                                  selectStaffMeasure(obox.measureIndex, true);
                                }
                              }}
                            />
                          );
                        })}

                        {/* Live amber insertion caret when appending at end of the active staff bar */}
                        {isActiveOssiaBar &&
                          staffEdit?.selectedEventIndex === null &&
                          !staffEdit?.selection && (
                            <g pointerEvents="none" data-testid="ossia-insertion-caret">
                              <rect
                                x={obox.nextCaretX - 1.1}
                                y={obox.staffTopY - 4}
                                width={2.2}
                                height={obox.staffBottomY - obox.staffTopY + 8}
                                rx={1}
                                fill="#d97706"
                                className="cifra-caret"
                              />
                            </g>
                          )}
                      </g>
                    );
                  })()}

                  {/* Live green Audio Sync playhead following staff (ossia) notes & rhythmic conventions */}
                  {syncMode === 'active' &&
                    activeSyncPosition !== null &&
                    !pickingAnchor &&
                    (linearView
                      ? activeSyncPosition.unrolledIndex === mbox.measureIndex
                      : activeSyncPosition.measureIndex === mbox.measureIndex) && (
                      <g pointerEvents="none">
                        {mbox.ossiaBox &&
                          (() => {
                            const obox = mbox.ossiaBox;
                            const activeEvIdx = findActiveTimedEventIndex(
                              obox.events,
                              activeSyncPosition.beatOffsetQ,
                            );
                            if (activeEvIdx < 0) return null;
                            const evBox = obox.events[activeEvIdx];
                            return (
                              <rect
                                data-testid={`ossia-sync-playhead-${mbox.measureIndex}-${evBox.eventIndex}`}
                                x={evBox.x}
                                y={evBox.y}
                                width={evBox.width}
                                height={evBox.height}
                                rx={2.5}
                                fill="rgba(16, 185, 129, 0.28)"
                                stroke="#059669"
                                strokeWidth={1.4}
                              />
                            );
                          })()}

                        {(mbox.rhythmBoxes ?? []).map((rbox) => {
                          const activeEvIdx = findActiveTimedEventIndex(
                            rbox.events,
                            activeSyncPosition.beatOffsetQ,
                          );
                          if (activeEvIdx < 0) return null;
                          const evBox = rbox.events[activeEvIdx];
                          return (
                            <rect
                              key={`rhy-sync-${rbox.rhythmId}`}
                              data-testid={`rhythm-sync-playhead-${mbox.measureIndex}-${rbox.rhythmId}-${evBox.eventIndex}`}
                              x={evBox.x}
                              y={evBox.y}
                              width={evBox.width}
                              height={evBox.height}
                              rx={2.5}
                              fill="rgba(16, 185, 129, 0.28)"
                              stroke="#059669"
                              strokeWidth={1.4}
                            />
                          );
                        })}
                      </g>
                    )}

                  {/* Live insertion caret showing exact beat position where next rhythm figure will be placed */}
                  {!linearView &&
                    !pickingAnchor &&
                    rhythmEdit &&
                    rhythmEdit.rhythmId === null &&
                    rhythmEdit.measureIndex === mbox.measureIndex && (() => {
                      const effTs = getEffectiveTimeSignature(
                        song.measures,
                        song.meta.timeSignature,
                        mbox.measureIndex,
                      );
                      const capQ = Math.max(0.25, measureCapacityInQuarterBeats(effTs));
                      const offsetRatio = Math.max(
                        0,
                        Math.min(1, (rhythmEdit.startBeatOffset ?? 0) / capQ),
                      );
                      const innerLeft = mbox.slots[0]?.x ?? mbox.x + 5;
                      const lastSlot = mbox.slots[mbox.slots.length - 1];
                      const innerWidth = lastSlot
                        ? Math.max(12, lastSlot.x + lastSlot.width - innerLeft)
                        : Math.max(12, mbox.width - 10);
                      const caretX = innerLeft + 5 + offsetRatio * Math.max(12, innerWidth - 11);
                      const caretY =
                        rhythmEdit.position === 'below' ? mbox.y + mbox.height + 2 : mbox.y - 16;
                      return (
                        <g
                          pointerEvents="none"
                          data-testid={`rhythm-insert-caret-${mbox.measureIndex}`}
                        >
                          <rect
                            x={caretX - 4}
                            y={caretY}
                            width={8}
                            height={14}
                            rx={2}
                            fill="rgba(245, 158, 11, 0.22)"
                            stroke="#d97706"
                            strokeWidth={1.1}
                            strokeDasharray="2 1.5"
                          />
                          <line
                            x1={caretX}
                            y1={caretY + 2}
                            x2={caretX}
                            y2={caretY + 12}
                            stroke="#d97706"
                            strokeWidth={1.5}
                            strokeLinecap="round"
                          />
                        </g>
                      );
                    })()}

                  {/* Clickable D.S. / D.C. jump label (disabled during Anchor Picking) */}
                  {!linearView && !pickingAnchor && mbox.navJumpBox && (() => {
                    const njb = mbox.navJumpBox;
                    const isSelectedJump = selectedNavJumpMeasure === njb.measureIndex;
                    return (
                      <g
                        data-testid={`nav-jump-hit-${njb.measureIndex}`}
                        className="cursor-pointer"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setSelectedNavJumpMeasure(isSelectedJump ? null : njb.measureIndex);
                        }}
                      >
                        <title>
                          Clique e use ↑ ou ↓ para mover "{njb.label}" acima ou abaixo da pauta
                        </title>
                        <rect
                          x={njb.x}
                          y={njb.y}
                          width={njb.width}
                          height={njb.height}
                          rx={2.5}
                          fill={isSelectedJump ? 'rgba(245, 158, 11, 0.22)' : 'transparent'}
                          stroke={isSelectedJump ? '#d97706' : 'transparent'}
                          strokeWidth={1.1}
                          className="hover:fill-amber-400/20"
                        />
                      </g>
                    );
                  })()}

                  {/* Interactive Click+Drag Barline Resize Handle (Normal View, hidden during Anchor Picking) */}
                  {!linearView && !pickingAnchor && (
                  <g
                    className="cursor-col-resize"
                    onPointerEnter={() => setHoveredBarlineIdx(mbox.measureIndex)}
                    onPointerLeave={() =>
                      setHoveredBarlineIdx((prev) => (prev === mbox.measureIndex ? null : prev))
                    }
                    onPointerDown={(e) => handleBarlinePointerDown(e, mbox)}
                    onDoubleClick={(e) => handleBarlineDoubleClick(e, mbox)}
                  >
                    <title>
                      Arraste para alterar a largura deste compasso (os seguintes se movem junto · Duplo-clique: restaurar)
                    </title>
                    <rect
                      x={mbox.x + mbox.width - 4.5}
                      y={mbox.y - 3}
                      width={9}
                      height={mbox.height + 6}
                      fill="transparent"
                    />
                    {isHoveredBarline && (
                      <line
                        x1={mbox.x + mbox.width}
                        y1={mbox.y - 4}
                        x2={mbox.x + mbox.width}
                        y2={mbox.y + mbox.height + 4}
                        stroke="#f59e0b"
                        strokeWidth={2.4}
                        pointerEvents="none"
                      />
                    )}
                  </g>
                  )}
                </g>
              );
            })}

            {/* Smart Pattern Suggestion Yellow Span Lines (begin -> end) */}
            {pageSuggestions.map((item) => {
              const isHovered = hoveredSuggestionId === item.suggestion.id;
              const strokeColor = isHovered ? '#d97706' : '#eab308';
              const strokeW = isHovered ? 2.6 : 1.9;
              return (
                <g
                  key={item.suggestion.id}
                  data-suggestion-span={item.suggestion.id}
                  pointerEvents="none"
                >
                  {/* Soft warm yellow wash over all covered measures when hovering the bubble */}
                  {isHovered &&
                    item.coveredBoxes.map((cb) => (
                      <rect
                        key={cb.measureIndex}
                        x={cb.x + 1}
                        y={cb.y - 1}
                        width={Math.max(1, cb.width - 2)}
                        height={cb.height + 2}
                        rx={2.5}
                        fill="rgba(250, 204, 21, 0.16)"
                      />
                    ))}

                  {/* Yellow horizontal span line per visual row + start/end boundary ticks */}
                  {item.segments.map((seg) => (
                    <g key={seg.systemIndex}>
                      <line
                        x1={seg.x1}
                        y1={seg.lineY}
                        x2={seg.x2}
                        y2={seg.lineY}
                        stroke={strokeColor}
                        strokeWidth={strokeW}
                        strokeLinecap="round"
                      />
                      {seg.hasTrueStart && (
                        <>
                          <line
                            x1={seg.x1}
                            y1={seg.lineY}
                            x2={seg.x1}
                            y2={seg.lineY + 5}
                            stroke={strokeColor}
                            strokeWidth={strokeW}
                            strokeLinecap="round"
                          />
                          <circle cx={seg.x1} cy={seg.lineY} r={isHovered ? 2.2 : 1.7} fill={strokeColor} />
                        </>
                      )}
                      {seg.hasTrueEnd && (
                        <>
                          <line
                            x1={seg.x2}
                            y1={seg.lineY}
                            x2={seg.x2}
                            y2={seg.lineY + 5}
                            stroke={strokeColor}
                            strokeWidth={strokeW}
                            strokeLinecap="round"
                          />
                          <circle cx={seg.x2} cy={seg.lineY} r={isHovered ? 2.2 : 1.7} fill={strokeColor} />
                        </>
                      )}
                    </g>
                  ))}

                  {/* Delicate vertical connector stem from yellow line up to the floating bubble */}
                  {item.bubble && (
                    <line
                      x1={item.bubble.stemX}
                      y1={item.bubble.stemBottomY}
                      x2={item.bubble.stemX}
                      y2={item.bubble.anchorY}
                      stroke={strokeColor}
                      strokeWidth={isHovered ? 1.8 : 1.3}
                      strokeLinecap="round"
                    />
                  )}
                </g>
              );
            })}
          </g>
          )}
        </svg>

        {/* Floating Mini-Bubbles for Smart Pattern Suggestions directly above their measures (hidden while picking an anchor) */}
        {!readOnly &&
          !pickingAnchor &&
          pageSuggestions.map((item) => {
            if (!item.bubble) return null;
            const s = item.suggestion;
            const isHovered = hoveredSuggestionId === s.id;
            const leftPct = (item.bubble.anchorX / page.width) * 100;
            const topPct = (item.bubble.anchorY / page.height) * 100;

            return (
              <div
                key={s.id}
                data-testid={`suggestion-bubble-${s.id}`}
                className={`absolute flex items-center gap-0.5 whitespace-nowrap rounded-full border pl-1.5 pr-0.5 py-[2px] text-[10px] font-semibold leading-none transition-all ${
                  isHovered
                    ? 'z-30 border-amber-500 bg-amber-200 text-amber-950 shadow-md scale-[1.03]'
                    : 'z-20 border-amber-400/90 bg-amber-50/95 text-amber-950 shadow-sm hover:border-amber-500 hover:bg-amber-100'
                }`}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  transform: 'translate(-50%, -100%)',
                }}
                onMouseEnter={() => setHoveredSuggestionId(s.id)}
                onMouseLeave={() =>
                  setHoveredSuggestionId((prev) => (prev === s.id ? null : prev))
                }
                onPointerDown={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  title={`${s.title}: ${s.description} — Clique para aprovar`}
                  aria-label={`Aprovar sugestão: ${s.title}`}
                  onClick={() => {
                    setHoveredSuggestionId(null);
                    applySuggestion(s);
                  }}
                  className="inline-flex items-center gap-1 rounded-full pr-0.5 text-amber-950 cursor-pointer"
                >
                  <Sparkles className="h-2.5 w-2.5 shrink-0 text-amber-600" />
                  <span>{item.bubble.label}</span>
                  {s.barsSaved > 0 && (
                    <span className="rounded bg-amber-400/35 px-1 py-[1px] text-[8.5px] font-bold text-amber-900">
                      -{s.barsSaved}c
                    </span>
                  )}
                  <span className="ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-amber-500 text-white hover:bg-emerald-600 transition-colors">
                    <Check className="h-2.5 w-2.5 stroke-[2.8]" />
                  </span>
                </button>
                <button
                  type="button"
                  title="Ignorar esta sugestão"
                  aria-label={`Ignorar sugestão: ${s.title}`}
                  onClick={() => {
                    setHoveredSuggestionId(null);
                    dismissSuggestion(s.id);
                  }}
                  className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full text-amber-700/80 hover:bg-amber-950/10 hover:text-amber-950 transition-colors cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            );
          })}

        {/* Direct On-Sheet Inline Secondary Chord Editor (Ctrl+K · Tab next beat · Enter commit · Touch buttons) */}
        {!readOnly && activeSecBox && secondaryChordEdit && (
          <div
            className="absolute z-30 flex items-center gap-1"
            style={{
              left: `${Math.min(72, secLeftPct)}%`,
              top: `${secTopPct}%`,
              transform: 'translateY(-100%)',
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <input
              ref={secChordInputRef}
              type="text"
              value={secondaryChordEdit.text}
              onChange={(e) => updateSecondaryChordEdit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Tab') {
                  e.preventDefault();
                  preserveSheetScroll(() => commitSecondaryChordEdit(true));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  preserveSheetScroll(() => commitSecondaryChordEdit(false));
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  preserveSheetScroll(() => cancelSecondaryChordEdit());
                }
              }}
              onBlur={() => preserveSheetScroll(() => commitSecondaryChordEdit(false))}
              placeholder="Acorde sec."
              aria-label="Acorde secundário"
              className="min-w-[68px] rounded bg-amber-50/95 px-1.5 py-0.5 text-[16px] sm:text-[12px] font-bold text-neutral-900 placeholder-neutral-400 outline-none ring-1 ring-amber-500 shadow-sm"
              style={{ width: `${Math.max(72, secondaryChordEdit.text.length * 8.5 + 22)}px` }}
            />
            <div className="flex items-center gap-0.5 rounded-md bg-neutral-900/92 p-0.5 text-[10px] font-semibold text-amber-200 shadow-lg ring-1 ring-white/15">
              <button
                type="button"
                data-testid="sec-chord-next-btn"
                title="Avançar para o próximo tempo (Tab)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => preserveSheetScroll(() => commitSecondaryChordEdit(true))}
                className="rounded px-1.5 py-0.5 [@media(hover:none)]:px-2 [@media(hover:none)]:py-1 hover:bg-amber-400 hover:text-neutral-950 transition cursor-pointer"
              >
                Próx ⇥
              </button>
              <button
                type="button"
                data-testid="sec-chord-commit-btn"
                title="Confirmar (Enter)"
                aria-label="Confirmar acorde secundário"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => preserveSheetScroll(() => commitSecondaryChordEdit(false))}
                className="rounded bg-amber-400/20 px-1.5 py-0.5 [@media(hover:none)]:px-2 [@media(hover:none)]:py-1 text-amber-300 hover:bg-amber-400 hover:text-neutral-950 transition cursor-pointer"
              >
                ✓
              </button>
              <button
                type="button"
                data-testid="sec-chord-cancel-btn"
                title="Cancelar (Esc)"
                aria-label="Cancelar acorde secundário"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => preserveSheetScroll(() => cancelSecondaryChordEdit())}
                className="rounded px-1 py-0.5 [@media(hover:none)]:px-1.5 [@media(hover:none)]:py-1 text-neutral-400 hover:bg-rose-500/30 hover:text-rose-200 transition cursor-pointer"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* Direct On-Sheet Inline Text Editor (NO Popup! ↑/↓ or touch toggle moves above/below!) */}
        {!readOnly && activeInlineBox && inlineTextEdit && (
          <div
            className="absolute z-30 flex items-center gap-1"
            style={{
              left: `${Math.min(68, inlineLeftPct)}%`,
              top: `${inlineTopPct}%`,
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <input
              ref={inlineInputRef}
              type="text"
              value={inlineTextEdit.text}
              onChange={(e) => updateInlineTextEdit({ text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  preserveSheetScroll(() => updateInlineTextEdit({ position: 'above' }));
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  preserveSheetScroll(() => updateInlineTextEdit({ position: 'below' }));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  preserveSheetScroll(() => commitInlineTextEdit());
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  preserveSheetScroll(() => cancelInlineTextEdit());
                }
              }}
              onBlur={() => preserveSheetScroll(() => commitInlineTextEdit())}
              placeholder="Texto na pauta..."
              className="min-w-[115px] rounded bg-amber-50/95 px-1.5 py-0.5 text-[16px] sm:text-[13.5px] font-medium text-neutral-900 placeholder-neutral-400 outline-none ring-1 ring-amber-500 shadow-sm"
              style={{ width: `${Math.max(122, inlineTextEdit.text.length * 8.5 + 28)}px` }}
            />
            <div className="flex items-center gap-0.5 rounded-md bg-neutral-900/92 p-0.5 text-[10px] font-semibold text-amber-200 shadow-lg ring-1 ring-white/15">
              <button
                type="button"
                data-testid="inline-text-pos-toggle"
                title="Alternar texto acima ou abaixo do compasso (↑/↓)"
                aria-label="Alternar posição do texto acima ou abaixo"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() =>
                  preserveSheetScroll(() =>
                    updateInlineTextEdit({
                      position: inlineTextEdit.position === 'above' ? 'below' : 'above',
                    }),
                  )
                }
                className="whitespace-nowrap rounded px-1.5 py-0.5 [@media(hover:none)]:px-2 [@media(hover:none)]:py-1 hover:bg-amber-400 hover:text-neutral-950 transition cursor-pointer"
              >
                {inlineTextEdit.position === 'above' ? '↑ acima' : '↓ abaixo'}
              </button>
              <button
                type="button"
                data-testid="inline-text-commit-btn"
                title="Confirmar texto (Enter)"
                aria-label="Confirmar texto"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => preserveSheetScroll(() => commitInlineTextEdit())}
                className="rounded bg-amber-400/20 px-1.5 py-0.5 [@media(hover:none)]:px-2 [@media(hover:none)]:py-1 text-amber-300 hover:bg-amber-400 hover:text-neutral-950 transition cursor-pointer"
              >
                ✓
              </button>
              <button
                type="button"
                data-testid="inline-text-cancel-btn"
                title="Cancelar texto (Esc)"
                aria-label="Cancelar texto"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => preserveSheetScroll(() => cancelInlineTextEdit())}
                className="rounded px-1 py-0.5 [@media(hover:none)]:px-1.5 [@media(hover:none)]:py-1 text-neutral-400 hover:bg-rose-500/30 hover:text-rose-200 transition cursor-pointer"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* Ghost Section Paste Action Banner */}
        {!readOnly && page.pageIndex === 0 && ghostSectionPaste && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded-full bg-amber-950/95 border border-amber-500/60 px-3.5 py-1.5 text-xs text-amber-100 shadow-lg backdrop-blur">
            <span>
              Colar seção <strong>[{ghostSectionPaste.sectionLabel}]</strong> (
              {ghostSectionPaste.sourceMeasures.length} compassos)?
            </span>
            <button
              type="button"
              onClick={acceptGhostSectionPaste}
              className="rounded-full bg-amber-500 px-2.5 py-0.5 font-semibold text-neutral-950 hover:bg-amber-400 transition"
            >
              Tab · Colar
            </button>
            <button
              type="button"
              onClick={dismissGhostSectionPaste}
              className="rounded-full bg-white/10 px-2 py-0.5 text-amber-200 hover:bg-white/20 transition"
            >
              Esc
            </button>
          </div>
        )}

        {/* Selected D.S. / D.C. Vertical Placement Hint */}
        {!readOnly && !linearView && selectedNavJumpMeasure !== null && (() => {
          const hit = page.measureBoxes.find((mb) => mb.measureIndex === selectedNavJumpMeasure)?.navJumpBox;
          if (!hit) return null;
          const leftPct = Math.min(82, ((hit.x + hit.width / 2) / page.width) * 100);
          const topPct = ((hit.position === 'below' ? hit.y + hit.height + 3 : hit.y - 3) / page.height) * 100;
          return (
            <div
              className="pointer-events-none absolute z-30 whitespace-nowrap rounded bg-neutral-900/90 px-2 py-0.5 text-[9.5px] font-medium text-amber-200 shadow"
              style={{
                left: `${leftPct}%`,
                top: `${topPct}%`,
                transform: hit.position === 'below' ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
              }}
            >
              {hit.position === 'below' ? '↓ abaixo' : '↑ acima'} · ↑↓ mover · Esc
            </div>
          );
        })()}

        {/* Non-Destructive Linear View Indicator Banner */}
        {!readOnly && page.pageIndex === 0 && linearView && linearSteps && !pickingAnchor && (
          <div
            data-testid="linear-view-banner"
            className="absolute top-2.5 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded-full bg-amber-950/92 border border-amber-400/60 px-3 py-1 text-[11px] text-amber-100 shadow-md backdrop-blur"
          >
            <span>
              <strong>Visão Linear</strong> · {linearSteps.length} compassos reais ({song.measures.length} escritos)
            </span>
            <button
              type="button"
              onClick={toggleLinearView}
              className="rounded-full bg-amber-400 px-2.5 py-0.5 text-[10px] font-semibold text-neutral-950 hover:bg-amber-300 transition"
            >
              Voltar p/ símbolos
            </button>
            <button
              type="button"
              data-testid="linear-view-apply-btn"
              title="Aplicar esta cifra aberta de forma permanente (remove retornellos, voltas, D.S./D.C., Coda e %/ //)"
              onClick={expandChartToLinear}
              className="rounded-full bg-emerald-400 px-2.5 py-0.5 text-[10px] font-semibold text-neutral-950 hover:bg-emerald-300 transition"
            >
              Aplicar
            </button>
          </div>
        )}

        {/* Anchor Picking Banner */}
        {!readOnly && page.pageIndex === 0 && pickingAnchor && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded-full bg-emerald-950/95 border border-emerald-400/70 px-4 py-1.5 text-xs text-emerald-100 shadow-lg">
            <span className="h-2 w-2 rounded-full bg-emerald-400 animate-ping" />
            <span>
              <strong>Ancorar Sincronia:</strong> clique no compasso que corresponde ao 1º ponto gravado
            </span>
          </div>
        )}
      </div>
    );
  };

  const isStageZoomedIn = readOnly && stageZoom > 1.001;

  return (
    <div
      ref={containerRef}
      data-stage-zoom={readOnly ? Math.round(stageZoom * 100) : undefined}
      data-stage-page-layout={readOnly ? stagePageLayout : undefined}
      data-stage-page={readOnly && isSinglePageStage ? clampedStagePage + 1 : undefined}
      onPointerDown={(e) => {
        if (!isStageZoomedIn) return;
        if (e.pointerType === 'touch' || e.button !== 0) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, a, input, textarea, select, [role="button"], [role="dialog"]')) {
          return;
        }
        const el = containerRef.current;
        if (!el) return;
        stagePanRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          startScrollLeft: el.scrollLeft,
          startScrollTop: el.scrollTop,
          moved: false,
        };
      }}
      onPointerDownCapture={() => {
        if (!readOnly && useCifraStore.getState().sidebarNavActive) {
          useCifraStore.getState().setSidebarNavActive(false);
        }
      }}
      className={
        readOnly
          ? isStageZoomedIn
            ? `flex h-full w-full overflow-auto p-2 ${isStagePanning ? 'cursor-grabbing' : 'cursor-grab'}`
            : 'flex h-full w-full flex-row items-center justify-center gap-3 overflow-hidden p-2'
          : 'flex flex-col gap-6 py-4 px-3 md:px-6 min-h-full w-fit min-w-full'
      }
    >
      {readOnly ? (
        <div
          ref={stagePinchWrapRef}
          data-testid="stage-pinch-wrap"
          className={
            isStageZoomedIn
              ? 'm-auto flex flex-row items-center gap-3'
              : 'flex h-full w-full flex-row items-center justify-center gap-3'
          }
        >
          {visiblePages.map((p) => renderPage(p))}
        </div>
      ) : (
        visiblePages.map((p) => renderPage(p))
      )}
    </div>
  );
});
SheetCanvas.displayName = 'SheetCanvas';
