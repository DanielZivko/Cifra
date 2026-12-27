import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useCifraStore } from '../../store/useCifraStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { layoutSongScene } from '../../core/render/layoutEngine';
import type { FontKey, RenderPrimitive } from '../../core/render/sceneTypes';
import {
  buildHighlighterStrokePath,
  getFormHighlightSwatch,
} from '../../core/render/formHighlight';
import { transposeSongForView } from '../../core/chord/chordEngine';
import { buildLinearViewSong } from '../../core/patterns/formUnroller';
import {
  AdaptiveTempoTracker,
  audioTimeToTimelineBeat,
  beatToStripX,
  buildLineTimeline,
  resolveInitialLineBpm,
  stripXToBeat,
} from '../../core/stage/lineScrollEngine';
import type { CifraAudioController } from '../../audio/audioController';

interface LineStripCanvasProps {
  audioController: CifraAudioController | null;
  transposeSemitones?: number;
  preferFlat?: boolean;
  onStagePinchStart?: () => void;
  onStagePinchEnd?: () => void;
  onStageDragEnd?: () => void;
}

const JUMP_ANIM_DURATION_MS = 250;
const JUMP_THRESHOLD_PT = 24;
const PEEK_HOLD_DELAY_MS = 500;
const PEEK_RETURN_DURATION_MS = 250;

type PeekState =
  | { phase: 'dragging'; stripX: number }
  | { phase: 'holding'; stripX: number; holdUntilMs: number }
  | { phase: 'returning'; fromStripX: number; startMs: number; durationMs: number };

function easeOutCubic(t: number): number {
  const u = 1 - Math.max(0, Math.min(1, t));
  return 1 - u * u * u;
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

function renderSvgPrimitive(prim: RenderPrimitive, idx: number): React.ReactNode {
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
    return (
      <text
        key={idx}
        x={prim.x}
        y={prim.y}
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

/**
 * Single-line continuous teleprompter renderer for Visualization Mode ("Em linha").
 * - Renders the entire song in one zoomed horizontal SVG strip (header scrolls off at start).
 * - Aligns the current musical position to ~25% from the left edge with a discreet upward arrow (▲) below.
 * - Supports 60fps audio sync following (with peek-on-drag) and independent no-audio Auto-Scroll
 *   (BPM or 4-movement Adaptive BPM + optional 1-bar visual count-in + free drag without interrupting scroll).
 */
export const LineStripCanvas: React.FC<LineStripCanvasProps> = React.memo(({
  audioController,
  transposeSemitones = 0,
  preferFlat = false,
  onStagePinchStart,
  onStagePinchEnd,
  onStageDragEnd,
}) => {
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const audioIsPlaying = useCifraStore((s) => s.audioRuntime.isPlaying);
  const audioCurrentTimeMs = useCifraStore((s) => s.audioRuntime.currentTimeMs);
  const stageAutoScrollActive = useCifraStore((s) => s.stageAutoScrollActive);
  const stageAutoScrollCountInBeat = useCifraStore((s) => s.stageAutoScrollCountInBeat);
  const stageAutoScrollCountInBar = useCifraStore((s) => s.stageAutoScrollCountInBar);
  const stageAutoScrollCountInTotalBars = useCifraStore((s) => s.stageAutoScrollCountInTotalBars);
  const stageAutoScrollSeekNonce = useCifraStore((s) => s.stageAutoScrollSeekNonce);
  const stageAutoScrollSeekTargetBeat = useCifraStore((s) => s.stageAutoScrollSeekTargetBeat);
  const setStageAutoScrollActive = useCifraStore((s) => s.setStageAutoScrollActive);
  const syncStageAutoScrollTelemetry = useCifraStore((s) => s.syncStageAutoScrollTelemetry);

  const formHighlightColor = useSettingsStore((s) => s.formHighlightColor);
  const formHighlightGroups = useSettingsStore((s) => s.formHighlightGroups);
  const stageLineExpandRepeats = useSettingsStore((s) => s.stageLineExpandRepeats);
  const stageLineScrollMode = useSettingsStore((s) => s.stageLineScrollMode);
  const stageLineZoom = useSettingsStore((s) => s.stageLineZoom);
  const stageLineCountIn = useSettingsStore((s) => s.stageLineCountIn);
  const stageLineCountInBars = useSettingsStore((s) => s.stageLineCountInBars);
  const stageLineShowGuide = useSettingsStore((s) => s.stageLineShowGuide);
  const stagePaperTheme = useSettingsStore((s) => s.stagePaperTheme);
  const setStageLineZoom = useSettingsStore((s) => s.setStageLineZoom);
  const adjustStageLineZoom = useSettingsStore((s) => s.adjustStageLineZoom);

  const formHighlightSwatch = useMemo(
    () => getFormHighlightSwatch(formHighlightColor),
    [formHighlightColor],
  );

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );

  const displayedSong = useMemo(() => {
    const base = stageLineExpandRepeats
      ? buildLinearViewSong(song, { preserveRepeatSymbols: true }).linearSong
      : song;
    return transposeSemitones !== 0
      ? transposeSongForView(base, transposeSemitones, preferFlat)
      : base;
  }, [song, stageLineExpandRepeats, transposeSemitones, preferFlat]);

  const scene = useMemo(
    () => layoutSongScene(displayedSong, { singleLineStrip: true }),
    [displayedSong],
  );

  const page = scene.pages[0];

  const timeline = useMemo(
    () => buildLineTimeline(song, page?.measureBoxes ?? [], stageLineExpandRepeats),
    [song, page?.measureBoxes, stageLineExpandRepeats],
  );

  const initialBpm = useMemo(() => resolveInitialLineBpm(song), [song]);
  const hasSyncPoints = Boolean(song.audio?.syncMap && song.audio.syncMap.timestampsMs.length > 0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const guideArrowRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<{ w: number; h: number }>({ w: 960, h: 600 });
  const [isDragging, setIsDragging] = useState(false);

  // Measure container size for accurate 25% anchor & strip height scaling
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewport({ w: rect.width, h: rect.height });
      }
    };
    measure();
    window.addEventListener('resize', measure);
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => {
        ro.disconnect();
        window.removeEventListener('resize', measure);
      };
    }
    return () => window.removeEventListener('resize', measure);
  }, []);

  // Scale comfortably for desktop, tablets, portrait smartphones (width-aware so ~2 bars stay visible ahead),
  // AND short landscape smartphones (never clipping vertically or hiding the bottom guide arrow).
  const baseFitScale = useMemo(() => {
    const pageH = Math.max(110, page?.height ?? 125);
    const availH = Math.max(140, viewport.h - (stageLineShowGuide ? 28 : 12));
    const heightScale = (availH * 0.72) / pageH;
    const widthScale = viewport.w > 0 ? (viewport.w * 0.75) / 255 : 2.35;
    return Math.max(0.68, Math.min(2.35, heightScale, widthScale));
  }, [viewport.h, viewport.w, page?.height, stageLineShowGuide]);

  const maxVerticalSafeScale = useMemo(() => {
    const pageH = Math.max(110, page?.height ?? 125);
    const availH = Math.max(120, viewport.h - (stageLineShowGuide ? 26 : 8));
    return Math.max(baseFitScale, availH / pageH);
  }, [viewport.h, page?.height, stageLineShowGuide, baseFitScale]);

  const pxPerPt = Math.min(maxVerticalSafeScale, baseFitScale * stageLineZoom);
  const stripPxW = Math.ceil((page?.width ?? 594) * pxPerPt);
  const stripPxH = Math.ceil((page?.height ?? 125) * pxPerPt);

  // Mutable 60fps controller refs (avoid React re-renders per frame)
  const beatRef = useRef<number>(0);
  const visualXRef = useRef<number>(timeline.minX);
  const lastTargetXRef = useRef<number>(timeline.minX);
  const lastAppliedAudioMsRef = useRef<number>(audioCurrentTimeMs);
  const jumpAnimRef = useRef<{
    fromX: number;
    toX: number;
    startMs: number;
    durationMs: number;
  } | null>(null);
  const peekRef = useRef<PeekState | null>(null);
  const countInRef = useRef<{
    startMs: number;
    totalBeats: number;
    beatsPerMeasure: number;
    totalBars: number;
    bpm: number;
    lastShownGlobalBeat: number;
  } | null>(null);
  const adaptiveRef = useRef<AdaptiveTempoTracker>(new AdaptiveTempoTracker(initialBpm));
  const dragRef = useRef<{
    mode: 'scroll' | 'peek';
    startClientX: number;
    startStripX: number;
    moved: boolean;
  } | null>(null);
  const lastTelemetrySyncRef = useRef<number>(0);

  // Keep latest reactive values accessible inside rAF & global listeners
  const latestRef = useRef({
    song,
    timeline,
    pxPerPt,
    viewportW: viewport.w,
    initialBpm,
    hasSyncPoints,
    audioController,
    audioIsPlaying,
    stageAutoScrollActive,
    stageLineScrollMode,
    stageLineCountIn,
    stageLineCountInBars,
    setStageAutoScrollActive,
    syncStageAutoScrollTelemetry,
    onStageDragEnd,
  });
  latestRef.current = {
    song,
    timeline,
    pxPerPt,
    viewportW: viewport.w,
    initialBpm,
    hasSyncPoints,
    audioController,
    audioIsPlaying,
    stageAutoScrollActive,
    stageLineScrollMode,
    stageLineCountIn,
    stageLineCountInBars,
    setStageAutoScrollActive,
    syncStageAutoScrollTelemetry,
    onStageDragEnd,
  };

  const getDisplayStripX = (now = performance.now()): number => {
    const peek = peekRef.current;
    if (!peek) return visualXRef.current;
    if (peek.phase === 'dragging' || peek.phase === 'holding') {
      return peek.stripX;
    }
    const p = (now - peek.startMs) / peek.durationMs;
    if (p >= 1) return visualXRef.current;
    return peek.fromStripX + (visualXRef.current - peek.fromStripX) * easeOutCubic(p);
  };

  const applyTrackTransform = (now = performance.now()) => {
    const { viewportW, pxPerPt: scale } = latestRef.current;
    const anchorPx = viewportW * 0.25;
    const displayStripX = getDisplayStripX(now);
    const trackEl = trackRef.current;
    if (trackEl) {
      const tx = anchorPx - displayStripX * scale;
      trackEl.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0)`;
    }
    const arrowEl = guideArrowRef.current;
    if (arrowEl) {
      // Normally displayStripX === visualXRef.current -> arrow sits at exact 25% (anchorPx).
      // While peeking during audio play, displayStripX is locked while visualXRef.current tracks the real audio,
      // so the arrow stays glued directly underneath where the live music actually is!
      const arrowPx = anchorPx + (visualXRef.current - displayStripX) * scale;
      arrowEl.style.left = `${arrowPx.toFixed(2)}px`;
    }
  };

  // Reset timeline position & adaptive tracker whenever active song changes
  useEffect(() => {
    beatRef.current = 0;
    const startX = beatToStripX(timeline, 0).x;
    visualXRef.current = startX;
    lastTargetXRef.current = startX;
    lastAppliedAudioMsRef.current = audioCurrentTimeMs;
    jumpAnimRef.current = null;
    peekRef.current = null;
    countInRef.current = null;
    adaptiveRef.current.reset(initialBpm);
    syncStageAutoScrollTelemetry({
      beat: 0,
      totalBeats: Math.max(1, timeline.totalBeats),
      effectiveBpm: initialBpm,
      countInBeat: null,
      countInBar: null,
    });
    applyTrackTransform();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id]);

  // Keep totalBeats & visual X synced when toggling Expandir Linear, transposing, zooming, or resizing
  useEffect(() => {
    const clampedBeat = Math.max(0, Math.min(timeline.totalBeats, beatRef.current));
    beatRef.current = clampedBeat;
    const x = beatToStripX(timeline, clampedBeat).x;
    visualXRef.current = x;
    lastTargetXRef.current = x;
    jumpAnimRef.current = null;
    syncStageAutoScrollTelemetry({ totalBeats: Math.max(1, timeline.totalBeats) });
    applyTrackTransform();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline, pxPerPt, viewport.w, stageLineShowGuide]);

  // Update adaptive tracker baseline when song BPM or scroll mode changes
  useEffect(() => {
    if (stageLineScrollMode === 'bpm') {
      adaptiveRef.current.reset(initialBpm);
      syncStageAutoScrollTelemetry({ effectiveBpm: initialBpm });
    } else {
      syncStageAutoScrollTelemetry({ effectiveBpm: adaptiveRef.current.getEffectiveBpm() });
    }
  }, [initialBpm, stageLineScrollMode, syncStageAutoScrollTelemetry]);

  // Handle imperative seek/restart requests from StageMiniPlayer
  const prevSeekNonceRef = useRef(stageAutoScrollSeekNonce);
  useEffect(() => {
    if (stageAutoScrollSeekNonce === prevSeekNonceRef.current) return;
    prevSeekNonceRef.current = stageAutoScrollSeekNonce;
    if (stageAutoScrollSeekTargetBeat === null) return;

    const targetBeat = Math.max(0, Math.min(timeline.totalBeats, stageAutoScrollSeekTargetBeat));
    beatRef.current = targetBeat;
    const x = beatToStripX(timeline, targetBeat).x;
    visualXRef.current = x;
    lastTargetXRef.current = x;
    jumpAnimRef.current = null;
    countInRef.current = null;
    if (targetBeat <= 0.001) {
      adaptiveRef.current.reset(initialBpm);
    }
    if (stageAutoScrollActive) {
      adaptiveRef.current.seed(performance.now(), targetBeat);
    }
    syncStageAutoScrollTelemetry({
      beat: targetBeat,
      effectiveBpm:
        stageLineScrollMode === 'adaptive' ? adaptiveRef.current.getEffectiveBpm() : initialBpm,
      countInBeat: null,
    });
    applyTrackTransform();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageAutoScrollSeekNonce, stageAutoScrollSeekTargetBeat]);

  // Handle Audio seek while paused (ONLY when audioCurrentTimeMs genuinely changes — NEVER on Auto-Scroll pause!)
  useEffect(() => {
    if (audioCurrentTimeMs === lastAppliedAudioMsRef.current) return;
    lastAppliedAudioMsRef.current = audioCurrentTimeMs;
    if (audioIsPlaying || stageAutoScrollActive || !hasSyncPoints) return;
    const syncedBeat = audioTimeToTimelineBeat(song, timeline, audioCurrentTimeMs);
    if (syncedBeat === null) return;
    beatRef.current = syncedBeat;
    const x = beatToStripX(timeline, syncedBeat).x;
    visualXRef.current = x;
    lastTargetXRef.current = x;
    jumpAnimRef.current = null;
    applyTrackTransform();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioCurrentTimeMs, audioIsPlaying, stageAutoScrollActive, hasSyncPoints, song, timeline]);

  // Handle Auto-Scroll start / pause transitions (pause keeps current position intact; optional 1..4-bar count-in on start)
  useEffect(() => {
    if (!stageAutoScrollActive) {
      countInRef.current = null;
      syncStageAutoScrollTelemetry({
        beat: beatRef.current,
        countInBeat: null,
        countInBar: null,
      });
      return;
    }

    // Restart cleanly ONLY if user pressed Auto-Scroll while already at the end of the song
    if (timeline.totalBeats > 0 && beatRef.current >= timeline.totalBeats - 0.05) {
      beatRef.current = 0;
      const startX = beatToStripX(timeline, 0).x;
      visualXRef.current = startX;
      lastTargetXRef.current = startX;
      jumpAnimRef.current = null;
      adaptiveRef.current.reset(initialBpm);
      applyTrackTransform();
    }

    const activeBpm =
      stageLineScrollMode === 'adaptive' ? adaptiveRef.current.getEffectiveBpm() : initialBpm;
    const now = performance.now();

    if (stageLineCountIn) {
      const pos = beatToStripX(timeline, beatRef.current);
      const beatsPerMeasure = Math.max(1, pos.beatsInMeasure);
      const totalBars = Math.max(1, Math.min(4, stageLineCountInBars));
      const totalCountBeats = beatsPerMeasure * totalBars;
      countInRef.current = {
        startMs: now,
        totalBeats: totalCountBeats,
        beatsPerMeasure,
        totalBars,
        bpm: activeBpm,
        lastShownGlobalBeat: 0,
      };
      syncStageAutoScrollTelemetry({
        beat: beatRef.current,
        effectiveBpm: activeBpm,
        countInBeat: 1,
        countInBar: 1,
        countInTotalBars: totalBars,
      });
    } else {
      countInRef.current = null;
      adaptiveRef.current.seed(now, beatRef.current);
      syncStageAutoScrollTelemetry({
        beat: beatRef.current,
        effectiveBpm: activeBpm,
        countInBeat: null,
        countInBar: null,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageAutoScrollActive]);

  // Primary 60fps requestAnimationFrame scroll loop (runs during Auto-Scroll, Audio Play, or glide animations)
  useEffect(() => {
    let rafId: number | null = null;
    let lastFrameMs = performance.now();

    const step = (now: number) => {
      const dtSec = Math.min(0.1, Math.max(0, (now - lastFrameMs) / 1000));
      lastFrameMs = now;

      const cur = latestRef.current;
      let needsAnotherFrame = false;

      // 1. Advance peek state machine (dragging -> 500ms hold after release -> smooth 250ms return to live audio)
      const peek = peekRef.current;
      if (peek) {
        needsAnotherFrame = true;
        if (peek.phase === 'holding' && now >= peek.holdUntilMs) {
          peekRef.current = {
            phase: 'returning',
            fromStripX: peek.stripX,
            startMs: now,
            durationMs: PEEK_RETURN_DURATION_MS,
          };
        } else if (peek.phase === 'returning') {
          const progress = (now - peek.startMs) / peek.durationMs;
          if (progress >= 1) {
            peekRef.current = null;
          }
        }
      }

      // Helper to move visualX toward a target beat (smooth ~250ms ease on repeat/D.S. jumps)
      const followBeatToVisualX = (targetBeat: number) => {
        const nextPos = beatToStripX(cur.timeline, targetBeat);
        const jumpDist = Math.abs(nextPos.x - lastTargetXRef.current);
        if (jumpDist > JUMP_THRESHOLD_PT && dragRef.current?.mode !== 'scroll') {
          jumpAnimRef.current = {
            fromX: visualXRef.current,
            toX: nextPos.x,
            startMs: now,
            durationMs: JUMP_ANIM_DURATION_MS,
          };
        }
        lastTargetXRef.current = nextPos.x;

        if (jumpAnimRef.current) {
          const anim = jumpAnimRef.current;
          const progress = (now - anim.startMs) / anim.durationMs;
          if (progress >= 1) {
            visualXRef.current = nextPos.x;
            jumpAnimRef.current = null;
          } else {
            // Keep animation target live so forward motion continues smoothly during the 250ms glide
            anim.toX = nextPos.x;
            visualXRef.current = anim.fromX + (anim.toX - anim.fromX) * easeOutCubic(progress);
            needsAnotherFrame = true;
          }
        } else {
          visualXRef.current = nextPos.x;
        }
      };

      // 2. Audio Play driving the strip (only when not in independent Auto-Scroll)
      if (cur.audioIsPlaying && !cur.stageAutoScrollActive) {
        needsAnotherFrame = true;
        if (cur.hasSyncPoints && cur.audioController) {
          const liveMs = cur.audioController.getCurrentTimeMs();
          const syncedBeat = audioTimeToTimelineBeat(cur.song, cur.timeline, liveMs);
          if (syncedBeat !== null) {
            beatRef.current = syncedBeat;
            followBeatToVisualX(syncedBeat);
          }
        } else if (cur.timeline.totalBeats > 0) {
          const bpm =
            cur.stageLineScrollMode === 'adaptive'
              ? adaptiveRef.current.getEffectiveBpm()
              : cur.initialBpm;
          const nextBeat = Math.min(cur.timeline.totalBeats, beatRef.current + (bpm / 60) * dtSec);
          beatRef.current = nextBeat;
          followBeatToVisualX(nextBeat);
        }
        applyTrackTransform(now);
      } else if (cur.stageAutoScrollActive) {
        // 3. Independent no-audio Auto-Scroll driving the strip
        needsAnotherFrame = true;
        const activeBpm =
          cur.stageLineScrollMode === 'adaptive'
            ? adaptiveRef.current.getEffectiveBpm()
            : cur.initialBpm;

        if (countInRef.current) {
          const ci = countInRef.current;
          const beatDurMs = 60000 / Math.max(30, ci.bpm);
          const elapsedBeats = (now - ci.startMs) / beatDurMs;
          if (elapsedBeats >= ci.totalBeats) {
            countInRef.current = null;
            adaptiveRef.current.seed(now, beatRef.current);
            cur.syncStageAutoScrollTelemetry({
              countInBeat: null,
              countInBar: null,
              effectiveBpm: activeBpm,
            });
          } else {
            const globalBeatIdx = Math.min(ci.totalBeats - 1, Math.floor(elapsedBeats));
            if (globalBeatIdx !== ci.lastShownGlobalBeat) {
              ci.lastShownGlobalBeat = globalBeatIdx;
              const barNum = Math.floor(globalBeatIdx / ci.beatsPerMeasure) + 1;
              const beatInBar = (globalBeatIdx % ci.beatsPerMeasure) + 1;
              cur.syncStageAutoScrollTelemetry({
                countInBeat: beatInBar,
                countInBar: barNum,
                countInTotalBars: ci.totalBars,
              });
            }
          }
        } else if (!dragRef.current && cur.timeline.totalBeats > 0) {
          const nextBeat = beatRef.current + (activeBpm / 60) * dtSec;
          if (nextBeat >= cur.timeline.totalBeats) {
            beatRef.current = cur.timeline.totalBeats;
            followBeatToVisualX(cur.timeline.totalBeats);
            applyTrackTransform();
            cur.syncStageAutoScrollTelemetry({
              beat: cur.timeline.totalBeats,
              effectiveBpm: activeBpm,
              countInBeat: null,
            });
            cur.setStageAutoScrollActive(false);
            needsAnotherFrame = false;
          } else {
            beatRef.current = nextBeat;
            followBeatToVisualX(nextBeat);
            applyTrackTransform();
            if (now - lastTelemetrySyncRef.current >= 120) {
              lastTelemetrySyncRef.current = now;
              cur.syncStageAutoScrollTelemetry({
                beat: nextBeat,
                effectiveBpm: activeBpm,
              });
            }
          }
        }
      } else if (needsAnotherFrame) {
        applyTrackTransform(now);
      }

      if (needsAnotherFrame) {
        rafId = requestAnimationFrame(step);
      } else {
        rafId = null;
      }
    };

    const shouldStart =
      stageAutoScrollActive ||
      audioIsPlaying ||
      peekRef.current !== null ||
      jumpAnimRef.current !== null;

    if (shouldStart && typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(step);
    }

    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
    };
  }, [stageAutoScrollActive, audioIsPlaying]);

  // Ctrl+Scroll / Cmd+Scroll zoom in "Em linha" mode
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
        adjustStageLineZoom(step);
      }
    };
    target.addEventListener('wheel', onWheel, { passive: false });
    return () => target.removeEventListener('wheel', onWheel);
  }, [adjustStageLineZoom]);

  // Two-finger pinch-to-zoom on tablet/smartphone (GPU scale preview during gesture, commit on touchend)
  const stripPaperRef = useRef<HTMLDivElement | null>(null);
  const pinchRef = useRef<{
    startDist: number;
    startZoom: number;
    pendingZoom: number;
  } | null>(null);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const touchDist = (touches: TouchList): number => {
      if (touches.length < 2) return 0;
      return Math.hypot(
        touches[1].clientX - touches[0].clientX,
        touches[1].clientY - touches[0].clientY,
      );
    };

    const clearPaperPinch = () => {
      const paper = stripPaperRef.current;
      if (paper) {
        paper.style.transform = '';
        paper.style.transformOrigin = '';
        paper.style.willChange = '';
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dist = touchDist(e.touches);
        if (dist > 10) {
          e.preventDefault();
          dragRef.current = null;
          setIsDragging(false);
          const currentZoom = useSettingsStore.getState().stageLineZoom;
          const paper = stripPaperRef.current;
          if (paper) {
            const pRect = paper.getBoundingClientRect();
            const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
            const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
            const ox = Math.max(0, Math.min(pRect.width || 1, midX - pRect.left));
            const oy = Math.max(0, Math.min(pRect.height || 1, midY - pRect.top));
            paper.style.transformOrigin = `${ox.toFixed(1)}px ${oy.toFixed(1)}px`;
            paper.style.willChange = 'transform';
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
          const ratio = dist / Math.max(10, pinchRef.current.startDist);
          const clampedZoom = Math.max(
            0.6,
            Math.min(2.2, Math.round(pinchRef.current.startZoom * ratio * 100) / 100),
          );
          pinchRef.current.pendingZoom = clampedZoom;
          const paper = stripPaperRef.current;
          if (paper) {
            const visualScale = clampedZoom / Math.max(0.6, pinchRef.current.startZoom);
            paper.style.transform = `scale(${visualScale.toFixed(4)})`;
          }
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (pinchRef.current && e.touches.length < 2) {
        const finalZoom = pinchRef.current.pendingZoom;
        const startZoom = pinchRef.current.startZoom;
        pinchRef.current = null;
        clearPaperPinch();
        if (Math.abs(finalZoom - startZoom) >= 0.005) {
          setStageLineZoom(finalZoom);
        }
        onStagePinchEnd?.();
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    return () => {
      clearPaperPinch();
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [setStageLineZoom, onStagePinchStart, onStagePinchEnd]);

  // Unified drag helpers for mouse pointer & 1-finger touch
  const beginDrag = (clientX: number, target: EventTarget | null) => {
    const el = target as HTMLElement | null;
    if (el?.closest('button, a, input, textarea, select, [role="button"], [role="dialog"]')) {
      return;
    }
    const cur = latestRef.current;
    const isAudioDriving = cur.audioIsPlaying && !cur.stageAutoScrollActive;
    const startStripX = isAudioDriving ? getDisplayStripX() : visualXRef.current;
    if (!isAudioDriving) {
      peekRef.current = null;
      jumpAnimRef.current = null;
      if (countInRef.current) {
        countInRef.current = null;
        cur.syncStageAutoScrollTelemetry({ countInBeat: null });
      }
    } else if (peekRef.current) {
      // Re-grabbing during the 500ms hold or return glide freezes seamlessly right where the sheet currently is
      peekRef.current = { phase: 'dragging', stripX: startStripX };
    }
    dragRef.current = {
      mode: isAudioDriving ? 'peek' : 'scroll',
      startClientX: clientX,
      startStripX,
      moved: false,
    };
  };

  const updateDrag = (clientX: number, preventDefault?: () => void) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = clientX - drag.startClientX;
    if (!drag.moved && Math.abs(dx) >= 6) {
      drag.moved = true;
      setIsDragging(true);
    }
    if (!drag.moved) return;
    preventDefault?.();

    const cur = latestRef.current;
    const nextX = Math.max(
      cur.timeline.minX,
      Math.min(cur.timeline.maxX, drag.startStripX - dx / Math.max(0.1, cur.pxPerPt)),
    );
    if (drag.mode === 'peek') {
      // Lock the visible strip at the user's chosen peek spot (zero auto-scroll drift while holding),
      // while visualXRef continues tracking the live audio and moves the guide arrow underneath!
      peekRef.current = { phase: 'dragging', stripX: nextX };
      applyTrackTransform();
    } else {
      visualXRef.current = nextX;
      lastTargetXRef.current = nextX;
      applyTrackTransform();
    }
  };

  const finishDrag = () => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setIsDragging(false);

    if (!drag.moved) {
      // If user tapped (without moving >= 6px) during an active peek hold, resume returning after 500ms
      if (drag.mode === 'peek' && peekRef.current?.phase === 'dragging') {
        peekRef.current = {
          phase: 'holding',
          stripX: peekRef.current.stripX,
          holdUntilMs: performance.now() + PEEK_HOLD_DELAY_MS,
        };
      }
      return;
    }

    const cur = latestRef.current;
    cur.onStageDragEnd?.();

    if (drag.mode === 'peek') {
      // Keep the peeked spot fixed for 500ms after release, then glide smoothly back to real live audio!
      const frozenStripX =
        peekRef.current && peekRef.current.phase === 'dragging'
          ? peekRef.current.stripX
          : visualXRef.current;
      peekRef.current = {
        phase: 'holding',
        stripX: frozenStripX,
        holdUntilMs: performance.now() + PEEK_HOLD_DELAY_MS,
      };
      applyTrackTransform();

      if (typeof requestAnimationFrame === 'function' && !cur.audioIsPlaying) {
        const animateBack = (now: number) => {
          const p = peekRef.current;
          if (!p) return;
          if (p.phase === 'holding' && now >= p.holdUntilMs) {
            peekRef.current = {
              phase: 'returning',
              fromStripX: p.stripX,
              startMs: now,
              durationMs: PEEK_RETURN_DURATION_MS,
            };
          } else if (p.phase === 'returning' && (now - p.startMs) / p.durationMs >= 1) {
            peekRef.current = null;
            applyTrackTransform(now);
            return;
          }
          applyTrackTransform(now);
          requestAnimationFrame(animateBack);
        };
        requestAnimationFrame(animateBack);
      }
      return;
    }

    // Free scroll drag release: map X back to musical beat and continue auto-scroll smoothly!
    const releasedBeat = stripXToBeat(cur.timeline, visualXRef.current, beatRef.current);
    beatRef.current = releasedBeat;

    let nextEffectiveBpm =
      cur.stageLineScrollMode === 'adaptive'
        ? adaptiveRef.current.getEffectiveBpm()
        : cur.initialBpm;

    if (cur.stageAutoScrollActive && cur.stageLineScrollMode === 'adaptive') {
      nextEffectiveBpm = adaptiveRef.current.recordUserRelease(performance.now(), releasedBeat);
    }

    cur.syncStageAutoScrollTelemetry({
      beat: releasedBeat,
      effectiveBpm: nextEffectiveBpm,
    });
  };

  // Global mouse pointer move/up listeners so dragging stays smooth even past container edges
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || !dragRef.current) return;
      updateDrag(e.clientX, () => e.preventDefault());
    };
    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || !dragRef.current) return;
      finishDrag();
    };
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!page) return null;

  return (
    <div
      ref={containerRef}
      data-testid="stage-line-strip"
      data-stage-zoom={Math.round(stageLineZoom * 100)}
      data-stage-page-layout="line"
      data-expand-repeats={stageLineExpandRepeats ? 'true' : 'false'}
      data-scroll-mode={stageLineScrollMode}
      onPointerDown={(e) => {
        if (e.pointerType === 'touch' || e.button !== 0) return;
        beginDrag(e.clientX, e.target);
      }}
      onTouchStart={(e) => {
        if (e.touches.length === 1) {
          beginDrag(e.touches[0].clientX, e.target);
        }
      }}
      onTouchMove={(e) => {
        if (e.touches.length === 1 && dragRef.current) {
          updateDrag(e.touches[0].clientX);
        }
      }}
      onTouchEnd={() => {
        if (dragRef.current) {
          finishDrag();
        }
      }}
      onTouchCancel={() => {
        if (dragRef.current) {
          finishDrag();
        }
      }}
      className={`relative flex h-full w-full flex-col items-center justify-center overflow-hidden select-none touch-none ${
        isDragging ? 'cursor-grabbing' : 'cursor-grab'
      }`}
    >
      {/* Visual count-in badge (1..4 bars) above the reading anchor */}
      {stageAutoScrollCountInBeat !== null && (
        <div
          data-testid="stage-line-countin"
          className="pointer-events-none absolute top-4 left-1/4 z-30 -translate-x-1/2 flex items-center gap-2 rounded-full bg-[#1f1f1f]/92 px-3.5 py-1.5 text-sm font-bold text-amber-300 shadow-2xl ring-1 ring-amber-400/50 backdrop-blur"
        >
          <span className="h-2.5 w-2.5 rounded-full bg-amber-400 animate-ping" />
          {stageAutoScrollCountInTotalBars > 1 && stageAutoScrollCountInBar !== null && (
            <span
              data-testid="stage-line-countin-bar"
              className="font-mono text-[11px] font-semibold text-amber-200/80 tabular-nums"
            >
              {stageAutoScrollCountInBar}/{stageAutoScrollCountInTotalBars}
            </span>
          )}
          <span className="font-mono tabular-nums">{stageAutoScrollCountInBeat}</span>
        </div>
      )}

      {/* Horizontal strip track container */}
      <div
        className="relative w-full min-h-0 shrink flex items-center"
        style={{ height: `${stripPxH}px`, maxHeight: stageLineShowGuide ? 'calc(100% - 24px)' : '100%' }}
      >
        <div
          ref={trackRef}
          data-testid="stage-line-track"
          className="absolute left-0 top-0 will-change-transform"
          style={{
            width: `${stripPxW}px`,
            height: `${stripPxH}px`,
          }}
        >
          <div
            ref={stripPaperRef}
            data-testid="sheet-page"
            data-paper-theme={stagePaperTheme}
            className={`relative h-full w-full rounded-[6px] ${
              stagePaperTheme === 'dark'
                ? 'bg-[#171717] ring-1 ring-white/10'
                : stagePaperTheme === 'warm'
                  ? 'bg-[#f4ddb4]'
                  : 'bg-white'
            } shadow-[0_12px_36px_rgba(0,0,0,0.45)] overflow-hidden`}
          >
            <svg
              viewBox={`0 0 ${page.width} ${page.height}`}
              className={`h-full w-full block select-none transition-[filter] duration-200 ${
                stagePaperTheme === 'dark'
                  ? '[filter:invert(0.91)_hue-rotate(180deg)_contrast(1.06)]'
                  : stagePaperTheme === 'warm'
                    ? '[filter:brightness(0.78)_sepia(0.52)_saturate(1.42)_contrast(1.03)]'
                    : ''
              }`}
              xmlns="http://www.w3.org/2000/svg"
            >
              <g pointerEvents="none">
                {page.primitives[0] && renderSvgPrimitive(page.primitives[0], 0)}
                {formHighlightSwatch &&
                  page.formHighlights &&
                  page.formHighlights.length > 0 &&
                  (() => {
                    const visibleHighlights = page.formHighlights.filter(
                      (box) => formHighlightGroups[box.category],
                    );
                    if (visibleHighlights.length === 0) return null;
                    return (
                      <g data-testid="form-highlights-layer" data-color={formHighlightSwatch.id}>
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
                {page.primitives.slice(1).map((prim, idx) => renderSvgPrimitive(prim, idx + 1))}
              </g>
            </svg>
          </div>
        </div>
      </div>

      {/* Discreet upward-pointing reading position arrow (▲) below the sheet tracking the real live position */}
      {stageLineShowGuide && (
        <div className="pointer-events-none relative w-full h-5 shrink-0 overflow-hidden">
          <div
            ref={guideArrowRef}
            data-testid="stage-line-guide-arrow"
            style={{ left: `${(viewport.w * 0.25).toFixed(2)}px` }}
            className="absolute top-1.5 -translate-x-1/2 flex items-center justify-center"
          >
            <svg
              width="14"
              height="9"
              viewBox="0 0 14 9"
              aria-hidden="true"
              className="text-amber-300/85 drop-shadow-[0_1px_3px_rgba(0,0,0,0.65)]"
            >
              <path d="M7 0.5 L13.2 8.5 H0.8 Z" fill="currentColor" />
            </svg>
          </div>
        </div>
      )}
    </div>
  );
});
LineStripCanvas.displayName = 'LineStripCanvas';
