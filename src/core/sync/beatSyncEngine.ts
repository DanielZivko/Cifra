import type { BeatSyncMap, Measure, SongDocument, TimeSignature } from '../model/types';
import { getEffectiveTimeSignature } from '../model/defaults';
import { unrollForm } from '../patterns/formUnroller';
import {
  effectiveEventQuarterBeats,
  measureCapacityInQuarterBeats,
} from '../render/rhythmRenderer';
import { staffEventQuarterBeats } from '../staff/staffEngine';

export interface ActiveSyncPosition {
  unrolledIndex: number;
  measureIndex: number;
  slotIndex: number;
  beatNumber: number; // 1-based
  tapIndex: number;
  progressInBeat: number; // 0..1
  /** 0-based position inside the measure expressed in quarter-note beats (accurate for 4/4, 3/4, 2/4, 6/8, 2/2, etc.) */
  beatOffsetQ: number;
}

export function createEmptySyncMap(
  mode: 'per-beat' | 'per-bar' = 'per-beat',
  anchorUnrolledIndex = 0,
  anchorBeat = 1,
): BeatSyncMap {
  return {
    mode,
    anchorUnrolledIndex,
    anchorBeat,
    latencyOffsetMs: 35,
    timestampsMs: [],
  };
}

/**
 * Records a new '.' beat tap timestamp (compensated for human reaction latency).
 */
export function recordBeatTap(map: BeatSyncMap, rawAudioTimeMs: number): BeatSyncMap {
  const compensated = Math.max(0, Math.round(rawAudioTimeMs - map.latencyOffsetMs));
  // Ignore accidental double-triggers within 60ms
  const last = map.timestampsMs[map.timestampsMs.length - 1];
  if (last !== undefined && Math.abs(compensated - last) < 60) {
    return map;
  }
  const next = [...map.timestampsMs, compensated].sort((a, b) => a - b);
  return { ...map, timestampsMs: next };
}

export function undoLastBeatTap(map: BeatSyncMap): BeatSyncMap {
  if (map.timestampsMs.length === 0) return map;
  return { ...map, timestampsMs: map.timestampsMs.slice(0, -1) };
}

/**
 * Truncates taps from a given audio timestamp onwards for partial punch-in re-sync.
 */
export function preparePunchInSync(map: BeatSyncMap, fromTimeMs: number): BeatSyncMap {
  return {
    ...map,
    timestampsMs: map.timestampsMs.filter((t) => t < fromTimeMs - 40),
  };
}

/**
 * Expands per-bar downbeat taps into per-beat timestamps via linear interpolation.
 */
export function getEffectiveBeatTimestamps(map: BeatSyncMap, beatsPerBar: number): number[] {
  const raw = map.timestampsMs;
  if (raw.length === 0) return [];
  if (map.mode === 'per-beat' || beatsPerBar <= 1) {
    return raw;
  }

  const expanded: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const t0 = raw[i];
    expanded.push(t0);
    if (i < raw.length - 1) {
      const t1 = raw[i + 1];
      const step = (t1 - t0) / beatsPerBar;
      for (let b = 1; b < beatsPerBar; b++) {
        expanded.push(Math.round(t0 + step * b));
      }
    } else if (raw.length >= 2) {
      // Extrapolate the final bar's internal beats using the previous bar's duration
      const prevBarDur = raw[i] - raw[i - 1];
      const step = prevBarDur / beatsPerBar;
      for (let b = 1; b < beatsPerBar; b++) {
        expanded.push(Math.round(t0 + step * b));
      }
    }
  }
  return expanded;
}

/**
 * Resolves the active measure & slot on the sheet for the current audio playback time.
 * Uses FormUnroller and per-measure effective time signatures so repeats, voltas,
 * Segno/Coda, AND mid-song meter changes (4/4 -> 2/4 -> 3/4) stay 100% synced!
 */
export function getActiveSyncPosition(
  measures: Measure[],
  timeSignature: TimeSignature,
  map: BeatSyncMap | undefined,
  currentTimeMs: number,
): ActiveSyncPosition | null {
  if (!map || map.timestampsMs.length === 0 || measures.length === 0) return null;

  const beatsPerBarDefault = Math.max(1, timeSignature.beats);
  const beatTimes = getEffectiveBeatTimestamps(map, beatsPerBarDefault);
  if (beatTimes.length === 0 || currentTimeMs < beatTimes[0] - 50) return null;

  // Binary search for the largest index k where beatTimes[k] <= currentTimeMs
  let lo = 0;
  let hi = beatTimes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (beatTimes[mid] <= currentTimeMs) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const tapIndex = lo;

  const tCurr = beatTimes[tapIndex];
  const tNext =
    tapIndex + 1 < beatTimes.length
      ? beatTimes[tapIndex + 1]
      : tapIndex > 0
        ? tCurr + (tCurr - beatTimes[tapIndex - 1])
        : tCurr + 500;
  const progressInBeat = Math.max(
    0,
    Math.min(1, (currentTimeMs - tCurr) / Math.max(1, tNext - tCurr)),
  );

  const unrolled = unrollForm(measures);
  if (unrolled.length === 0) return null;

  // Compute cumulative beats per unrolled measure accounting for mid-song meter changes
  let anchorTotalBeats = map.anchorBeat - 1;
  for (let u = 0; u < Math.min(map.anchorUnrolledIndex, unrolled.length); u++) {
    anchorTotalBeats += Math.max(
      1,
      getEffectiveTimeSignature(measures, timeSignature, unrolled[u].measureIndex).beats,
    );
  }

  const targetTotalBeats = anchorTotalBeats + tapIndex;
  let accBeats = 0;
  let unrolledIndex = -1;
  let beatNumber = 1;

  for (let u = 0; u < unrolled.length; u++) {
    const b = Math.max(
      1,
      getEffectiveTimeSignature(measures, timeSignature, unrolled[u].measureIndex).beats,
    );
    if (targetTotalBeats < accBeats + b) {
      unrolledIndex = u;
      beatNumber = targetTotalBeats - accBeats + 1;
      break;
    }
    accBeats += b;
  }

  if (unrolledIndex < 0 || unrolledIndex >= unrolled.length) return null;

  const measureIndex = unrolled[unrolledIndex].measureIndex;
  const measure = measures[measureIndex];
  if (!measure) return null;

  const effectiveBeat = beatNumber + progressInBeat;
  let slotIndex = 0;
  for (let s = 0; s < measure.slots.length; s++) {
    if (measure.slots[s].beat <= effectiveBeat + 0.02) {
      slotIndex = s;
    } else {
      break;
    }
  }

  const effTs = getEffectiveTimeSignature(measures, timeSignature, measureIndex);
  const beatUnitQ = 4 / Math.max(1, effTs.beatType || 4);
  const beatOffsetQ = (beatNumber - 1 + progressInBeat) * beatUnitQ;

  return {
    unrolledIndex,
    measureIndex,
    slotIndex,
    beatNumber,
    tapIndex,
    progressInBeat,
    beatOffsetQ,
  };
}

/**
 * Finds the index of the rhythmic or staff event whose interval [startQ, startQ + durQ)
 * contains `beatOffsetQ`. Returns -1 when playback is outside all written events.
 */
export function findActiveTimedEventIndex(
  events: ReadonlyArray<{ startQ: number; durQ: number }>,
  beatOffsetQ: number,
): number {
  const EPS = 1e-4;
  for (let i = 0; i < events.length; i += 1) {
    const start = events[i].startQ;
    const end = start + Math.max(0, events[i].durQ);
    if (beatOffsetQ >= start - EPS && beatOffsetQ < end - EPS) {
      return i;
    }
  }
  return -1;
}

/**
 * Computes a lightweight signature of the currently active sub-beat ossia note and
 * rhythm-convention event(s) for `pos`. Returns '' on chord-only measures so `syncFollowTime`
 * avoids any unnecessary sub-beat React state updates when no staff or rhythm notation is present.
 */
export function getActiveSubBeatSignature(
  measures: Measure[],
  timeSignature: TimeSignature,
  pos: ActiveSyncPosition | null,
): string {
  if (!pos) return '';
  const m = measures[pos.measureIndex];
  if (!m) return '';
  const hasOssia = Boolean(m.ossia && m.ossia.events.length > 0);
  const hasRhythm = Boolean(m.rhythmAnnotations && m.rhythmAnnotations.length > 0);
  if (!hasOssia && !hasRhythm) return '';

  const effTs = getEffectiveTimeSignature(measures, timeSignature, pos.measureIndex);
  const capacityQ = measureCapacityInQuarterBeats(effTs);
  const parts: string[] = [];

  if (hasOssia && m.ossia) {
    let cursorQ = Math.max(0, Math.min(capacityQ - 0.25, m.ossia.startBeatOffset ?? 0));
    let activeIdx = -1;
    for (let i = 0; i < m.ossia.events.length; i += 1) {
      const durQ = staffEventQuarterBeats(m.ossia.events[i], capacityQ);
      if (pos.beatOffsetQ >= cursorQ - 1e-4 && pos.beatOffsetQ < cursorQ + durQ - 1e-4) {
        activeIdx = i;
        break;
      }
      cursorQ += durQ;
    }
    parts.push(`o:${activeIdx}`);
  }

  if (hasRhythm && m.rhythmAnnotations) {
    for (let r = 0; r < m.rhythmAnnotations.length; r += 1) {
      const rhy = m.rhythmAnnotations[r];
      let cursorQ = Math.max(0, rhy.startBeatOffset ?? 0);
      let activeIdx = -1;
      for (let i = 0; i < rhy.events.length; i += 1) {
        const ev = rhy.events[i];
        const durQ = effectiveEventQuarterBeats(ev.duration, ev.dotted, capacityQ);
        if (pos.beatOffsetQ >= cursorQ - 1e-4 && pos.beatOffsetQ < cursorQ + durQ - 1e-4) {
          activeIdx = i;
          break;
        }
        cursorQ += durQ;
      }
      parts.push(`r${r}:${activeIdx}`);
    }
  }

  return parts.join('|');
}

/**
 * Reverse lookup by exact unrolledIndex (used in Linear View so clicking Pass 2 of a repeat
 * seeks directly to Pass 2, accounting for mid-song time signature changes!).
 */
export function getAudioTimeForUnrolledPosition(
  measures: Measure[],
  timeSignature: TimeSignature,
  map: BeatSyncMap | undefined,
  targetUnrolledIndex: number,
  beatNumber = 1,
): number | null {
  if (!map || map.timestampsMs.length === 0) return null;

  const unrolled = unrollForm(measures);
  if (targetUnrolledIndex < 0 || targetUnrolledIndex >= unrolled.length) return null;

  const beatsPerBarDefault = Math.max(1, timeSignature.beats);
  const beatTimes = getEffectiveBeatTimestamps(map, beatsPerBarDefault);

  let anchorTotalBeats = map.anchorBeat - 1;
  for (let u = 0; u < Math.min(map.anchorUnrolledIndex, unrolled.length); u++) {
    anchorTotalBeats += Math.max(
      1,
      getEffectiveTimeSignature(measures, timeSignature, unrolled[u].measureIndex).beats,
    );
  }

  const wholeBeat = Math.floor(beatNumber - 1);
  const frac = Math.max(0, Math.min(0.99, beatNumber - 1 - wholeBeat));
  let targetTotalBeats = wholeBeat;
  for (let u = 0; u < targetUnrolledIndex; u++) {
    targetTotalBeats += Math.max(
      1,
      getEffectiveTimeSignature(measures, timeSignature, unrolled[u].measureIndex).beats,
    );
  }

  const tapIndex = targetTotalBeats - anchorTotalBeats;
  if (tapIndex < 0 || tapIndex >= beatTimes.length) return null;
  const t0 = beatTimes[tapIndex];
  if (frac > 0.001) {
    const tNext =
      tapIndex + 1 < beatTimes.length
        ? beatTimes[tapIndex + 1]
        : tapIndex > 0
          ? t0 + (t0 - beatTimes[tapIndex - 1])
          : t0 + 500;
    return Math.round(t0 + (tNext - t0) * frac);
  }
  return t0;
}

/**
 * Reverse lookup: clicking any measure & beat on the sheet returns the exact audio timestamp (ms),
 * accounting for mid-song time signature changes!
 */
export function getAudioTimeForPosition(
  measures: Measure[],
  timeSignature: TimeSignature,
  map: BeatSyncMap | undefined,
  measureIndex: number,
  beatNumber = 1,
): number | null {
  if (!map || map.timestampsMs.length === 0) return null;

  const unrolled = unrollForm(measures);
  const targetStepIdx = unrolled.findIndex((u) => u.measureIndex === measureIndex);
  if (targetStepIdx === -1) return null;

  return getAudioTimeForUnrolledPosition(measures, timeSignature, map, targetStepIdx, beatNumber);
}

/**
 * Computes how many additional measures must be appended to the chart so that
 * every recorded beat tap (starting from the anchor) maps to an existing measure.
 */
export function computeNeededAdditionalMeasures(
  measures: Measure[],
  timeSignature: TimeSignature,
  map: BeatSyncMap | undefined,
): number {
  if (!map || map.timestampsMs.length === 0) return 0;

  const defaultBeats = Math.max(1, timeSignature.beats);
  const effectiveBeatsCount = getEffectiveBeatTimestamps(map, defaultBeats).length;
  if (effectiveBeatsCount === 0) return 0;

  const unrolled = unrollForm(measures);

  // Total beats already present in the unrolled chart
  let existingTotalBeats = 0;
  for (const step of unrolled) {
    existingTotalBeats += Math.max(
      1,
      getEffectiveTimeSignature(measures, timeSignature, step.measureIndex).beats,
    );
  }

  // Beats before the anchor point
  let anchorStartBeat = Math.max(0, map.anchorBeat - 1);
  for (let u = 0; u < map.anchorUnrolledIndex; u++) {
    const mIdx = u < unrolled.length ? unrolled[u].measureIndex : Math.max(0, measures.length - 1);
    anchorStartBeat += Math.max(
      1,
      getEffectiveTimeSignature(measures, timeSignature, mIdx).beats,
    );
  }

  const requiredTotalBeats = anchorStartBeat + effectiveBeatsCount;
  if (requiredTotalBeats <= existingTotalBeats) return 0;

  const missingBeats = requiredTotalBeats - existingTotalBeats;
  const trailingBeats = Math.max(
    1,
    getEffectiveTimeSignature(measures, timeSignature, Math.max(0, measures.length - 1)).beats,
  );
  return Math.ceil(missingBeats / trailingBeats);
}

/**
 * Estimates average BPM from the recorded beat taps.
 */
export function estimateBpm(map: BeatSyncMap | undefined, beatsPerBar: number): number | null {
  if (!map || map.timestampsMs.length < 2) return null;
  const beatTimes = getEffectiveBeatTimestamps(map, beatsPerBar);
  if (beatTimes.length < 2) return null;
  const totalMs = beatTimes[beatTimes.length - 1] - beatTimes[0];
  if (totalMs <= 0) return null;
  const avgBeatMs = totalMs / (beatTimes.length - 1);
  return Math.round(60000 / avgBeatMs);
}

/**
 * Resolves the effective BPM of a song:
 * - Uses the user's explicit manual `song.meta.bpm` whenever set.
 * - Otherwise automatically falls back to the average BPM of the song's audio BeatSyncMap!
 */
export function getEffectiveSongBpm(
  song: Pick<SongDocument, 'meta' | 'audio'>,
): { bpm: number | undefined; fromSync: boolean } {
  if (song.meta.bpm !== undefined && song.meta.bpm > 0) {
    return { bpm: song.meta.bpm, fromSync: false };
  }
  const syncBpm = estimateBpm(song.audio?.syncMap, song.meta.timeSignature.beats);
  if (syncBpm !== null && syncBpm > 0 && syncBpm <= 320) {
    return { bpm: syncBpm, fromSync: true };
  }
  return { bpm: undefined, fromSync: false };
}

export interface SyncTimelineMarker {
  timeMs: number;
  tapIndex: number;
  unrolledIndex: number;
  measureIndex: number;
  isDownbeat: boolean;
  /** Short badge symbol displayed on hover (e.g. "In", "A", "B", "𝄋", "⊕") */
  formBadge?: string;
  /** Readable section title for the hover popover (e.g. "Intro", "A", "B", "Segno", "Coda") */
  formTitle?: string;
  /** 1-based occurrence number when a section repeats via retornello / D.S. */
  occurrence?: number;
  /** Total occurrences of this same section label across the unrolled song */
  totalOccurrences?: number;
}

function formatSectionPopoverTitle(sectionRaw: string): string {
  const trimmed = sectionRaw.trim();
  const upper = trimmed.toUpperCase();
  if (upper === 'IN' || upper === 'I' || upper === 'INTRO') return 'Intro';
  if (upper === 'V') return 'Verso';
  return trimmed;
}

/**
 * Maps every effective beat tick in a BeatSyncMap to its unrolled measure and
 * identifies downbeats that coincide with musical form markers (Intro/In, A, B,
 * C, D, E, Segno 𝄋, Coda ⊕) for blue timeline indicators + hover popovers.
 */
export function getSyncTimelineMarkers(
  measures: Measure[],
  timeSignature: TimeSignature,
  map: BeatSyncMap | undefined,
): SyncTimelineMarker[] {
  if (!map || map.timestampsMs.length === 0 || measures.length === 0) return [];

  const defaultBeats = Math.max(1, timeSignature.beats);
  const beatTimes = getEffectiveBeatTimestamps(map, defaultBeats);
  if (beatTimes.length === 0) return [];

  const unrolled = unrollForm(measures);
  if (unrolled.length === 0) return [];

  let anchorTotalBeats = Math.max(0, map.anchorBeat - 1);
  for (let u = 0; u < Math.min(map.anchorUnrolledIndex, unrolled.length); u++) {
    anchorTotalBeats += Math.max(
      1,
      getEffectiveTimeSignature(measures, timeSignature, unrolled[u].measureIndex).beats,
    );
  }

  // First pass: map each tapIndex to its unrolled measure & form metadata
  interface DownbeatInfo {
    unrolledIndex: number;
    measureIndex: number;
    formBadge?: string;
    formTitle?: string;
    formKey?: string;
    occurrence?: number;
  }
  const byTapIndex = new Map<number, { unrolledIndex: number; measureIndex: number; isDownbeat: boolean }>();
  const formByTapIndex = new Map<number, DownbeatInfo>();
  const formTotalCounts = new Map<string, number>();

  let accBeats = 0;
  for (let u = 0; u < unrolled.length; u++) {
    const mIdx = unrolled[u].measureIndex;
    const m = measures[mIdx];
    const barBeats = Math.max(1, getEffectiveTimeSignature(measures, timeSignature, mIdx).beats);

    const downbeatTapIdx = accBeats - anchorTotalBeats;
    if (downbeatTapIdx >= 0 && downbeatTapIdx < beatTimes.length && m) {
      const sec = m.section?.trim();
      const hasSegno = Boolean(m.navMarkers?.includes('segno'));
      const hasCoda = Boolean(m.navMarkers?.includes('coda'));

      let formBadge: string | undefined;
      let formTitle: string | undefined;
      if (sec) {
        formBadge = sec;
        const readable = formatSectionPopoverTitle(sec);
        if (hasSegno) formTitle = `${readable} · 𝄋 Segno`;
        else if (hasCoda) formTitle = `${readable} · ⊕ Coda`;
        else formTitle = readable;
      } else if (hasSegno) {
        formBadge = '𝄋';
        formTitle = 'Segno';
      } else if (hasCoda) {
        formBadge = '⊕';
        formTitle = 'Coda';
      }

      if (formBadge && formTitle) {
        const formKey = `${formBadge}::${formTitle}`;
        const occ = (formTotalCounts.get(formKey) ?? 0) + 1;
        formTotalCounts.set(formKey, occ);
        formByTapIndex.set(downbeatTapIdx, {
          unrolledIndex: u,
          measureIndex: mIdx,
          formBadge,
          formTitle,
          formKey,
          occurrence: occ,
        });
      }
    }

    for (let b = 0; b < barBeats; b++) {
      const tIdx = accBeats + b - anchorTotalBeats;
      if (tIdx >= 0 && tIdx < beatTimes.length) {
        byTapIndex.set(tIdx, {
          unrolledIndex: u,
          measureIndex: mIdx,
          isDownbeat: b === 0,
        });
      }
    }

    accBeats += barBeats;
  }

  return beatTimes.map((timeMs, tapIndex) => {
    const pos = byTapIndex.get(tapIndex);
    const form = formByTapIndex.get(tapIndex);
    const totalOcc = form?.formKey ? formTotalCounts.get(form.formKey) : undefined;
    return {
      timeMs,
      tapIndex,
      unrolledIndex: pos?.unrolledIndex ?? -1,
      measureIndex: pos?.measureIndex ?? -1,
      isDownbeat: pos?.isDownbeat ?? (map.mode === 'per-bar' ? tapIndex % defaultBeats === 0 : false),
      ...(form
        ? {
            formBadge: form.formBadge,
            formTitle: form.formTitle,
            occurrence: form.occurrence,
            totalOccurrences: totalOcc,
          }
        : {}),
    };
  });
}

export interface SyncBarCheckpoint {
  unrolledIndex: number;
  timeMs: number;
}

export type InterpolateCheckpointResult =
  | {
      ok: true;
      nextMap: BeatSyncMap;
      nextCheckpoints: SyncBarCheckpoint[];
      addedBarsCount: number;
      msPerBar: number | null;
      wasPunchIn: boolean;
    }
  | {
      ok: false;
      reason: 'timestamp-not-after-previous';
    };

/**
 * Rebuilds a `per-bar` BeatSyncMap from sparse measure-click checkpoints by
 * linearly interpolating every intermediate bar between consecutive checkpoints.
 * Clicking an earlier measure automatically performs a clean punch-in from the
 * preceding checkpoint.
 */
export function interpolateBarCheckpoint(
  existingCheckpoints: SyncBarCheckpoint[],
  clickedUnrolledIndex: number,
  rawAudioTimeMs: number,
  latencyOffsetMs = 35,
): InterpolateCheckpointResult {
  const safeBarIdx = Math.max(0, Math.round(clickedUnrolledIndex));
  const compensatedMs = Math.max(0, Math.round(rawAudioTimeMs - latencyOffsetMs));

  const sortedExisting = [...existingCheckpoints].sort(
    (a, b) => a.unrolledIndex - b.unrolledIndex,
  );
  const lastExisting = sortedExisting[sortedExisting.length - 1];
  const wasPunchIn = Boolean(lastExisting && safeBarIdx <= lastExisting.unrolledIndex);

  const baseCheckpoints = wasPunchIn
    ? sortedExisting.filter((cp) => cp.unrolledIndex < safeBarIdx)
    : sortedExisting;

  if (baseCheckpoints.length === 0) {
    const nextCheckpoints: SyncBarCheckpoint[] = [
      { unrolledIndex: safeBarIdx, timeMs: compensatedMs },
    ];
    return {
      ok: true,
      nextMap: {
        mode: 'per-bar',
        anchorUnrolledIndex: safeBarIdx,
        anchorBeat: 1,
        latencyOffsetMs,
        timestampsMs: [compensatedMs],
      },
      nextCheckpoints,
      addedBarsCount: 1,
      msPerBar: null,
      wasPunchIn,
    };
  }

  const prevCp = baseCheckpoints[baseCheckpoints.length - 1];
  if (compensatedMs <= prevCp.timeMs + 60) {
    return { ok: false, reason: 'timestamp-not-after-previous' };
  }

  const nextCheckpoints: SyncBarCheckpoint[] = [
    ...baseCheckpoints,
    { unrolledIndex: safeBarIdx, timeMs: compensatedMs },
  ];

  // Rebuild every bar timestamp across all checkpoint segments cleanly
  const timestampsMs: number[] = [nextCheckpoints[0].timeMs];
  for (let i = 1; i < nextCheckpoints.length; i++) {
    const a = nextCheckpoints[i - 1];
    const b = nextCheckpoints[i];
    const deltaBars = b.unrolledIndex - a.unrolledIndex;
    const stepMs = (b.timeMs - a.timeMs) / deltaBars;
    for (let k = 1; k <= deltaBars; k++) {
      timestampsMs.push(k === deltaBars ? b.timeMs : Math.round(a.timeMs + stepMs * k));
    }
  }

  const deltaLastBars = safeBarIdx - prevCp.unrolledIndex;
  const msPerBar = (compensatedMs - prevCp.timeMs) / deltaLastBars;

  return {
    ok: true,
    nextMap: {
      mode: 'per-bar',
      anchorUnrolledIndex: nextCheckpoints[0].unrolledIndex,
      anchorBeat: 1,
      latencyOffsetMs,
      timestampsMs,
    },
    nextCheckpoints,
    addedBarsCount: deltaLastBars,
    msPerBar,
    wasPunchIn,
  };
}

/**
 * Estimates total measures for the song based on the first 2 bar checkpoints
 * and total audio duration, clamped to sensible rendering bounds [minMeasures..600].
 */
export function estimateTotalMeasuresFromFirstTwoCheckpoints(
  cp1: SyncBarCheckpoint,
  cp2: SyncBarCheckpoint,
  audioDurationMs: number,
  minMeasures: number,
  maxMeasures = 600,
): number {
  const deltaBars = cp2.unrolledIndex - cp1.unrolledIndex;
  const deltaMs = cp2.timeMs - cp1.timeMs;
  if (deltaBars <= 0 || deltaMs <= 0 || !Number.isFinite(audioDurationMs) || audioDurationMs <= cp1.timeMs) {
    return minMeasures;
  }
  const msPerBar = Math.max(250, deltaMs / deltaBars);
  const estimated = Math.ceil((audioDurationMs - cp1.timeMs) / msPerBar) + cp1.unrolledIndex;
  return Math.max(minMeasures, Math.min(maxMeasures, estimated));
}

export type AutoCompleteSyncResult =
  | {
      ok: true;
      nextMap: BeatSyncMap;
      addedCount: number;
      estimatedBpm: number | null;
    }
  | {
      ok: false;
      reason: 'insufficient-points' | 'missing-duration' | 'invalid-tempo' | 'already-complete';
    };

/**
 * Extrapolates remaining beat/bar sync points from the last recorded point to
 * the end of the audio track using the exact floating-point average period of
 * the existing points (avoids rounding drift for metronome-recorded songs).
 */
export function autoCompleteSyncMap(
  map: BeatSyncMap | undefined,
  audioDurationMs: number,
  beatsPerBar: number,
): AutoCompleteSyncResult {
  if (!map || map.timestampsMs.length < 2) {
    return { ok: false, reason: 'insufficient-points' };
  }
  if (!Number.isFinite(audioDurationMs) || audioDurationMs <= 0) {
    return { ok: false, reason: 'missing-duration' };
  }

  const pts = map.timestampsMs;
  const tFirst = pts[0];
  const tLast = pts[pts.length - 1];
  const intervals = pts.length - 1;
  const avgStepMs = (tLast - tFirst) / intervals;
  const minStepMs = map.mode === 'per-bar' ? 300 : 150;

  if (!Number.isFinite(avgStepMs) || avgStepMs < minStepMs) {
    return { ok: false, reason: 'invalid-tempo' };
  }

  const endLimitMs = audioDurationMs - 50;
  if (tLast + avgStepMs > endLimitMs) {
    return { ok: false, reason: 'already-complete' };
  }

  const generated: number[] = [];
  const MAX_GENERATED = 2000;
  for (let k = 1; k <= MAX_GENERATED; k++) {
    const nextT = Math.round(tLast + k * avgStepMs);
    if (nextT > endLimitMs) break;
    generated.push(nextT);
  }

  if (generated.length === 0) {
    return { ok: false, reason: 'already-complete' };
  }

  const nextMap: BeatSyncMap = {
    ...map,
    timestampsMs: [...pts, ...generated],
  };

  return {
    ok: true,
    nextMap,
    addedCount: generated.length,
    estimatedBpm: estimateBpm(nextMap, beatsPerBar),
  };
}
