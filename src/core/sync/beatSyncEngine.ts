import type { BeatSyncMap, Measure, SongDocument, TimeSignature } from '../model/types';
import { getEffectiveTimeSignature } from '../model/defaults';
import { unrollForm } from '../patterns/formUnroller';

export interface ActiveSyncPosition {
  unrolledIndex: number;
  measureIndex: number;
  slotIndex: number;
  beatNumber: number; // 1-based
  tapIndex: number;
  progressInBeat: number; // 0..1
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

  return {
    unrolledIndex,
    measureIndex,
    slotIndex,
    beatNumber,
    tapIndex,
    progressInBeat,
  };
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
