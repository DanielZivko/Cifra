import type { Measure, SongDocument, TimeSignature } from '../model/types';
import { genId, getEffectiveTimeSignature } from '../model/defaults';
import { parseNavJumpText, parseRepeatCountText } from './navTextParser';

export interface UnrolledStep {
  unrolledIndex: number;
  measureIndex: number;
  pass: number;
}

export interface FormRealBarStats {
  writtenBars: number;
  realBars: number;
  hasFormRepeats: boolean;
}

/**
 * Unrolls a chart containing repeats ({: :}), multi-bar volta brackets (1..4),
 * Segno (𝄋), D.S./D.C. al Coda/Fine, To Coda, Fine, and Coda into
 * the exact linear playback sequence — preserving every manual repeat structure.
 */
export function unrollForm(measures: Measure[]): UnrolledStep[] {
  if (measures.length === 0) return [];

  const steps: UnrolledStep[] = [];
  const maxSteps = Math.max(256, measures.length * 16);

  // Precompute the active volta number for every measure, supporting multi-bar volta endings!
  // E.g. Casa 1 starts at measure 4 (volta: 1), continues through measure 5 (rightBarline: 'repeat-end'),
  // then Casa 2 starts at measure 6 (volta: 2) and continues through measure 7.
  const effectiveVolta: Array<number | undefined> = new Array(measures.length).fill(undefined);
  let runningVolta: number | undefined = undefined;
  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    if (m.volta !== undefined) {
      runningVolta = m.volta;
    } else if (
      runningVolta !== undefined &&
      (m.leftBarline === 'repeat-start' ||
        m.section !== undefined ||
        (i > 0 && measures[i - 1].rightBarline === 'repeat-end'))
    ) {
      runningVolta = undefined;
    }
    effectiveVolta[i] = runningVolta;
  }

  // Track how many times each repeat-end index has already looped back
  const repeatLoopsDone = new Map<number, number>();
  // Track current pass count for the enclosing repeat region (1-based)
  const regionPass = new Map<number, number>();
  // Track how many times each D.S. / D.C. measure has jumped back (supports 1x, 2x, 3x, 4x!)
  const navJumpsDone = new Map<number, number>();
  let activeNavJump: { kind: 'coda' | 'fine' | 'plain'; isFinalReturn: boolean } | null = null;
  let jumpingToCoda = false;

  const findSegnoIndex = (): number =>
    measures.findIndex((m) => m.navMarkers?.includes('segno'));
  const findCodaIndex = (): number =>
    measures.findIndex((m) => m.navMarkers?.includes('coda'));

  const findRepeatStartBefore = (endIdx: number): number => {
    for (let j = endIdx; j >= 0; j--) {
      if (measures[j].leftBarline === 'repeat-start') return j;
    }
    return 0;
  };

  // Detect how many volta endings belong to a repeat region starting at startIdx
  const countVoltasAfter = (startIdx: number): number => {
    let maxVolta = 0;
    for (let j = startIdx; j < measures.length; j++) {
      const m = measures[j];
      if (j > startIdx && m.leftBarline === 'repeat-start') break;
      if (m.volta && m.volta > maxVolta) maxVolta = m.volta;
    }
    return maxVolta;
  };

  let idx = 0;

  while (idx >= 0 && idx < measures.length && steps.length < maxSteps) {
    const m = measures[idx];

    // If entering a repeat-start region, ensure regionPass has an entry
    if (m.leftBarline === 'repeat-start' && !regionPass.has(idx)) {
      regionPass.set(idx, 1);
    }

    // Determine active repeat-start region for volta skipping
    const activeStart = findRepeatStartBefore(idx);
    const currentPass = regionPass.get(activeStart) ?? 1;

    // If this measure belongs to a volta bracket for a different pass, skip it cleanly
    const measureVolta = effectiveVolta[idx];
    if (measureVolta !== undefined && measureVolta !== currentPass) {
      idx += 1;
      continue;
    }

    steps.push({
      unrolledIndex: steps.length,
      measureIndex: idx,
      pass: currentPass,
    });

    // If we are on the final D.S./D.C. return and hit Fine -> stop
    if (activeNavJump?.kind === 'fine' && activeNavJump.isFinalReturn && m.navMarkers?.includes('fine')) {
      break;
    }

    // If we are on the final D.S./D.C. return and hit To Coda -> jump to Coda
    if (
      activeNavJump?.kind === 'coda' &&
      activeNavJump.isFinalReturn &&
      m.navMarkers?.includes('to-coda') &&
      !jumpingToCoda
    ) {
      const codaIdx = findCodaIndex();
      if (codaIdx !== -1) {
        jumpingToCoda = true;
        idx = codaIdx;
        continue;
      }
    }

    // Handle repeat-end barline (respected on ALL passes, including D.S. and D.C. returns!)
    if (m.rightBarline === 'repeat-end') {
      const startIdx = findRepeatStartBefore(idx);
      const maxVoltas = countVoltasAfter(startIdx);
      const textRepeatCount = m.annotations
        .map((a) => parseRepeatCountText(a.text)?.repeatCount)
        .find((c): c is number => typeof c === 'number' && c >= 2);
      const desiredTotalPasses = Math.max(textRepeatCount ?? m.repeatCount ?? 2, maxVoltas || 2);
      const loopsSoFar = repeatLoopsDone.get(idx) ?? 0;

      const shouldLoop =
        measureVolta !== undefined
          ? currentPass < desiredTotalPasses && loopsSoFar < 1
          : loopsSoFar < desiredTotalPasses - 1;

      if (shouldLoop) {
        repeatLoopsDone.set(idx, loopsSoFar + 1);
        regionPass.set(startIdx, currentPass + 1);
        idx = startIdx;
        continue;
      }
    }

    // Handle D.S. (al Coda / al Fine / plain 2x..Nx) — recognizes both navMarkers and editable text annotations!
    const textJump = m.annotations.map((a) => parseNavJumpText(a.text)).find((p) => p !== null);
    const hasDsCoda = m.navMarkers?.includes('ds-al-coda') || textJump?.marker === 'ds-al-coda';
    const hasDsFine = m.navMarkers?.includes('ds-al-fine') || textJump?.marker === 'ds-al-fine';
    const hasDsPlain = m.navMarkers?.includes('ds') || textJump?.marker === 'ds';
    if (hasDsCoda || hasDsFine || hasDsPlain) {
      const maxJumps = textJump?.repeatCount ?? m.navRepeatCount ?? 1;
      const done = navJumpsDone.get(idx) ?? 0;
      const segnoIdx = findSegnoIndex();
      if (done < maxJumps && segnoIdx !== -1) {
        const nextDone = done + 1;
        navJumpsDone.set(idx, nextDone);
        activeNavJump = {
          kind: hasDsCoda ? 'coda' : hasDsFine ? 'fine' : 'plain',
          isFinalReturn: nextDone >= maxJumps,
        };
        regionPass.clear();
        repeatLoopsDone.clear();
        idx = segnoIdx;
        continue;
      }
    }

    // Handle D.C. (al Coda / al Fine / plain 2x..Nx) — recognizes both navMarkers and editable text annotations!
    const hasDcCoda = m.navMarkers?.includes('dc-al-coda') || textJump?.marker === 'dc-al-coda';
    const hasDcFine = m.navMarkers?.includes('dc-al-fine') || textJump?.marker === 'dc-al-fine';
    const hasDcPlain = m.navMarkers?.includes('dc') || textJump?.marker === 'dc';
    if (hasDcCoda || hasDcFine || hasDcPlain) {
      const maxJumps = textJump?.repeatCount ?? m.navRepeatCount ?? 1;
      const done = navJumpsDone.get(idx) ?? 0;
      if (done < maxJumps) {
        const nextDone = done + 1;
        navJumpsDone.set(idx, nextDone);
        activeNavJump = {
          kind: hasDcCoda ? 'coda' : hasDcFine ? 'fine' : 'plain',
          isFinalReturn: nextDone >= maxJumps,
        };
        regionPass.clear();
        repeatLoopsDone.clear();
        idx = 0;
        continue;
      }
    }

    idx += 1;
  }

  return steps;
}

/**
 * Returns written vs real (unrolled) bar counts and whether the chart uses form repeats.
 */
export function getFormRealBarStats(measures: Measure[]): FormRealBarStats {
  const unrolled = unrollForm(measures);
  const hasSymbols = measures.some(
    (m) =>
      m.leftBarline === 'repeat-start' ||
      m.rightBarline === 'repeat-end' ||
      m.volta !== undefined ||
      m.repeatSymbol !== undefined ||
      (m.navMarkers && m.navMarkers.length > 0),
  );
  return {
    writtenBars: measures.length,
    realBars: unrolled.length,
    hasFormRepeats: hasSymbols || unrolled.length !== measures.length,
  };
}

function stripNavigationAnnotations(annotations: Measure['annotations']): Measure['annotations'] {
  const out: Measure['annotations'] = [];
  for (const ann of annotations) {
    const raw = ann.text ?? '';
    const trimmed = raw.trim();
    if (!trimmed) continue;

    // Remove pure navigation/form labels like "Fine", "To Coda", "Coda", "Al Coda"
    if (/^(?:fine|to\s+coda|al\s+coda|coda|segno|dal\s+segno|da\s+capo)\.?$/i.test(trimmed)) {
      continue;
    }

    const navJump = parseNavJumpText(raw);
    if (navJump) {
      const rest = navJump.trailing.replace(/^[\s\-–—:,;]+/, '').trim();
      if (rest) {
        out.push({ ...ann, text: rest });
      }
      continue;
    }

    const repCount = parseRepeatCountText(raw);
    if (repCount) {
      const rest = repCount.trailing.replace(/^[\s\-–—:,;]+/, '').trim();
      if (rest) {
        out.push({ ...ann, text: rest });
      }
      continue;
    }

    out.push(ann);
  }
  return out;
}

/**
 * Builds a non-destructive linear view of a SongDocument, resolving all repeats ({: :}),
 * voltas (1..4), D.S./D.C., Segno/Coda, and local repeat symbols (% and //) while preserving
 * mid-song time signatures and returning the exact UnrolledStep[] mapping back to song.measures!
 */
export function buildLinearViewSong(song: SongDocument): {
  linearSong: SongDocument;
  steps: UnrolledStep[];
} {
  const steps = unrollForm(song.measures);
  const linearMeasures: Measure[] = [];
  let prevEffTs: TimeSignature = song.meta.timeSignature;

  steps.forEach((step, i) => {
    const src = song.measures[step.measureIndex];
    const effTs = getEffectiveTimeSignature(
      song.measures,
      song.meta.timeSignature,
      step.measureIndex,
    );

    // Resolve % (one-bar) and // (two-bar) into actual visible chords in Linear View
    let resolvedSlots = src.slots;
    if (src.repeatSymbol === 'one-bar' && i >= 1) {
      resolvedSlots = linearMeasures[i - 1].slots;
    } else if (src.repeatSymbol === 'two-bar' && i >= 2) {
      resolvedSlots = linearMeasures[i - 2].slots;
    } else if (
      step.measureIndex >= 1 &&
      song.measures[step.measureIndex - 1]?.repeatSymbol === 'two-bar' &&
      i >= 2
    ) {
      // Second bar of a // two-bar repeat pair
      resolvedSlots = linearMeasures[i - 2].slots;
    }

    const meterChanged =
      i > 0 && (effTs.beats !== prevEffTs.beats || effTs.beatType !== prevEffTs.beatType);
    prevEffTs = effTs;

    const cleanAnns = stripNavigationAnnotations(src.annotations);

    linearMeasures.push({
      id: `lin_${i}_${src.id}`,
      section: src.section,
      leftBarline: i === 0 ? 'double' : src.section ? 'double' : 'single',
      rightBarline: i === steps.length - 1 ? 'double' : 'single',
      timeSignature: meterChanged ? { ...effTs } : i === 0 ? src.timeSignature : undefined,
      widthScale: src.widthScale,
      slots: resolvedSlots.map((s, sIdx) => ({ ...s, id: `lin_${i}_s_${sIdx}` })),
      annotations: cleanAnns.map((a, aIdx) => ({ ...a, id: `lin_${i}_a_${aIdx}` })),
      rhythmAnnotations: src.rhythmAnnotations?.map((r, rIdx) => ({
        ...r,
        id: `lin_${i}_r_${rIdx}`,
        events: r.events.map((ev, eIdx) => ({ ...ev, id: `lin_${i}_r_${rIdx}_e_${eIdx}` })),
      })),
    });
  });

  return {
    linearSong: {
      ...song,
      measures: linearMeasures,
    },
    steps,
  };
}

/**
 * Materializes the exact unfolded Linear View into permanent editable Measure[] with fresh IDs,
 * completely removing all repeat barlines, voltas, D.S./D.C., Segno, Coda, To Coda, Fine, % and //.
 */
export function materializeLinearMeasures(song: SongDocument): Measure[] {
  const { linearSong } = buildLinearViewSong(song);
  return linearSong.measures.map((m) => ({
    ...m,
    id: genId('m'),
    slots: m.slots.map((s) => ({ ...s, id: genId('slot') })),
    annotations: m.annotations.map((a) => ({ ...a, id: genId('ann') })),
    rhythmAnnotations: m.rhythmAnnotations?.map((r) => ({
      ...r,
      id: genId('rhy'),
      events: r.events.map((ev) => ({ ...ev, id: genId('rev') })),
    })),
  }));
}

/**
 * Expands a compacted chart back into a flat linear sequence of measures
 * (resolving repeats, voltas, D.S./D.C., and Coda) for Linear editing mode.
 */
export function expandToLinearMeasures(measures: Measure[]): Measure[] {
  const unrolled = unrollForm(measures);
  return unrolled.map((step, i) => {
    const src = measures[step.measureIndex];
    const clonedSlots = src.slots.map((s) => ({ ...s, id: genId('slot') }));
    const clonedAnns = src.annotations.map((a) => ({ ...a, id: genId('ann') }));
    return {
      id: genId('m'),
      section: step.pass === 1 || src.section ? src.section : undefined,
      leftBarline: i === 0 ? 'double' : 'single',
      rightBarline: i === unrolled.length - 1 ? 'double' : 'single',
      repeatSymbol: src.repeatSymbol,
      slots: clonedSlots,
      annotations: clonedAnns,
      rhythmAnnotations: src.rhythmAnnotations?.map((r) => ({
        ...r,
        id: genId('rhy'),
        events: r.events.map((ev) => ({ ...ev, id: genId('rev') })),
      })),
    };
  });
}
