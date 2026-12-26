import type { SongDocument } from '../model/types';
import { getEffectiveTimeSignature } from '../model/defaults';
import { unrollForm } from '../patterns/formUnroller';
import type { MeasureHitBox } from '../render/sceneTypes';
import {
  getActiveSyncPosition,
  getEffectiveBeatTimestamps,
  getEffectiveSongBpm,
} from '../sync/beatSyncEngine';

export const MIN_LINE_BPM = 30;
export const MAX_LINE_BPM = 260;
export const DEFAULT_LINE_FALLBACK_BPM = 100;
export const ADAPTIVE_WINDOW_SIZE = 4;
export const ADAPTIVE_REWIND_BRAKE_FACTOR = 0.88;
export const ADAPTIVE_MIN_INTERVAL_SEC = 0.25;

export function clampLineBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return DEFAULT_LINE_FALLBACK_BPM;
  return Math.max(MIN_LINE_BPM, Math.min(MAX_LINE_BPM, bpm));
}

export function resolveInitialLineBpm(song: SongDocument): number {
  const eff = getEffectiveSongBpm(song).bpm;
  if (eff && Number.isFinite(eff) && eff > 0) {
    return clampLineBpm(eff);
  }
  return DEFAULT_LINE_FALLBACK_BPM;
}

export interface LineTimelineSegment {
  unrolledIndex: number;
  /** Index inside the rendered strip's measureBoxes */
  renderedMeasureIndex: number;
  /** Index inside the original sourceSong.measures */
  sourceMeasureIndex: number;
  pass: number;
  beats: number;
  startBeat: number;
  endBeat: number;
  xStart: number;
  xEnd: number;
}

export interface LineTimeline {
  segments: LineTimelineSegment[];
  totalBeats: number;
  minX: number;
  maxX: number;
  expandRepeats: boolean;
}

/**
 * Builds the continuous musical beat <-> horizontal strip X coordinate timeline.
 * - When `expandRepeats === true`, `measureBoxes` belongs to `buildLinearViewSong(sourceSong).linearSong` (1:1).
 * - When `expandRepeats === false`, `measureBoxes` belongs to `sourceSong`, and `unrollForm(sourceSong.measures)`
 *   maps each played pass back to the corresponding written measure box so repeats & D.S./Coda jump cleanly!
 */
export function buildLineTimeline(
  sourceSong: SongDocument,
  measureBoxes: ReadonlyArray<MeasureHitBox>,
  expandRepeats: boolean,
): LineTimeline {
  if (sourceSong.measures.length === 0 || measureBoxes.length === 0) {
    return { segments: [], totalBeats: 0, minX: 0, maxX: 0, expandRepeats };
  }

  const unrolled = unrollForm(sourceSong.measures);
  const boxByIdx = new Map<number, MeasureHitBox>();
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const mb of measureBoxes) {
    boxByIdx.set(mb.measureIndex, mb);
    if (mb.x < minX) minX = mb.x;
    if (mb.x + mb.width > maxX) maxX = mb.x + mb.width;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
    minX = 0;
    maxX = 0;
  }

  const segments: LineTimelineSegment[] = [];
  let accBeats = 0;

  for (let u = 0; u < unrolled.length; u += 1) {
    const step = unrolled[u];
    const renderedIdx = expandRepeats ? u : step.measureIndex;
    const mb = boxByIdx.get(renderedIdx) ?? measureBoxes[Math.min(renderedIdx, measureBoxes.length - 1)];
    if (!mb) continue;

    const effTs = getEffectiveTimeSignature(
      sourceSong.measures,
      sourceSong.meta.timeSignature,
      step.measureIndex,
    );
    const beats = Math.max(1, effTs.beats);
    const startBeat = accBeats;
    const endBeat = accBeats + beats;
    accBeats = endBeat;

    segments.push({
      unrolledIndex: u,
      renderedMeasureIndex: mb.measureIndex,
      sourceMeasureIndex: step.measureIndex,
      pass: step.pass,
      beats,
      startBeat,
      endBeat,
      xStart: mb.x,
      xEnd: mb.x + mb.width,
    });
  }

  return {
    segments,
    totalBeats: accBeats,
    minX,
    maxX,
    expandRepeats,
  };
}

export interface StripPositionAtBeat {
  x: number;
  unrolledIndex: number;
  renderedMeasureIndex: number;
  sourceMeasureIndex: number;
  beatsInMeasure: number;
  /** True during the second half of a closing repeat / backward-jump bar while parked at the target start */
  isWaitingAtJumpTarget?: boolean;
}

/**
 * Resolves a continuous timeline beat (0..totalBeats) to an exact SVG X coordinate on the strip.
 * When symbols are kept (`!timeline.expandRepeats`) and the next segment jumps backward
 * (closing repeat `:}` or D.S./D.C.), anticipates the return at the midpoint (50%) of the
 * closing bar and holds at the repeat-start X until beat 1 of the next pass so the musician
 * has half a bar of look-ahead to read the incoming chord!
 */
export function beatToStripX(timeline: LineTimeline, rawBeat: number): StripPositionAtBeat {
  if (timeline.segments.length === 0) {
    return {
      x: timeline.minX,
      unrolledIndex: 0,
      renderedMeasureIndex: 0,
      sourceMeasureIndex: 0,
      beatsInMeasure: 4,
    };
  }

  const beat = Math.max(0, Math.min(timeline.totalBeats, rawBeat));

  // Binary search for segment containing `beat`
  let lo = 0;
  let hi = timeline.segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beat >= timeline.segments[mid].endBeat) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const seg = timeline.segments[lo];
  const span = Math.max(1e-6, seg.endBeat - seg.startBeat);
  const frac = Math.max(0, Math.min(1, (beat - seg.startBeat) / span));

  // Pre-jump look-ahead: at the midpoint (50%) of a closing-repeat / backward-jump measure,
  // jump back immediately to the target repeat-start X and wait there until beat 1 arrives.
  const nextSeg = lo + 1 < timeline.segments.length ? timeline.segments[lo + 1] : null;
  const anticipatesBackwardJump =
    !timeline.expandRepeats &&
    nextSeg !== null &&
    nextSeg.sourceMeasureIndex <= seg.sourceMeasureIndex &&
    nextSeg.xStart < seg.xEnd - 0.5 &&
    frac >= 0.5;

  if (anticipatesBackwardJump && nextSeg) {
    return {
      x: nextSeg.xStart,
      unrolledIndex: seg.unrolledIndex,
      renderedMeasureIndex: seg.renderedMeasureIndex,
      sourceMeasureIndex: seg.sourceMeasureIndex,
      beatsInMeasure: seg.beats,
      isWaitingAtJumpTarget: true,
    };
  }

  const x = seg.xStart + frac * (seg.xEnd - seg.xStart);

  return {
    x,
    unrolledIndex: seg.unrolledIndex,
    renderedMeasureIndex: seg.renderedMeasureIndex,
    sourceMeasureIndex: seg.sourceMeasureIndex,
    beatsInMeasure: seg.beats,
  };
}

/**
 * Resolves a horizontal strip X coordinate (e.g. after a user drag) back to the closest
 * continuous musical beat on the timeline. When symbols are kept (a written measure can
 * appear across multiple passes), chooses the pass closest to `referenceBeat`.
 */
export function stripXToBeat(
  timeline: LineTimeline,
  rawX: number,
  referenceBeat: number,
): number {
  if (timeline.segments.length === 0) return 0;

  const clampedX = Math.max(timeline.minX, Math.min(timeline.maxX, rawX));
  let bestBeat = Math.max(0, Math.min(timeline.totalBeats, referenceBeat));
  let bestScore = Number.POSITIVE_INFINITY;
  let foundDirect = false;

  for (const seg of timeline.segments) {
    const width = Math.max(1e-6, seg.xEnd - seg.xStart);
    const inside = clampedX >= seg.xStart - 0.5 && clampedX <= seg.xEnd + 0.5;
    if (inside) {
      const frac = Math.max(0, Math.min(1, (clampedX - seg.xStart) / width));
      const candidateBeat = seg.startBeat + frac * (seg.endBeat - seg.startBeat);
      const dist = Math.abs(candidateBeat - referenceBeat);
      if (!foundDirect || dist < bestScore) {
        foundDirect = true;
        bestScore = dist;
        bestBeat = candidateBeat;
      }
    } else if (!foundDirect) {
      const edgeDistX = clampedX < seg.xStart ? seg.xStart - clampedX : clampedX - seg.xEnd;
      const frac = clampedX < seg.xStart ? 0 : 1;
      const candidateBeat = seg.startBeat + frac * (seg.endBeat - seg.startBeat);
      const score = edgeDistX * 1000 + Math.abs(candidateBeat - referenceBeat);
      if (score < bestScore) {
        bestScore = score;
        bestBeat = candidateBeat;
      }
    }
  }

  return Math.max(0, Math.min(timeline.totalBeats, bestBeat));
}

/**
 * Maps live audio playback time (ms) onto continuous timeline beats using the song's BeatSyncMap.
 * Returns null when the song has no sync points recorded.
 */
export function audioTimeToTimelineBeat(
  sourceSong: SongDocument,
  timeline: LineTimeline,
  currentTimeMs: number,
): number | null {
  const syncMap = sourceSong.audio?.syncMap;
  if (!syncMap || syncMap.timestampsMs.length === 0 || timeline.segments.length === 0) {
    return null;
  }

  const beatsPerBar = Math.max(1, sourceSong.meta.timeSignature.beats);
  const beatTimes = getEffectiveBeatTimestamps(syncMap, beatsPerBar);
  if (beatTimes.length === 0) return null;

  // Before the first recorded downbeat: hold smoothly at the beginning of the strip
  if (currentTimeMs < beatTimes[0] - 50) {
    return 0;
  }

  const pos = getActiveSyncPosition(
    sourceSong.measures,
    sourceSong.meta.timeSignature,
    syncMap,
    currentTimeMs,
  );
  if (!pos) {
    // Past the end of unrolled measures -> clamp smoothly at end
    if (currentTimeMs >= beatTimes[beatTimes.length - 1]) {
      return timeline.totalBeats;
    }
    return 0;
  }

  const seg = timeline.segments[pos.unrolledIndex];
  if (!seg) return timeline.totalBeats;

  const beatInBar = pos.beatNumber - 1 + pos.progressInBeat;
  return Math.max(0, Math.min(timeline.totalBeats, seg.startBeat + beatInBar));
}

/**
 * Rolling 4-movement adaptive BPM estimator for live manual drag calibration.
 * - Starts at the song's BPM (or 100 BPM fallback if unset).
 * - Recalibrates on each drag release using the last 4 intervals between release points.
 * - When the user drags back behind the previous anchor, applies a gentle brake sample
 *   into the 4-movement window so the scroll slows down smoothly without stalling.
 */
export class AdaptiveTempoTracker {
  private baseBpm: number;
  private effectiveBpm: number;
  private samplesBpm: number[] = [];
  private lastAnchorTimeMs: number | null = null;
  private lastAnchorBeat: number | null = null;

  constructor(initialBpm: number) {
    this.baseBpm = clampLineBpm(initialBpm);
    this.effectiveBpm = this.baseBpm;
  }

  public getEffectiveBpm(): number {
    return this.effectiveBpm;
  }

  public getSamples(): readonly number[] {
    return this.samplesBpm;
  }

  public reset(newBaseBpm?: number): void {
    if (newBaseBpm !== undefined) {
      this.baseBpm = clampLineBpm(newBaseBpm);
    }
    this.effectiveBpm = this.baseBpm;
    this.samplesBpm = [];
    this.lastAnchorTimeMs = null;
    this.lastAnchorBeat = null;
  }

  /**
   * Seeds the reference anchor when Auto-Scroll starts or resumes after Pause/Seek
   * so the very first manual adjustment already has a clean time+beat baseline.
   */
  public seed(nowMs: number, currentBeat: number): void {
    this.lastAnchorTimeMs = nowMs;
    this.lastAnchorBeat = currentBeat;
  }

  /**
   * Records the timestamp and beat position where the user released a drag.
   * Updates and returns the new effective BPM averaged over the last 4 movements.
   */
  public recordUserRelease(nowMs: number, releasedBeat: number): number {
    if (this.lastAnchorTimeMs === null || this.lastAnchorBeat === null) {
      this.lastAnchorTimeMs = nowMs;
      this.lastAnchorBeat = releasedBeat;
      return this.effectiveBpm;
    }

    const dtSec = (nowMs - this.lastAnchorTimeMs) / 1000;
    if (dtSec < ADAPTIVE_MIN_INTERVAL_SEC) {
      this.lastAnchorBeat = releasedBeat;
      return this.effectiveBpm;
    }

    const deltaBeats = releasedBeat - this.lastAnchorBeat;
    let sampleBpm: number;
    if (deltaBeats > 0.05) {
      sampleBpm = clampLineBpm((deltaBeats / dtSec) * 60);
    } else {
      // User rewound behind the previous anchor: include a gentle brake sample
      // in the 4-movement calibration window to ease back the auto-scroll speed.
      sampleBpm = clampLineBpm(this.effectiveBpm * ADAPTIVE_REWIND_BRAKE_FACTOR);
    }

    this.samplesBpm.push(sampleBpm);
    if (this.samplesBpm.length > ADAPTIVE_WINDOW_SIZE) {
      this.samplesBpm.shift();
    }

    const avg =
      this.samplesBpm.reduce((acc, v) => acc + v, 0) / Math.max(1, this.samplesBpm.length);
    this.effectiveBpm = Math.round(clampLineBpm(avg) * 10) / 10;
    this.lastAnchorTimeMs = nowMs;
    this.lastAnchorBeat = releasedBeat;
    return this.effectiveBpm;
  }
}
