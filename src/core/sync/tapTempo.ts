export interface TapTempoResult {
  taps: number[];
  bpm: number | null;
}

/**
 * Computes BPM from the average of the last `maxTaps` (default 4) clicks.
 * If more than `resetAfterMs` (default 2000ms) elapsed since the previous click,
 * resets the averaging window cleanly.
 */
export function recordTapTempoClick(
  previousTaps: number[],
  nowMs: number,
  options: { resetAfterMs?: number; maxTaps?: number; minBpm?: number; maxBpm?: number } = {},
): TapTempoResult {
  const { resetAfterMs = 2000, maxTaps = 4, minBpm = 20, maxBpm = 320 } = options;

  const shouldReset =
    previousTaps.length > 0 && nowMs - previousTaps[previousTaps.length - 1] > resetAfterMs;

  const nextTaps = shouldReset ? [nowMs] : [...previousTaps, nowMs].slice(-maxTaps);

  if (nextTaps.length < 2) {
    return { taps: nextTaps, bpm: null };
  }

  const totalSpanMs = nextTaps[nextTaps.length - 1] - nextTaps[0];
  const intervals = nextTaps.length - 1;
  if (totalSpanMs <= 0 || intervals <= 0) {
    return { taps: nextTaps, bpm: null };
  }

  const avgIntervalMs = totalSpanMs / intervals;
  const rawBpm = Math.round(60000 / avgIntervalMs);
  const clampedBpm = Math.max(minBpm, Math.min(maxBpm, rawBpm));

  return { taps: nextTaps, bpm: clampedBpm };
}
