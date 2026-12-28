import type {
  Measure,
  RhythmAnnotation,
  RhythmDuration,
  RhythmEvent,
  TimeSignature,
} from '../model/types';
import type { RenderPrimitive, RhythmEventHitBox } from './sceneTypes';

const RHYTHM_INK = '#222222';

/**
 * Total rhythmic capacity of a measure expressed in quarter-note beats.
 * Examples: 4/4 -> 4.0, 3/4 -> 3.0, 2/4 -> 2.0, 6/8 -> 3.0, 12/8 -> 6.0.
 */
export function measureCapacityInQuarterBeats(ts: TimeSignature): number {
  const beats = Math.max(1, ts.beats || 4);
  const beatType = Math.max(1, ts.beatType || 4);
  return beats * (4 / beatType);
}

/**
 * Converts a measure's slot index into a 0-based quarter-note beat offset inside the measure.
 * Example in 4/4: slot 0 (beat 1) -> 0, slot 1 (beat 2) -> 1, slot 2 (beat 3) -> 2, beat 2.5 -> 1.5.
 */
export function slotToStartBeatOffset(
  measure: Pick<Measure, 'slots'>,
  slotIndex: number,
  ts: TimeSignature,
): number {
  const slots = measure.slots;
  if (!slots || slots.length <= 1 || slotIndex <= 0) return 0;
  const clampedIdx = Math.max(0, Math.min(slotIndex, slots.length - 1));
  const capacityQ = measureCapacityInQuarterBeats(ts);
  const beatType = Math.max(1, ts.beatType || 4);
  const slot = slots[clampedIdx];
  const rawOffset =
    typeof slot?.beat === 'number' && Number.isFinite(slot.beat)
      ? (slot.beat - 1) * (4 / beatType)
      : (clampedIdx / slots.length) * capacityQ;
  const snapped = Math.round(rawOffset * 16) / 16;
  return Math.max(0, Math.min(Math.max(0, capacityQ - 0.25), snapped));
}

/**
 * Finds the slot index inside a measure closest to a 0-based quarter-note beat offset.
 */
export function startBeatOffsetToSlotIndex(
  measure: Pick<Measure, 'slots'>,
  offsetQ: number,
  ts: TimeSignature,
): number {
  const slots = measure.slots;
  if (!slots || slots.length <= 1) return 0;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < slots.length; i += 1) {
    const dist = Math.abs(slotToStartBeatOffset(measure, i, ts) - offsetQ);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function rhythmDurationInBeats(duration: RhythmDuration, dotted?: boolean): number {
  let base: number;
  switch (duration) {
    case 'whole':
      base = 4;
      break;
    case 'half':
      base = 2;
      break;
    case 'quarter':
      base = 1;
      break;
    case 'eighth':
      base = 0.5;
      break;
    case 'sixteenth':
      base = 0.25;
      break;
  }
  return dotted ? base * 1.5 : base;
}

/**
 * Effective rhythmic duration of an event within a measure of `capacityQ` quarter-note beats
 * (a whole note/rest in 2/4 or 3/4 fills the measure capacity cleanly).
 */
export function effectiveEventQuarterBeats(
  duration: RhythmDuration,
  dotted: boolean | undefined,
  capacityQ: number,
): number {
  const raw = rhythmDurationInBeats(duration, dotted);
  if (duration === 'whole' && !dotted && capacityQ < 4) {
    return capacityQ;
  }
  return raw;
}

function emitRestPrimitives(
  primitives: RenderPrimitive[],
  duration: RhythmDuration,
  cx: number,
  midY: number,
): void {
  switch (duration) {
    case 'whole': {
      // Ledger line + solid block hanging below
      primitives.push(
        {
          type: 'line',
          x1: cx - 4.2,
          y1: midY - 1.4,
          x2: cx + 4.2,
          y2: midY - 1.4,
          strokeWidth: 0.9,
          color: RHYTHM_INK,
        },
        {
          type: 'rect',
          x: cx - 2.6,
          y: midY - 1.4,
          width: 5.2,
          height: 2.7,
          fill: RHYTHM_INK,
        },
      );
      break;
    }
    case 'half': {
      // Ledger line + solid block sitting above
      primitives.push(
        {
          type: 'line',
          x1: cx - 4.2,
          y1: midY + 1.4,
          x2: cx + 4.2,
          y2: midY + 1.4,
          strokeWidth: 0.9,
          color: RHYTHM_INK,
        },
        {
          type: 'rect',
          x: cx - 2.6,
          y: midY - 1.3,
          width: 5.2,
          height: 2.7,
          fill: RHYTHM_INK,
        },
      );
      break;
    }
    case 'quarter': {
      // Crisp vector quarter-rest squiggle (matches classic engraving)
      const d = [
        `M ${(cx - 1.1).toFixed(2)} ${(midY - 5.4).toFixed(2)}`,
        `L ${(cx + 1.7).toFixed(2)} ${(midY - 2.1).toFixed(2)}`,
        `L ${(cx - 1.4).toFixed(2)} ${(midY + 0.5).toFixed(2)}`,
        `L ${(cx + 1.5).toFixed(2)} ${(midY + 3.2).toFixed(2)}`,
        `Q ${(cx - 1.4).toFixed(2)} ${(midY + 2.6).toFixed(2)} ${(cx - 1.3).toFixed(2)} ${(midY + 4.6).toFixed(2)}`,
        `Q ${(cx - 1.2).toFixed(2)} ${(midY + 5.7).toFixed(2)} ${(cx + 0.3).toFixed(2)} ${(midY + 6.0).toFixed(2)}`,
      ].join(' ');
      primitives.push({
        type: 'path',
        d,
        stroke: RHYTHM_INK,
        strokeWidth: 1.45,
        lineCap: 'round',
        lineJoin: 'round',
      });
      break;
    }
    case 'eighth': {
      primitives.push(
        {
          type: 'circle',
          cx: cx - 1.4,
          cy: midY - 2.4,
          r: 1.35,
          fill: RHYTHM_INK,
        },
        {
          type: 'path',
          d: `M ${(cx - 0.6).toFixed(2)} ${(midY - 1.8).toFixed(2)} Q ${(cx + 1.1).toFixed(2)} ${(midY - 1.6).toFixed(2)} ${(cx + 2.1).toFixed(2)} ${(midY - 3.6).toFixed(2)} L ${(cx - 1.2).toFixed(2)} ${(midY + 5.0).toFixed(2)}`,
          stroke: RHYTHM_INK,
          strokeWidth: 1.2,
          lineCap: 'round',
          lineJoin: 'round',
        },
      );
      break;
    }
    case 'sixteenth': {
      primitives.push(
        {
          type: 'circle',
          cx: cx - 1.0,
          cy: midY - 3.5,
          r: 1.25,
          fill: RHYTHM_INK,
        },
        {
          type: 'circle',
          cx: cx - 2.0,
          cy: midY - 0.3,
          r: 1.25,
          fill: RHYTHM_INK,
        },
        {
          type: 'path',
          d: `M ${(cx - 0.2).toFixed(2)} ${(midY - 2.9).toFixed(2)} Q ${(cx + 1.3).toFixed(2)} ${(midY - 2.7).toFixed(2)} ${(cx + 2.2).toFixed(2)} ${(midY - 4.4).toFixed(2)} L ${(cx - 1.5).toFixed(2)} ${(midY + 5.4).toFixed(2)}`,
          stroke: RHYTHM_INK,
          strokeWidth: 1.15,
          lineCap: 'round',
          lineJoin: 'round',
        },
        {
          type: 'path',
          d: `M ${(cx - 1.2).toFixed(2)} ${(midY + 0.3).toFixed(2)} Q ${(cx + 0.3).toFixed(2)} ${(midY + 0.4).toFixed(2)} ${(cx + 1.1).toFixed(2)} ${(midY - 1.1).toFixed(2)}`,
          stroke: RHYTHM_INK,
          strokeWidth: 1.15,
          lineCap: 'round',
        },
      );
      break;
    }
  }
}

export interface TrailingRhythmTie {
  x: number;
  tieY: number;
  isBelow: boolean;
}

export interface RenderedRhythmBox {
  x: number;
  y: number;
  width: number;
  height: number;
  firstEventX: number;
  firstEventTieY: number;
  firstEventIsRest: boolean;
  nextCaretX: number;
  trailingTie?: TrailingRhythmTie;
  events: RhythmEventHitBox[];
}

/**
 * Emits a smooth quadratic tie arc (ligadura) connecting (x1, y1) -> (x2, y2),
 * scaling curvature gently with horizontal distance so both intra-bar and cross-barline ties look engraved.
 */
export function emitRhythmTieArc(
  primitives: RenderPrimitive[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  isBelow: boolean,
): void {
  const safeX2 = Math.max(x1 + 5, x2);
  const span = safeX2 - x1;
  const arcHeight = Math.min(8.2, Math.max(4.4, span * 0.14));
  const midX = (x1 + safeX2) / 2;
  const midY = (y1 + y2) / 2;
  const ctrlY = isBelow ? midY + arcHeight : midY - arcHeight;
  primitives.push({
    type: 'path',
    d: `M ${x1.toFixed(2)} ${y1.toFixed(2)} Q ${midX.toFixed(2)} ${ctrlY.toFixed(2)} ${safeX2.toFixed(2)} ${y2.toFixed(2)}`,
    stroke: RHYTHM_INK,
    strokeWidth: 1.15,
    lineCap: 'round',
  });
}

/**
 * Renders a tablature-style RhythmAnnotation (stems + beams/flags, no noteheads, plus vector rests,
 * augmentation dots, and tie arcs) into pure RenderPrimitives.
 * When position === 'below', stems point UP and beams/flags sit at the BOTTOM (inverted).
 */
export function renderRhythmAnnotationPrimitives(
  ann: RhythmAnnotation,
  startX: number,
  yTop: number,
  maxWidth: number,
  primitives: RenderPrimitive[],
  timeSignature: TimeSignature = { beats: 4, beatType: 4 },
  deferTrailingTie = false,
): RenderedRhythmBox | null {
  const events = ann.events;
  if (!events || events.length === 0) return null;

  const height = 16;
  const yBottom = yTop + height;
  const midY = yTop + height / 2;
  const isBelow = ann.position === 'below';

  // Compute beat-accurate horizontal X positions proportional to each figure's true rhythmic value
  // relative to the measure's time signature capacity and optional startBeatOffset!
  const capacityQ = measureCapacityInQuarterBeats(timeSignature);
  const offsetQ = Math.max(0, ann.startBeatOffset ?? 0);
  const eventDurs = events.map((ev) =>
    effectiveEventQuarterBeats(ev.duration, ev.dotted, capacityQ),
  );
  const startBeats: number[] = [];
  let totalBeats = offsetQ;
  for (let i = 0; i < eventDurs.length; i++) {
    startBeats.push(totalBeats);
    totalBeats += eventDurs[i];
  }

  const totalSpanQ = Math.max(capacityQ, totalBeats);
  const padLeft = 5;
  const padRight = 6;
  const usableW = Math.max(20, maxWidth - padLeft - padRight);

  const xs: number[] = [];
  for (let i = 0; i < events.length; i++) {
    const rawX = startX + padLeft + (startBeats[i] / totalSpanQ) * usableW;
    xs.push(rawX);
  }

  // Enforce a tiny minimum separation so ultra-dense 16ths in a very narrow bar never overlap completely
  if (xs.length > 1) {
    const minGap = Math.min(5.5, usableW / Math.max(1, xs.length));
    for (let i = 1; i < xs.length; i++) {
      if (xs[i] < xs[i - 1] + minGap) {
        xs[i] = xs[i - 1] + minGap;
      }
    }
    const maxRight = startX + padLeft + usableW;
    if (xs[xs.length - 1] > maxRight) {
      const overflow = xs[xs.length - 1] - maxRight;
      const span = Math.max(1, xs[xs.length - 1] - xs[0]);
      const compress = Math.max(0.5, (span - overflow) / span);
      for (let i = 1; i < xs.length; i++) {
        xs[i] = xs[0] + (xs[i] - xs[0]) * compress;
      }
    }
  }

  const leftMostX = Math.max(startX, (xs[0] ?? startX + padLeft) - 5);
  const rightMostX = (xs[xs.length - 1] ?? startX + padLeft) + 8;
  const boxX = offsetQ > 1e-4 ? leftMostX : startX;
  const totalW = Math.max(20, Math.min(startX + maxWidth - boxX, rightMostX - boxX));

  // Beam & stem vertical geometry
  // Above: beams at TOP (yTop + 1.8), stems go DOWN to yBottom - 1.5
  // Below (inverted): beams at BOTTOM (yBottom - 1.8), stems go UP to yTop + 1.5
  const beamY = isBelow ? yBottom - 1.8 : yTop + 1.8;
  const beam2Y = isBelow ? beamY - 3.0 : beamY + 3.0;
  const stemFarY = isBelow ? yTop + 1.5 : yBottom - 1.5;
  const halfStemFarY = isBelow ? beamY - 8.2 : beamY + 8.2;

  // 1. Group beamable events (eighth & sixteenth non-rests) breaking on true measure beat boundaries
  const beamGroups: number[][] = [];
  let currentGroup: number[] = [];
  let cumBeats = offsetQ;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const beats = rhythmDurationInBeats(ev.duration, ev.dotted);
    const beamable = !ev.isRest && (ev.duration === 'eighth' || ev.duration === 'sixteenth');

    if (!beamable) {
      if (currentGroup.length > 0) {
        beamGroups.push(currentGroup);
        currentGroup = [];
      }
      cumBeats += beats;
      continue;
    }

    const startBeatBucket = Math.floor(cumBeats + 1e-6);
    if (currentGroup.length > 0) {
      const prevIdx = currentGroup[currentGroup.length - 1];
      const prevBeats = rhythmDurationInBeats(events[prevIdx].duration, events[prevIdx].dotted);
      const prevStartBucket = Math.floor(cumBeats - prevBeats + 1e-6);
      if (startBeatBucket !== prevStartBucket) {
        beamGroups.push(currentGroup);
        currentGroup = [i];
      } else {
        currentGroup.push(i);
      }
    } else {
      currentGroup = [i];
    }
    cumBeats += beats;
  }
  if (currentGroup.length > 0) {
    beamGroups.push(currentGroup);
  }

  const beamedSet = new Set<number>();
  for (const grp of beamGroups) {
    if (grp.length >= 2) {
      for (const idx of grp) beamedSet.add(idx);
    }
  }

  const tieBaseY = isBelow ? yBottom + 0.6 : yTop - 0.6;
  let trailingTie: TrailingRhythmTie | undefined;

  // 2. Draw stems, whole ovals, isolated flags, rests, dots, and ties
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const x = xs[i];

    if (ev.isRest) {
      emitRestPrimitives(primitives, ev.duration, x, midY);
    } else if (ev.duration === 'whole') {
      // Compact hollow oval (whole / breve without cluttering the staff)
      const rx = 3.5;
      const ry = 2.3;
      const d = [
        `M ${(x - rx).toFixed(2)} ${midY.toFixed(2)}`,
        `A ${rx} ${ry} 0 1 0 ${(x + rx).toFixed(2)} ${midY.toFixed(2)}`,
        `A ${rx} ${ry} 0 1 0 ${(x - rx).toFixed(2)} ${midY.toFixed(2)}`,
      ].join(' ');
      primitives.push({
        type: 'path',
        d,
        stroke: RHYTHM_INK,
        strokeWidth: 1.25,
      });
    } else if (ev.duration === 'half') {
      // Classic tablature half note: shorter stem (~60% height)
      primitives.push({
        type: 'line',
        x1: x,
        y1: beamY,
        x2: x,
        y2: halfStemFarY,
        strokeWidth: 1.15,
        color: RHYTHM_INK,
      });
    } else {
      // Quarter, eighth, sixteenth: full-height stem
      primitives.push({
        type: 'line',
        x1: x,
        y1: beamY,
        x2: x,
        y2: stemFarY,
        strokeWidth: 1.1,
        color: RHYTHM_INK,
      });

      // Isolated eighth or sixteenth flag (when not beamed with a neighbor)
      if ((ev.duration === 'eighth' || ev.duration === 'sixteenth') && !beamedSet.has(i)) {
        const dir = isBelow ? -1 : 1; // flag sweeps toward the stem body
        primitives.push({
          type: 'path',
          d: `M ${x.toFixed(2)} ${beamY.toFixed(2)} Q ${(x + 4.2).toFixed(2)} ${(beamY + dir * 1.4).toFixed(2)} ${(x + 4.8).toFixed(2)} ${(beamY + dir * 4.8).toFixed(2)}`,
          stroke: RHYTHM_INK,
          strokeWidth: 1.35,
          lineCap: 'round',
        });
        if (ev.duration === 'sixteenth') {
          primitives.push({
            type: 'path',
            d: `M ${x.toFixed(2)} ${beam2Y.toFixed(2)} Q ${(x + 4.2).toFixed(2)} ${(beam2Y + dir * 1.4).toFixed(2)} ${(x + 4.8).toFixed(2)} ${(beam2Y + dir * 4.8).toFixed(2)}`,
            stroke: RHYTHM_INK,
            strokeWidth: 1.35,
            lineCap: 'round',
          });
        }
      }
    }

    // Augmentation dot (placed near the base of the stem, away from flags and beams!)
    if (ev.dotted) {
      const dotX = ev.isRest ? x + 4.8 : ev.duration === 'whole' ? x + 5.6 : x + 3.4;
      const dotY = ev.isRest
        ? midY + 1.5
        : ev.duration === 'whole'
          ? midY
          : ev.duration === 'half'
            ? isBelow
              ? halfStemFarY + 1.8
              : halfStemFarY - 1.8
            : isBelow
              ? stemFarY + 2.4
              : stemFarY - 2.4;
      primitives.push({
        type: 'circle',
        cx: dotX,
        cy: dotY,
        r: 1.25,
        fill: RHYTHM_INK,
      });
    }

    // Tie arc (ligadura)
    if (ev.tieToNext && !ev.isRest) {
      if (i < events.length - 1) {
        emitRhythmTieArc(primitives, x + 1.0, tieBaseY, xs[i + 1] - 1.0, tieBaseY, isBelow);
      } else {
        trailingTie = { x, tieY: tieBaseY, isBelow };
        if (!deferTrailingTie) {
          emitRhythmTieArc(primitives, x + 1.0, tieBaseY, x + 10.0, tieBaseY, isBelow);
        }
      }
    }
  }

  // 3. Draw horizontal beams for each beam group of >= 2 notes
  for (const grp of beamGroups) {
    if (grp.length < 2) continue;
    const firstX = xs[grp[0]];
    const lastX = xs[grp[grp.length - 1]];

    // Primary beam (8th & 16th)
    primitives.push({
      type: 'line',
      x1: firstX - 0.4,
      y1: beamY,
      x2: lastX + 0.4,
      y2: beamY,
      strokeWidth: 2.1,
      color: RHYTHM_INK,
    });

    // Secondary beam (16th runs & partial beamlets)
    let runStart = -1;
    for (let k = 0; k <= grp.length; k++) {
      const is16 = k < grp.length && events[grp[k]].duration === 'sixteenth';
      if (is16 && runStart === -1) {
        runStart = k;
      } else if (!is16 && runStart !== -1) {
        const runEnd = k - 1;
        if (runEnd > runStart) {
          primitives.push({
            type: 'line',
            x1: xs[grp[runStart]] - 0.4,
            y1: beam2Y,
            x2: xs[grp[runEnd]] + 0.4,
            y2: beam2Y,
            strokeWidth: 1.9,
            color: RHYTHM_INK,
          });
        } else {
          // Single 16th inside a mixed beam group -> short partial beamlet pointing inward
          const idx = grp[runStart];
          const x = xs[idx];
          const pointRight = runStart === 0;
          const beamletW = Math.min(4.8, Math.abs((pointRight ? xs[grp[1]] : xs[grp[runStart - 1]]) - x) * 0.55);
          primitives.push({
            type: 'line',
            x1: pointRight ? x - 0.3 : x - beamletW,
            y1: beam2Y,
            x2: pointRight ? x + beamletW : x + 0.3,
            y2: beam2Y,
            strokeWidth: 1.9,
            color: RHYTHM_INK,
          });
        }
        runStart = -1;
      }
    }
  }

  const eventHitBoxes: RhythmEventHitBox[] = events.map((ev, i) => {
    const cx = xs[i];
    const maxLeft = i > 0 ? Math.max(3.0, (cx - xs[i - 1]) * 0.46) : 5.0;
    const maxRight = i < events.length - 1 ? Math.max(3.0, (xs[i + 1] - cx) * 0.46) : 5.5;
    const leftPad = Math.min(5.0, maxLeft);
    const rightPad = Math.min(ev.dotted ? 6.2 : 5.5, maxRight);
    return {
      eventId: ev.id,
      eventIndex: i,
      x: cx - leftPad,
      y: yTop - 1.5,
      width: leftPad + rightPad,
      height: height + 3,
      startQ: startBeats[i],
      durQ: eventDurs[i],
    };
  });

  const nextCaretX =
    totalBeats < totalSpanQ - 1e-4
      ? Math.min(
          startX + padLeft + usableW - 1,
          startX + padLeft + (totalBeats / totalSpanQ) * usableW,
        )
      : Math.min(startX + maxWidth - 2, (xs[xs.length - 1] ?? startX + padLeft) + 8);

  return {
    x: boxX,
    y: yTop,
    width: totalW,
    height,
    firstEventX: xs[0] ?? startX + padLeft,
    firstEventTieY: tieBaseY,
    firstEventIsRest: Boolean(events[0]?.isRest),
    nextCaretX,
    trailingTie,
    events: eventHitBoxes,
  };
}
