import type { Measure } from '../model/types';
import { chordFingerprint } from '../chord/chordEngine';
import { unrollForm } from './formUnroller';

export type PatternKind =
  | 'one-bar-repeat'
  | 'two-bar-repeat'
  | 'simple-repeat'
  | 'volta-repeat'
  | 'segno-coda';

export interface PatternSuggestion {
  id: string;
  kind: PatternKind;
  title: string;
  description: string;
  barsSaved: number;
  startIndex: number;
  endIndex: number; // inclusive
  payload:
    | { kind: 'one-bar-repeat'; targetIndex: number }
    | { kind: 'two-bar-repeat'; targetStart: number }
    | { kind: 'simple-repeat'; blockStart: number; blockLen: number; repeatCount: number }
    | {
        kind: 'volta-repeat';
        blockStart: number;
        prefixLen: number;
        endings: Array<{ start: number; len: number }>;
      }
    | {
        kind: 'segno-coda';
        segnoIndex: number;
        toCodaIndex: number;
        dsIndex: number;
        repeatEndIndex: number;
        codaStartIndex: number;
        /** True when returning to measure 0 (D.C.) instead of placing a Segno */
        useDaCapo?: boolean;
        /** True when the entire cycle repeats without a To Coda / Fine exit (e.g. D.S. 2x, D.C. 2x) */
        isPlainJump?: boolean;
        /** Optional repeat count for multi-cycle D.S./D.C. (2x, 3x, 4x) */
        navRepeatCount?: 2 | 3 | 4;
      };
}

/**
 * Builds a measure-ID-anchored key for a pattern suggestion so dismissing it survives:
 * - switching songs and restarting the app (persisted on SongDocument)
 * - inserting, deleting, or compacting unrelated measures elsewhere in the chart
 *   (which shifts numeric indices while keeping untouched measure IDs stable).
 */
export function getSuggestionDismissKey(
  measures: Measure[],
  suggestion: PatternSuggestion,
): string {
  const startId = measures[suggestion.startIndex]?.id;
  const endId = measures[suggestion.endIndex]?.id;
  if (!startId || !endId) return suggestion.id;
  const p = suggestion.payload;
  switch (p.kind) {
    case 'one-bar-repeat':
      return `one-bar-repeat:${startId}`;
    case 'two-bar-repeat':
      return `two-bar-repeat:${startId}:${endId}`;
    case 'simple-repeat':
      return `simple-repeat:${startId}:${endId}:${p.blockLen}:${p.repeatCount}`;
    case 'volta-repeat':
      return `volta-repeat:${startId}:${endId}:${p.prefixLen}:${p.endings.length}`;
    case 'segno-coda': {
      const dsId = measures[p.dsIndex]?.id ?? String(p.dsIndex);
      return `segno-coda:${startId}:${endId}:${dsId}:${p.navRepeatCount ?? 1}:${p.isPlainJump ? 'plain' : 'jump'}`;
    }
  }
}

export function filterDismissedSuggestions(
  measures: Measure[],
  suggestions: PatternSuggestion[],
  dismissedIds?: readonly string[],
): PatternSuggestion[] {
  if (!dismissedIds || dismissedIds.length === 0) return suggestions;
  const dismissedSet = new Set(dismissedIds);
  return suggestions.filter(
    (s) => !dismissedSet.has(s.id) && !dismissedSet.has(getSuggestionDismissKey(measures, s)),
  );
}

/**
 * Computes canonical harmonic fingerprint for each measure, resolving % and //.
 */
export function computeMeasureFingerprints(measures: Measure[]): string[] {
  const fps: string[] = [];
  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    if (m.repeatSymbol === 'one-bar' && i > 0) {
      fps.push(fps[i - 1]);
      continue;
    }
    if (m.repeatSymbol === 'two-bar' && i >= 2) {
      fps.push(fps[i - 2]);
      continue;
    }
    const slotKey = m.slots
      .map((s) => `${s.beat}:${chordFingerprint(s.rawText)}`)
      .filter((entry) => !entry.endsWith(':'))
      .join('|');
    fps.push(slotKey);
  }
  return fps;
}

function isNonEmptyBlock(fps: string[], start: number, len: number): boolean {
  let nonEmpty = 0;
  for (let i = start; i < start + len; i++) {
    if (fps[i] && fps[i].length > 0) nonEmpty++;
  }
  return nonEmpty >= Math.ceil(len * 0.5);
}

function hasAnyContent(fps: string[], start: number, len: number): boolean {
  for (let i = start; i < start + len; i++) {
    if (fps[i] && fps[i].length > 0) return true;
  }
  return false;
}

function hasExistingFormSymbols(measures: Measure[], start: number, end: number): boolean {
  for (let i = start; i <= end; i++) {
    const m = measures[i];
    if (
      m.leftBarline === 'repeat-start' ||
      m.rightBarline === 'repeat-end' ||
      m.volta !== undefined ||
      (m.navMarkers && m.navMarkers.length > 0)
    ) {
      return true;
    }
  }
  return false;
}

function hasExistingNavJumpSymbols(measures: Measure[], start: number, end: number): boolean {
  for (let i = start; i <= end; i++) {
    const m = measures[i];
    if (m.navMarkers && m.navMarkers.length > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Computes repeat/volta interior masks so D.S./D.C./Segno/To Coda/Coda markers
 * NEVER land in the middle of an existing {: ... :} repeat or volta bracket:
 * - `cannotStartAt[i]`: true if measure `i` is strictly inside an open repeat/volta (not its opening bar).
 * - `cannotEndAt[i]`: true if ending a jump at measure `i` would split an open repeat/volta before its end.
 */
function computeRepeatInteriorMasks(measures: Measure[]): {
  cannotStartAt: boolean[];
  cannotEndAt: boolean[];
} {
  const len = measures.length;
  const cannotStartAt = new Array<boolean>(len).fill(false);
  const cannotEndAt = new Array<boolean>(len).fill(false);

  let inRepeat = false;
  let inTrailingVolta = false;

  for (let i = 0; i < len; i++) {
    const m = measures[i];

    if (m.leftBarline === 'repeat-start') {
      inRepeat = true;
      inTrailingVolta = false;
      // Starting Segno/Coda RIGHT AT a repeat-start bar (e.g. [A] {: ... :}) is valid!
      cannotStartAt[i] = false;
    } else if (inRepeat || inTrailingVolta) {
      // Starting Segno/Coda in the middle of {: ... :} or inside a volta ending is invalid!
      cannotStartAt[i] = true;
    }

    if (inRepeat && m.rightBarline === 'repeat-end') {
      inRepeat = false;
      // If a higher volta ending follows immediately (e.g. Casa 2 after Casa 1's :}), track it too
      if (i + 1 < len && measures[i + 1].volta !== undefined) {
        inTrailingVolta = true;
      }
    } else if (inTrailingVolta) {
      const next = i + 1 < len ? measures[i + 1] : undefined;
      if (
        !next ||
        next.leftBarline === 'repeat-start' ||
        Boolean(next.section?.trim()) ||
        (m.rightBarline === 'double' || m.rightBarline === 'final')
      ) {
        inTrailingVolta = false;
      }
    }

    cannotEndAt[i] = inRepeat || inTrailingVolta;
  }

  return { cannotStartAt, cannotEndAt };
}

/**
 * Checks whether a repeat copy's section labels are compatible with the origin block:
 * - Same section label (e.g. [A] == [A]) -> OK
 * - Copy omitted the section label (e.g. [A] vs '') -> OK
 * - Different section label or a new section appearing where origin had none -> MISMATCH
 */
function sectionLabelsCompatible(originSec: string, copySec: string): boolean {
  if (!copySec) return true;
  return originSec === copySec;
}

function blocksEqual(fps: string[], a: number, b: number, len: number): boolean {
  if (a < 0 || b < 0 || a + len > fps.length || b + len > fps.length) return false;
  for (let k = 0; k < len; k++) {
    if (fps[a + k] !== fps[b + k]) return false;
  }
  return true;
}

/**
 * Checks whether a repeated block of `passLen` bars across `passCount` consecutive passes
 * crosses a form/section marker (In, A, B, C...) inside any pass or merges two DIFFERENT sections.
 * Same-section repetitions (e.g. [A] 4 bars + [A] 4 bars) are allowed!
 */
function crossesSectionBoundary(
  measures: Measure[],
  start: number,
  passLen: number,
  passCount: number,
): boolean {
  const baseSec = measures[start]?.section?.trim().toUpperCase() || '';
  for (let p = 0; p < passCount; p++) {
    const pStart = start + p * passLen;
    if (p > 0) {
      const pSec = measures[pStart]?.section?.trim().toUpperCase() || '';
      if (pSec && pSec !== baseSec) return true;
    }
    for (let k = 1; k < passLen; k++) {
      if (measures[pStart + k]?.section?.trim()) return true;
    }
  }
  return false;
}

/**
 * Alignment preference bonus so repeats starting directly on musical section markers
 * ([In], [A], [B], ...) and ending cleanly at section boundaries ALWAYS win over shifted matches!
 */
function phraseAlignmentScore(
  measures: Measure[],
  start: number,
  endIdx: number,
  totalLen: number,
): number {
  let score = 0;
  if (measures[start]?.section) score += 260;
  if (start === 0) score += 40;
  if (endIdx + 1 === totalLen || Boolean(measures[endIdx + 1]?.section)) score += 120;
  if (start % 4 === 0) score += 10;
  else if (start % 2 === 0) score += 3;
  return score;
}

export interface ProjectedBar {
  fp: string;
  tsKey: string;
}

/**
 * Projects the real played sequence of measures (expanding all repeats, voltas, D.S./D.C.,
 * To Coda, Fine, and % / // symbols) into an ordered bar-by-bar harmonic + meter timeline.
 * Trims trailing completely-empty placeholder bars so blank draft bars at the end of a chart
 * do not distort equivalence checks.
 */
export function buildProjectedSequence(measures: Measure[]): ProjectedBar[] {
  const steps = unrollForm(measures);
  const fps = computeMeasureFingerprints(measures);

  const effTsKeys: string[] = [];
  let curTs = '4/4';
  for (let i = 0; i < measures.length; i++) {
    const ts = measures[i].timeSignature;
    if (ts) curTs = `${ts.beats}/${ts.beatType}`;
    effTsKeys.push(curTs);
  }

  const projected: ProjectedBar[] = steps.map((st) => ({
    fp: fps[st.measureIndex] ?? '',
    tsKey: effTsKeys[st.measureIndex] ?? '4/4',
  }));

  let end = projected.length;
  while (end > 0 && projected[end - 1].fp === '') {
    end--;
  }
  return projected.slice(0, end);
}

/**
 * Verifies that applying `candidate` to `measures` preserves the EXACT played form of the song:
 * identical total played bar count and identical resolved harmony + meter at every single
 * unrolled bar index (keeping both MP3 syncMap positions and projected song form 100% intact).
 */
export function verifySuggestionPreservesForm(
  measures: Measure[],
  candidate: PatternSuggestion,
  precomputedBefore?: ProjectedBar[],
): boolean {
  const before = precomputedBefore ?? buildProjectedSequence(measures);
  const afterMeasures = applyPatternSuggestion(measures, candidate);
  const after = buildProjectedSequence(afterMeasures);

  if (after.length !== before.length) return false;
  for (let i = 0; i < before.length; i++) {
    if (after[i].fp !== before[i].fp || after[i].tsKey !== before[i].tsKey) {
      return false;
    }
  }
  return true;
}

/**
 * Deterministic real-time musical pattern detector (<5ms).
 * Every candidate suggestion is verified against `unrollForm(applyPatternSuggestion(...))`
 * to guarantee 100% playback / MP3-sync form equivalence before being surfaced.
 */
export function analyzePatterns(measures: Measure[]): PatternSuggestion[] {
  if (measures.length < 2) return [];

  const fps = computeMeasureFingerprints(measures);
  const beforeProjection = buildProjectedSequence(measures);

  // Trim trailing empty placeholder bars so blank measures at the end of a new chart never pollute patterns
  let n = measures.length;
  while (
    n > 0 &&
    !fps[n - 1] &&
    !measures[n - 1].section &&
    !measures[n - 1].repeatSymbol &&
    !(measures[n - 1].navMarkers?.length)
  ) {
    n--;
  }
  if (n < 2) return [];

  const suggestions: PatternSuggestion[] = [];
  const claimedMacro = new Set<number>();

  // Gather ALL macro candidates (Simple Repeats + Volta Repeats), score them, and pick the cleanest non-overlapping set!
  interface ScoredCandidate {
    suggestion: PatternSuggestion;
    score: number;
  }
  const macroCandidates: ScoredCandidate[] = [];

  // A. Exact Contiguous Simple Repeats: X + X (+ X...) -> {: X :} (supports len >= 3!)
  for (let start = 0; start < n - 2; start++) {
    const maxLen = Math.min(16, Math.floor((n - start) / 2));
    for (let len = maxLen; len >= 3; len--) {
      if (!blocksEqual(fps, start, start + len, len)) continue;
      if (!isNonEmptyBlock(fps, start, len)) continue;

      // Skip if every single bar is identical (better handled by %)
      const allSameBar = Array.from({ length: len }, (_, k) => fps[start + k]).every(
        (fp) => fp === fps[start],
      );
      if (allSameBar) continue;

      let count = 2;
      while (start + len * (count + 1) <= n && blocksEqual(fps, start, start + len * count, len)) {
        count++;
      }

      const endIdx = start + len * count - 1;
      if (hasExistingFormSymbols(measures, start, endIdx)) continue;
      if (crossesSectionBoundary(measures, start, len, count)) continue;

      const barsSaved = len * (count - 1);
      const secLabel = measures[start].section
        ? `Seção ${measures[start].section}`
        : `c.${start + 1}–${start + len}`;

      // Strong simplicity bonus: plain repeats with no volta houses are strongly preferred over multi-house voltas
      const standardBlockBonus = len >= 4 && len <= 12 ? 50 : 0;
      const score =
        barsSaved * 100 +
        100 +
        standardBlockBonus +
        phraseAlignmentScore(measures, start, endIdx, n) -
        start * 0.1;

      macroCandidates.push({
        score,
        suggestion: {
          id: `repeat_${start}_${len}_${count}`,
          kind: 'simple-repeat',
          title: `Retornello ${count > 2 ? `(${count}x) ` : ''}em ${secLabel}`,
          description: `Bloco de ${len} compassos repete ${count}x — economiza ${barsSaved} compassos`,
          barsSaved,
          startIndex: start,
          endIndex: endIdx,
          payload: {
            kind: 'simple-repeat',
            blockStart: start,
            blockLen: len,
            repeatCount: count,
          },
        },
      });
    }
  }

  // B. Volta Repeats (Casas 1, 2, 3, 4): P + E1 + P + E2 (+ P + E3 + P + E4)
  for (let start = 0; start < n - 3; start++) {
    const maxPhrase = Math.min(16, Math.floor((n - start) / 2));
    for (let phraseLen = maxPhrase; phraseLen >= 4; phraseLen--) {
      let prefixLen = 0;
      while (
        prefixLen < phraseLen &&
        start + phraseLen + prefixLen < n &&
        fps[start + prefixLen] === fps[start + phraseLen + prefixLen]
      ) {
        prefixLen++;
      }

      const endingLen = phraseLen - prefixLen;
      if (prefixLen < 2 || endingLen < 1 || endingLen > 4 || prefixLen / phraseLen < 0.5) {
        continue;
      }
      if (!isNonEmptyBlock(fps, start, prefixLen)) continue;

      const endings: Array<{ start: number; len: number }> = [
        { start: start + prefixLen, len: endingLen },
        { start: start + phraseLen + prefixLen, len: endingLen },
      ];

      let nextStart = start + phraseLen * 2;
      while (endings.length < 4 && nextStart + phraseLen <= n) {
        if (blocksEqual(fps, start, nextStart, prefixLen)) {
          endings.push({ start: nextStart + prefixLen, len: endingLen });
          nextStart += phraseLen;
        } else {
          break;
        }
      }

      // Every volta ending MUST have real harmonic content (never an empty trailing bar!)
      if (endings.some((e) => !hasAnyContent(fps, e.start, e.len))) continue;

      const totalEnd = start + phraseLen * endings.length - 1;
      if (hasExistingFormSymbols(measures, start, totalEnd)) continue;
      if (crossesSectionBoundary(measures, start, phraseLen, endings.length)) continue;

      // Skip if all endings are identical (exact repeat handles it cleanly!)
      const allEndingsIdentical = endings.every((e) =>
        blocksEqual(fps, endings[0].start, e.start, endingLen),
      );
      if (allEndingsIdentical) continue;

      // Skip 4-house voltas where endings repeat in a 2-house cycle (E1, E2, E1, E2):
      // musically this is simply a 2x repeat of (P + E1 + P + E2) with zero voltas!
      if (
        endings.length === 4 &&
        blocksEqual(fps, endings[0].start, endings[2].start, endingLen) &&
        blocksEqual(fps, endings[1].start, endings[3].start, endingLen)
      ) {
        continue;
      }

      const barsSaved = prefixLen * (endings.length - 1);
      const secLabel = measures[start].section
        ? `Seção ${measures[start].section}`
        : `c.${start + 1}`;
      const casasList = endings.map((_, idx) => `${idx + 1}`).join(', ');

      // Penalize multi-house volta structural complexity so simpler plain repeats (or 2-house voltas) win
      const extraHouses = Math.max(0, endings.length - 2);
      const voltaComplexityPenalty =
        150 + (extraHouses === 1 ? 200 : extraHouses >= 2 ? 500 : 0);
      const score =
        barsSaved * 100 -
        voltaComplexityPenalty +
        phraseAlignmentScore(measures, start, totalEnd, n) -
        start * 0.1;

      macroCandidates.push({
        score,
        suggestion: {
          id: `volta_${start}_${phraseLen}_${endings.length}`,
          kind: 'volta-repeat',
          title: `Casas ${casasList} em ${secLabel}`,
          description: `Retornello com ${endings.length} casas (${prefixLen}c base + ${endingLen}c final) — economiza ${barsSaved} compassos`,
          barsSaved,
          startIndex: start,
          endIndex: totalEnd,
          payload: {
            kind: 'volta-repeat',
            blockStart: start,
            prefixLen,
            endings,
          },
        },
      });
    }
  }

  // Greedily select the highest-scoring non-overlapping macro patterns
  macroCandidates.sort((a, b) => b.score - a.score);
  for (const cand of macroCandidates) {
    let overlaps = false;
    for (let i = cand.suggestion.startIndex; i <= cand.suggestion.endIndex; i++) {
      if (claimedMacro.has(i)) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;
    if (!verifySuggestionPreservesForm(measures, cand.suggestion, beforeProjection)) continue;
    suggestions.push(cand.suggestion);
    for (let i = cand.suggestion.startIndex; i <= cand.suggestion.endIndex; i++) {
      claimedMacro.add(i);
    }
  }

  // C. Macro Navigation Repeats:
  //    1. Full multi-section cycles (e.g. A B C repeated 2x/3x/4x -> D.S. / D.S. (2x) / D.C. (2x))
  //    2. Partial returns with Coda or Fine (e.g. A B A Coda -> D.C./D.S. al Coda / al Fine, incl. 2x–4x!)
  if (!hasExistingNavJumpSymbols(measures, 0, n - 1) && n >= 8) {
    const hasAnySections = measures.slice(0, n).some((m) => Boolean(m.section?.trim()));
    const { cannotStartAt, cannotEndAt } = computeRepeatInteriorMasks(measures);
    let bestDS: { suggestion: PatternSuggestion; score: number } | null = null;

    // C1. Full multi-section cycle repeats: [s1..s2-1] repeated (fullCopies + 1) times!
    // Triggers when the cycle contains internal section markers (e.g. A -> B -> C) OR exceeds 16 bars.
    for (let s1 = 0; s1 <= n - 8; s1++) {
      if (cannotStartAt[s1]) continue;
      const s1Sec = measures[s1].section?.trim().toUpperCase() || '';
      if (s1 > 0 && !s1Sec && s1 % 4 !== 0) continue;

      for (let s2 = s1 + 4; s2 <= Math.floor((n + s1) / 2); s2++) {
        if (cannotStartAt[s2] || cannotEndAt[s2 - 1]) continue;
        if (fps[s1] !== fps[s2]) continue;
        const cycleLen = s2 - s1;
        const s2Sec = measures[s2].section?.trim().toUpperCase() || '';
        if (!sectionLabelsCompatible(s1Sec, s2Sec)) continue;

        // Require internal section marker (multi-section form like A B C) or cycleLen > 16
        // so short single-section repeats stay with simple {: :}
        let hasInternalSection = false;
        for (let k = 1; k < cycleLen; k++) {
          if (measures[s1 + k]?.section?.trim()) {
            hasInternalSection = true;
            break;
          }
        }
        if (!hasInternalSection && cycleLen <= 16) continue;
        if (!isNonEmptyBlock(fps, s1, cycleLen)) continue;

        // Count consecutive full copies of [s1 .. s2-1] starting at s2 (up to 4 jumps = 4x)
        let fullCopies = 0;
        while (
          fullCopies < 4 &&
          s2 + (fullCopies + 1) * cycleLen <= n &&
          blocksEqual(fps, s1, s2 + fullCopies * cycleLen, cycleLen)
        ) {
          let secMismatch = false;
          for (let k = 0; k < cycleLen; k++) {
            const a = measures[s1 + k]?.section?.trim().toUpperCase() || '';
            const b = measures[s2 + fullCopies * cycleLen + k]?.section?.trim().toUpperCase() || '';
            if (!sectionLabelsCompatible(a, b)) {
              secMismatch = true;
              break;
            }
          }
          if (secMismatch) break;
          fullCopies++;
        }

        if (fullCopies < 1) continue;

        // Check if there is an extra partial return right after the last full copy (e.g. A B A B A Coda)
        const afterFullCopies = s2 + fullCopies * cycleLen;
        let partialMatchLen = 0;
        while (
          afterFullCopies + partialMatchLen < n &&
          partialMatchLen < cycleLen - 2 &&
          fps[s1 + partialMatchLen] === fps[afterFullCopies + partialMatchLen]
        ) {
          if (partialMatchLen > 0) {
            const secA = measures[s1 + partialMatchLen]?.section?.trim().toUpperCase() || '';
            const secB = measures[afterFullCopies + partialMatchLen]?.section?.trim().toUpperCase() || '';
            if (!sectionLabelsCompatible(secA, secB)) break;
          }
          partialMatchLen++;
        }

        const hasPartialReturn = partialMatchLen >= 4 && isNonEmptyBlock(fps, s1, partialMatchLen);
        const partialDupEnd = afterFullCopies + partialMatchLen - 1;
        const plainDupEnd = afterFullCopies - 1;

        const useDaCapo = s1 === 0;
        const secName = measures[s1].section ? `Seção ${measures[s1].section}` : `c.${s1 + 1}`;

        if (
          hasPartialReturn &&
          !cannotEndAt[s1 + partialMatchLen - 1] &&
          (afterFullCopies + partialMatchLen >= n || !cannotStartAt[afterFullCopies + partialMatchLen])
        ) {
          const totalJumps = Math.min(4, fullCopies + 1);
          const navRepeatCount = totalJumps > 1 ? (totalJumps as 2 | 3 | 4) : undefined;
          const codaStart = afterFullCopies + partialMatchLen;
          const hasCodaTail = codaStart < n;
          const barsSaved = fullCopies * cycleLen + partialMatchLen;
          const repLabel = navRepeatCount ? ` (${navRepeatCount}x)` : '';

          let dsScore = barsSaved * 100 - s1 * 0.1;
          if (s1Sec) dsScore += 320;
          else if (hasAnySections && !useDaCapo) dsScore -= 220;
          if (s2Sec) dsScore += 220;
          if (s1Sec && s2Sec && s1Sec === s2Sec) dsScore += 160;
          if (measures[s1 + partialMatchLen]?.section) dsScore += 150;
          if (!hasCodaTail || measures[codaStart]?.section) dsScore += 120;

          const title = useDaCapo
            ? hasCodaTail
              ? `D.C. al Coda${repLabel}`
              : `D.C. al Fine${repLabel}`
            : hasCodaTail
              ? `Segno (𝄋) + Coda (⊕)${repLabel} em ${secName}`
              : `D.S. al Fine${repLabel} em ${secName}`;

          const candidate: PatternSuggestion = {
            id: `ds_cycle_${s1}_${s2}_${partialMatchLen}_${totalJumps}`,
            kind: 'segno-coda',
            title,
            description: `Forma de ${cycleLen}c repete e retorna em c.${s2 + 1}${repLabel} — economiza ${barsSaved} compassos`,
            barsSaved,
            startIndex: s1,
            endIndex: n - 1,
            payload: {
              kind: 'segno-coda',
              segnoIndex: s1,
              toCodaIndex: s1 + partialMatchLen - 1,
              dsIndex: s2 - 1,
              repeatEndIndex: partialDupEnd,
              codaStartIndex: codaStart,
              useDaCapo,
              isPlainJump: false,
              navRepeatCount,
            },
          };

          if (
            (!bestDS || dsScore > bestDS.score) &&
            verifySuggestionPreservesForm(measures, candidate, beforeProjection)
          ) {
            bestDS = { suggestion: candidate, score: dsScore };
          }
        }

        // Always also evaluate pure full-cycle repeat (e.g. A B A B(3x) x2 followed by A(4x) -> D.S.!)
        // so a mismatched partial tail (like 4x vs 2x) never blocks the clean full-cycle D.S.!
        if (afterFullCopies >= n || !cannotStartAt[afterFullCopies]) {
          const totalJumps = Math.min(4, fullCopies);
          const navRepeatCount = totalJumps > 1 ? (totalJumps as 2 | 3 | 4) : undefined;
          const barsSaved = fullCopies * cycleLen;
          const repLabel = navRepeatCount ? ` (${navRepeatCount}x)` : '';
          // Prefer D.S. when s1 > 0 OR when s1 has an explicit section marker (like [A])
          const plainUseDc = s1 === 0 && !s1Sec;

          let dsScore = barsSaved * 100 - s1 * 0.1;
          if (s1Sec) dsScore += 340;
          else if (hasAnySections && !plainUseDc) dsScore -= 220;
          if (s2Sec) dsScore += 220;
          if (s1Sec && s2Sec && s1Sec === s2Sec) dsScore += 180;
          if (afterFullCopies === n || measures[afterFullCopies]?.section) dsScore += 160;

          const title = plainUseDc
            ? `D.C.${repLabel}`
            : `D.S.${repLabel} em ${secName}`;

          const candidate: PatternSuggestion = {
            id: `ds_plain_${s1}_${s2}_${totalJumps}`,
            kind: 'segno-coda',
            title,
            description: `Forma de ${cycleLen} compassos repete ${fullCopies + 1}x — economiza ${barsSaved} compassos`,
            barsSaved,
            startIndex: s1,
            endIndex: plainDupEnd,
            payload: {
              kind: 'segno-coda',
              segnoIndex: s1,
              toCodaIndex: s2 - 1,
              dsIndex: s2 - 1,
              repeatEndIndex: plainDupEnd,
              codaStartIndex: afterFullCopies,
              useDaCapo: plainUseDc,
              isPlainJump: true,
              navRepeatCount,
            },
          };

          if (
            (!bestDS || dsScore > bestDS.score) &&
            verifySuggestionPreservesForm(measures, candidate, beforeProjection)
          ) {
            bestDS = { suggestion: candidate, score: dsScore };
          }
        }
      }
    }

    // C2. Standard non-contiguous D.S. / D.C. al Coda / al Fine (e.g. A B A Coda)
    if (n >= 12) {
      for (let s1 = 0; s1 <= n - 10; s1++) {
        if (cannotStartAt[s1]) continue;
        if (s1 > 0 && !measures[s1].section && s1 % 4 !== 0) continue;

        for (let s2 = s1 + 6; s2 <= n - 4; s2++) {
          if (cannotStartAt[s2] || cannotEndAt[s2 - 1]) continue;
          if (!measures[s2].section && (s2 - s1) % 4 !== 0) continue;

          const s1Sec = measures[s1].section?.trim().toUpperCase() || '';
          const s2Sec = measures[s2].section?.trim().toUpperCase() || '';
          if (!sectionLabelsCompatible(s1Sec, s2Sec)) continue;

          let matchLen = 0;
          while (
            s2 + matchLen < n &&
            s1 + matchLen < s2 &&
            fps[s1 + matchLen] === fps[s2 + matchLen]
          ) {
            if (matchLen > 0) {
              const secA = measures[s1 + matchLen]?.section?.trim().toUpperCase() || '';
              const secB = measures[s2 + matchLen]?.section?.trim().toUpperCase() || '';
              if (!sectionLabelsCompatible(secA, secB)) break;
            }
            matchLen++;
          }

          if (matchLen >= 4 && isNonEmptyBlock(fps, s1, matchLen)) {
            if (cannotEndAt[s1 + matchLen - 1]) continue;
            if (s2 + matchLen < n && cannotStartAt[s2 + matchLen]) continue;
            const gap = s2 - (s1 + matchLen);
            if (gap < 2) continue;
            let overlaps = false;
            for (let i = s2; i < s2 + matchLen; i++) {
              if (claimedMacro.has(i)) {
                overlaps = true;
                break;
              }
            }
            if (overlaps) continue;

            const codaStart = s2 + matchLen;
            const hasCodaTail = codaStart < n;
            const useDaCapo = s1 === 0;
            const barsSaved = matchLen;
            const secName = measures[s1].section ? `Seção ${measures[s1].section}` : `c.${s1 + 1}`;

            let dsScore = barsSaved * 100 - s1 * 0.1;
            if (s1Sec) dsScore += 320;
            else if (hasAnySections && !useDaCapo) dsScore -= 220;
            if (useDaCapo) dsScore += 60;
            if (s2Sec) dsScore += 220;
            if (s1Sec && s2Sec && s1Sec === s2Sec) dsScore += 160;
            if (measures[s1 + matchLen]?.section) dsScore += 150;
            if (!hasCodaTail || measures[codaStart]?.section) dsScore += 120;

            const title = useDaCapo
              ? hasCodaTail
                ? `D.C. al Coda`
                : `D.C. al Fine`
              : hasCodaTail
                ? `Segno (𝄋) + Coda (⊕) em ${secName}`
                : `D.S. al Fine em ${secName}`;

            const candidate: PatternSuggestion = {
              id: `ds_${s1}_${s2}_${matchLen}_1`,
              kind: 'segno-coda',
              title,
              description: `Trecho de ${matchLen} compassos retorna em c.${s2 + 1} — economiza ${barsSaved} compassos`,
              barsSaved,
              startIndex: s1,
              endIndex: n - 1,
              payload: {
                kind: 'segno-coda',
                segnoIndex: s1,
                toCodaIndex: s1 + matchLen - 1,
                dsIndex: s2 - 1,
                repeatEndIndex: s2 + matchLen - 1,
                codaStartIndex: codaStart,
                useDaCapo,
                isPlainJump: false,
              },
            };

            if (
              (!bestDS || dsScore > bestDS.score) &&
              verifySuggestionPreservesForm(measures, candidate, beforeProjection)
            ) {
              bestDS = { suggestion: candidate, score: dsScore };
            }
          }
        }
      }
    }

    if (bestDS) {
      suggestions.push(bestDS.suggestion);
    }
  }

  // D. Local Two-Bar Repeats (//)
  const claimedLocal = new Set<number>();
  for (let i = 2; i < n - 1; i++) {
    if (claimedLocal.has(i) || claimedLocal.has(i + 1)) continue;
    if (
      measures[i].repeatSymbol ||
      measures[i + 1].repeatSymbol ||
      measures[i - 1].section ||
      measures[i].section ||
      measures[i + 1].section
    ) {
      continue;
    }
    if (
      fps[i] &&
      fps[i + 1] &&
      fps[i] !== fps[i + 1] &&
      fps[i] === fps[i - 2] &&
      fps[i + 1] === fps[i - 1]
    ) {
      const twoBarCandidate: PatternSuggestion = {
        id: `twobar_${i}`,
        kind: 'two-bar-repeat',
        title: `Repetição de 2 compassos (//) em c.${i + 1}–${i + 2}`,
        description: `Repete os 2 compassos anteriores com símbolo //`,
        barsSaved: 0,
        startIndex: i,
        endIndex: i + 1,
        payload: { kind: 'two-bar-repeat', targetStart: i },
      };
      if (verifySuggestionPreservesForm(measures, twoBarCandidate, beforeProjection)) {
        suggestions.push(twoBarCandidate);
        claimedLocal.add(i);
        claimedLocal.add(i + 1);
      }
    }
  }

  // E. Local Single-Bar Repeats (%)
  for (let i = 1; i < n; i++) {
    if (claimedLocal.has(i)) continue;
    const m = measures[i];
    if (m.repeatSymbol || m.section || m.leftBarline === 'repeat-start' || m.volta !== undefined) {
      continue;
    }
    if (fps[i] && fps[i] === fps[i - 1]) {
      const oneBarCandidate: PatternSuggestion = {
        id: `onebar_${i}`,
        kind: 'one-bar-repeat',
        title: `Símbolo % no compasso ${i + 1}`,
        description: `Compasso idêntico ao c.${i} — substituir por %`,
        barsSaved: 0,
        startIndex: i,
        endIndex: i,
        payload: { kind: 'one-bar-repeat', targetIndex: i },
      };
      if (verifySuggestionPreservesForm(measures, oneBarCandidate, beforeProjection)) {
        suggestions.push(oneBarCandidate);
      }
    }
  }

  return suggestions;
}

function cloneMeasures(measures: Measure[]): Measure[] {
  return measures.map((m) => ({
    ...m,
    navMarkers: m.navMarkers ? [...m.navMarkers] : undefined,
    slots: m.slots.map((s) => ({ ...s })),
    annotations: m.annotations.map((a) => ({ ...a })),
    rhythmAnnotations: m.rhythmAnnotations?.map((r) => ({
      ...r,
      events: r.events.map((ev) => ({ ...ev })),
    })),
  }));
}

export function applyPatternSuggestion(
  measures: Measure[],
  suggestion: PatternSuggestion,
): Measure[] {
  const next = cloneMeasures(measures);
  const p = suggestion.payload;

  if (p.kind === 'one-bar-repeat') {
    const m = next[p.targetIndex];
    if (!m) return next;
    m.repeatSymbol = 'one-bar';
    m.slots = m.slots.map((s) => ({ ...s, rawText: '' }));
    return next;
  }

  if (p.kind === 'two-bar-repeat') {
    const m1 = next[p.targetStart];
    const m2 = next[p.targetStart + 1];
    if (!m1 || !m2) return next;
    m1.repeatSymbol = 'two-bar';
    m1.slots = m1.slots.map((s) => ({ ...s, rawText: '' }));
    m2.repeatSymbol = undefined;
    m2.slots = m2.slots.map((s) => ({ ...s, rawText: '' }));
    return next;
  }

  if (p.kind === 'simple-repeat') {
    const { blockStart, blockLen, repeatCount } = p;
    const blockEnd = blockStart + blockLen - 1;
    const removeStart = blockStart + blockLen;
    const removeCount = blockLen * (repeatCount - 1);

    next[blockStart].leftBarline = 'repeat-start';
    next[blockEnd].rightBarline = 'repeat-end';
    if (repeatCount > 2) {
      next[blockEnd].repeatCount = repeatCount;
    }
    next.splice(removeStart, removeCount);
    return next;
  }

  if (p.kind === 'volta-repeat') {
    const { blockStart, prefixLen, endings } = p;
    const prefixEnd = blockStart + prefixLen - 1;
    const phraseLen = prefixLen + endings[0].len;
    const totalConsumed = phraseLen * endings.length;

    const prefixSlice = next.slice(blockStart, prefixEnd + 1);
    prefixSlice[0].leftBarline = 'repeat-start';

    const endingSlices: Measure[] = [];
    endings.forEach((ending, idx) => {
      const casaNum = (idx + 1) as 1 | 2 | 3 | 4;
      const slice = next.slice(ending.start, ending.start + ending.len);
      slice[0].volta = casaNum;
      if (idx < endings.length - 1) {
        slice[slice.length - 1].rightBarline = 'repeat-end';
      } else {
        slice[slice.length - 1].rightBarline = slice[slice.length - 1].rightBarline || 'double';
      }
      endingSlices.push(...slice);
    });

    next.splice(blockStart, totalConsumed, ...prefixSlice, ...endingSlices);
    return next;
  }

  if (p.kind === 'segno-coda') {
    const {
      segnoIndex,
      toCodaIndex,
      dsIndex,
      repeatEndIndex,
      codaStartIndex,
      useDaCapo,
      isPlainJump,
      navRepeatCount,
    } = p;
    const addMarker = (idx: number, marker: NonNullable<Measure['navMarkers']>[number]) => {
      const m = next[idx];
      if (!m) return;
      m.navMarkers = m.navMarkers ?? [];
      if (!m.navMarkers.includes(marker)) m.navMarkers.push(marker);
    };

    if (!useDaCapo) {
      addMarker(segnoIndex, 'segno');
    }

    if (isPlainJump) {
      addMarker(dsIndex, useDaCapo ? 'dc' : 'ds');
      if (navRepeatCount && navRepeatCount > 1) {
        next[dsIndex].navRepeatCount = navRepeatCount;
      }
      next[dsIndex].rightBarline = 'double';
      const dupStart = dsIndex + 1;
      const dupLen = repeatEndIndex - dupStart + 1;
      next.splice(dupStart, dupLen);
      return next;
    }

    const hasCodaTail =
      codaStartIndex < next.length &&
      next
        .slice(codaStartIndex)
        .some(
          (m) =>
            Boolean(m.section?.trim()) ||
            Boolean(m.repeatSymbol) ||
            Boolean(m.navMarkers?.length) ||
            m.slots.some((s) => s.rawText.trim().length > 0),
        );
    if (hasCodaTail) {
      addMarker(toCodaIndex, 'to-coda');
      addMarker(dsIndex, useDaCapo ? 'dc-al-coda' : 'ds-al-coda');
      if (navRepeatCount && navRepeatCount > 1) {
        next[dsIndex].navRepeatCount = navRepeatCount;
      }
      next[dsIndex].rightBarline = 'double';
      next[dsIndex].lineBreakAfter = true;
      addMarker(codaStartIndex, 'coda');
      next[codaStartIndex].leftBarline = 'double';
    } else {
      addMarker(toCodaIndex, 'fine');
      addMarker(dsIndex, useDaCapo ? 'dc-al-fine' : 'ds-al-fine');
      if (navRepeatCount && navRepeatCount > 1) {
        next[dsIndex].navRepeatCount = navRepeatCount;
      }
      next[dsIndex].rightBarline = 'double';
    }

    const dupStart = dsIndex + 1;
    const dupLen = repeatEndIndex - dupStart + 1;
    next.splice(dupStart, dupLen);
    return next;
  }

  return next;
}

export function autoCompactMeasures(
  measures: Measure[],
  options: {
    oneBar: boolean;
    twoBar: boolean;
    repeats: boolean;
    voltas: boolean;
    segnoCoda: boolean;
  } = { oneBar: true, twoBar: true, repeats: true, voltas: true, segnoCoda: true },
): Measure[] {
  let current = cloneMeasures(measures);

  for (let pass = 0; pass < 10; pass++) {
    const sugs = analyzePatterns(current).filter((s) => {
      if (s.kind === 'volta-repeat') return options.voltas;
      if (s.kind === 'simple-repeat') return options.repeats;
      if (s.kind === 'segno-coda') return options.segnoCoda;
      return false;
    });
    if (sugs.length === 0) break;
    // Apply the highest-priority (lowest structural complexity) suggestion first
    current = applyPatternSuggestion(current, sugs[0]);
  }

  if (options.twoBar) {
    const twoBars = analyzePatterns(current).filter((s) => s.kind === 'two-bar-repeat');
    for (const s of twoBars) {
      current = applyPatternSuggestion(current, s);
    }
  }

  if (options.oneBar) {
    const oneBars = analyzePatterns(current).filter((s) => s.kind === 'one-bar-repeat');
    for (const s of oneBars) {
      current = applyPatternSuggestion(current, s);
    }
  }

  return current;
}
