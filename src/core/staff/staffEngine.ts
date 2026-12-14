import type {
  ClefType,
  Measure,
  OssiaMeasure,
  PitchStep,
  RhythmDuration,
  StaffEvent,
  StaffOctaveShift,
  StaffPitch,
} from '../model/types';

export const PITCH_STEPS: readonly PitchStep[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

const STEP_TO_INDEX: Record<PitchStep, number> = {
  C: 0,
  D: 1,
  E: 2,
  F: 3,
  G: 4,
  A: 5,
  B: 6,
};

const STEP_TO_SEMITONE: Record<PitchStep, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const SHARP_ORDER: readonly PitchStep[] = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLAT_ORDER: readonly PitchStep[] = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

/** Canonical staff half-space offsets (0 = bottom line, 8 = top line) for key signatures */
export const TREBLE_SHARP_OFFSETS = [8, 5, 9, 6, 3, 7, 4] as const;
export const TREBLE_FLAT_OFFSETS = [4, 7, 3, 6, 2, 5, 1] as const;
export const BASS_SHARP_OFFSETS = [6, 3, 7, 4, 1, 5, 2] as const;
export const BASS_FLAT_OFFSETS = [2, 5, 1, 4, 0, 3, -1] as const;

/** Comfort bounds in staff half-spaces: -6 = 3rd ledger line below, +14 = 3rd ledger line above */
export const STAFF_COMFORT_MIN_OFFSET = -5; // up to 2.5 ledger lines below (A3 / C2)
export const STAFF_COMFORT_MAX_OFFSET = 13; // up to 2.5 ledger lines above (D6 / F4)

export interface KeySignatureInfo {
  /** Normalized major/minor key label (e.g. 'C', 'Bb', 'F#', 'Am') */
  keyLabel: string;
  /** Signed accidental count: -7..0..+7 (negative = flats, positive = sharps) */
  fifths: number;
  accidental: 'sharp' | 'flat' | 'none';
  count: number;
  /** Ordered affected pitch steps */
  steps: PitchStep[];
  /** Default alteration (-1 | 0 | 1) for each letter step under this key signature */
  alterMap: Record<PitchStep, -1 | 0 | 1>;
  preferFlat: boolean;
}

const KEY_TO_FIFTHS: Record<string, number> = {
  // Major keys
  C: 0,
  G: 1,
  D: 2,
  A: 3,
  E: 4,
  B: 5,
  'F#': 6,
  'C#': 7,
  F: -1,
  Bb: -2,
  Eb: -3,
  Ab: -4,
  Db: -5,
  Gb: -6,
  Cb: -7,
  // Relative minor keys
  Am: 0,
  Em: 1,
  Bm: 2,
  'F#m': 3,
  'C#m': 4,
  'G#m': 5,
  'D#m': 6,
  'A#m': 7,
  Dm: -1,
  Gm: -2,
  Cm: -3,
  Fm: -4,
  Bbm: -5,
  Ebm: -6,
  Abm: -7,
};

const SEMITONE_TO_MAJOR_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SEMITONE_TO_MAJOR_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const SEMITONE_TO_MINOR_SHARP = ['Cm', 'C#m', 'Dm', 'D#m', 'Em', 'Fm', 'F#m', 'Gm', 'G#m', 'Am', 'A#m', 'Bm'];
const SEMITONE_TO_MINOR_FLAT = ['Cm', 'Dbm', 'Dm', 'Ebm', 'Em', 'Fm', 'Gbm', 'Gm', 'Abm', 'Am', 'Bbm', 'Bm'];

const KEY_LABEL_SEMITONE: Record<string, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  'E#': 5,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

export const EMPTY_ALTER_MAP: Record<PitchStep, -1 | 0 | 1> = {
  C: 0,
  D: 0,
  E: 0,
  F: 0,
  G: 0,
  A: 0,
  B: 0,
};

/**
 * Normalizes a key label like 'B♭', 'F♯m', 'gb', 'ebm' to canonical ASCII ('Bb', 'F#m', 'Gb', 'Ebm').
 */
export function normalizeKeyLabel(raw?: string): string {
  if (!raw) return 'C';
  const cleaned = raw.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  const m = cleaned.match(/^([A-Ga-g])([#b]?)(m?)/);
  if (!m) return 'C';
  return `${m[1].toUpperCase()}${m[2]}${m[3]}`;
}

/**
 * Returns complete key signature metadata (accidental count, ordered steps, alterMap) for any key label.
 */
export function getKeySignatureInfo(rawKey?: string): KeySignatureInfo {
  const keyLabel = normalizeKeyLabel(rawKey);
  let fifths = KEY_TO_FIFTHS[keyLabel];
  if (fifths === undefined) {
    // Fallback enharmonic resolution (e.g., G# major -> Ab major, D# major -> Eb major)
    const isMinor = keyLabel.endsWith('m');
    const rootPart = isMinor ? keyLabel.slice(0, -1) : keyLabel;
    const semi = KEY_LABEL_SEMITONE[rootPart] ?? 0;
    const preferFlat = rootPart.includes('b') || [1, 3, 5, 8, 10].includes(semi);
    const fallback = isMinor
      ? (preferFlat ? SEMITONE_TO_MINOR_FLAT[semi] : SEMITONE_TO_MINOR_SHARP[semi])
      : (preferFlat ? SEMITONE_TO_MAJOR_FLAT[semi] : SEMITONE_TO_MAJOR_SHARP[semi]);
    fifths = KEY_TO_FIFTHS[fallback] ?? 0;
  }

  const alterMap: Record<PitchStep, -1 | 0 | 1> = { ...EMPTY_ALTER_MAP };
  const steps: PitchStep[] = [];
  if (fifths > 0) {
    for (let i = 0; i < fifths; i++) {
      const s = SHARP_ORDER[i];
      steps.push(s);
      alterMap[s] = 1;
    }
    return {
      keyLabel,
      fifths,
      accidental: 'sharp',
      count: fifths,
      steps,
      alterMap,
      preferFlat: false,
    };
  }
  if (fifths < 0) {
    const count = Math.abs(fifths);
    for (let i = 0; i < count; i++) {
      const s = FLAT_ORDER[i];
      steps.push(s);
      alterMap[s] = -1;
    }
    return {
      keyLabel,
      fifths,
      accidental: 'flat',
      count,
      steps,
      alterMap,
      preferFlat: true,
    };
  }

  return {
    keyLabel,
    fifths: 0,
    accidental: 'none',
    count: 0,
    steps: [],
    alterMap,
    preferFlat: false,
  };
}

/**
 * Resolves the active KeySignatureInfo for a specific OssiaMeasure given the song's key label.
 */
export function resolveOssiaKeySignature(
  ossia: Pick<OssiaMeasure, 'keySignatureMode' | 'customKey'>,
  songKeyLabel: string,
): KeySignatureInfo {
  if (ossia.keySignatureMode === 'none') {
    return getKeySignatureInfo('C');
  }
  if (ossia.keySignatureMode === 'custom' && ossia.customKey) {
    return getKeySignatureInfo(ossia.customKey);
  }
  return getKeySignatureInfo(songKeyLabel);
}

/**
 * Returns the staff half-space offsets (0 = bottom line, 8 = top line) for the accidentals of a key signature.
 */
export function getKeySignatureStaffOffsets(clef: ClefType, keySig: KeySignatureInfo): number[] {
  if (keySig.count === 0) return [];
  if (keySig.accidental === 'sharp') {
    const table = clef === 'treble' ? TREBLE_SHARP_OFFSETS : BASS_SHARP_OFFSETS;
    return Array.from(table.slice(0, keySig.count));
  }
  const table = clef === 'treble' ? TREBLE_FLAT_OFFSETS : BASS_FLAT_OFFSETS;
  return Array.from(table.slice(0, keySig.count));
}

/**
 * Converts a StaffPitch to MIDI note number (C4 = 60).
 */
export function pitchToMidi(p: Pick<StaffPitch, 'step' | 'alter' | 'octave'>): number {
  return (p.octave + 1) * 12 + STEP_TO_SEMITONE[p.step] + p.alter;
}

/**
 * Converts a StaffPitch to absolute diatonic step index (C0 = 0, D0 = 1, ..., C4 = 28).
 */
export function pitchToDiatonicStep(p: Pick<StaffPitch, 'step' | 'octave'>): number {
  return p.octave * 7 + STEP_TO_INDEX[p.step];
}

/**
 * Converts a StaffPitch to its vertical staff half-space offset on the given clef & octaveShift.
 * 0 = bottom line (E4 on treble, G2 on bass); 4 = middle line (B4 / D3); 8 = top line (F5 / A3).
 */
export function pitchToStaffOffset(
  p: Pick<StaffPitch, 'step' | 'octave'>,
  clef: ClefType,
  octaveShift: StaffOctaveShift = 0,
): number {
  const bottomLineDiatonic = clef === 'treble' ? 4 * 7 + 2 /* E4 = 30 */ : 2 * 7 + 4 /* G2 = 18 */;
  const writtenDiatonic = pitchToDiatonicStep(p) - octaveShift * 7;
  return writtenDiatonic - bottomLineDiatonic;
}

/**
 * Returns true if two pitches represent the same written pitch (same step, alter, octave).
 */
export function isSamePitch(a: StaffPitch, b: StaffPitch): boolean {
  return a.step === b.step && a.alter === b.alter && a.octave === b.octave;
}

/**
 * Sorts chord pitches ascending by diatonic position (then MIDI) and removes duplicates.
 */
export function normalizeChordPitches(pitches: StaffPitch[]): StaffPitch[] {
  const sorted = [...pitches].sort((a, b) => {
    const dDiff = pitchToDiatonicStep(a) - pitchToDiatonicStep(b);
    if (dDiff !== 0) return dDiff;
    return pitchToMidi(a) - pitchToMidi(b);
  });
  const unique: StaffPitch[] = [];
  for (const p of sorted) {
    if (!unique.some((u) => isSamePitch(u, p))) {
      unique.push(p);
    }
  }
  return unique;
}

/**
 * Converts a MIDI note number to a clean StaffPitch, preferring diatonic spelling in the active key signature.
 */
export function midiToPitch(
  midi: number,
  preferFlat: boolean,
  keySigAlterMap?: Record<PitchStep, -1 | 0 | 1>,
): StaffPitch {
  const clamped = Math.max(21, Math.min(108, Math.round(midi)));
  const pc = ((clamped % 12) + 12) % 12;

  // 1. If a key signature map is provided, prefer a diatonic pitch that belongs to the key signature!
  if (keySigAlterMap) {
    for (const step of PITCH_STEPS) {
      const alter = keySigAlterMap[step];
      const stepPc = (STEP_TO_SEMITONE[step] + alter + 12) % 12;
      if (stepPc === pc) {
        // Compute octave such that pitchToMidi === clamped
        const rawOct = Math.floor((clamped - STEP_TO_SEMITONE[step] - alter) / 12) - 1;
        return { step, alter, octave: rawOct };
      }
    }
  }

  // 2. Fallback to standard sharp or flat chromatic spelling (no E#/B#/Fb/Cb)
  const octave = Math.floor(clamped / 12) - 1;
  const SHARP_MAP: Array<[PitchStep, -1 | 0 | 1]> = [
    ['C', 0],
    ['C', 1],
    ['D', 0],
    ['D', 1],
    ['E', 0],
    ['F', 0],
    ['F', 1],
    ['G', 0],
    ['G', 1],
    ['A', 0],
    ['A', 1],
    ['B', 0],
  ];
  const FLAT_MAP: Array<[PitchStep, -1 | 0 | 1]> = [
    ['C', 0],
    ['D', -1],
    ['D', 0],
    ['E', -1],
    ['E', 0],
    ['F', 0],
    ['G', -1],
    ['G', 0],
    ['A', -1],
    ['A', 0],
    ['B', -1],
    ['B', 0],
  ];
  const [step, alter] = preferFlat ? FLAT_MAP[pc] : SHARP_MAP[pc];
  return { step, alter, octave };
}

/**
 * Picks the octave where `step` is closest (in diatonic distance) to `referencePitch` (or clef center).
 * Applies the active key signature's default accidental for `step`.
 */
export function pickNearestOctavePitch(
  step: PitchStep,
  keySigAlterMap: Record<PitchStep, -1 | 0 | 1>,
  clef: ClefType,
  referencePitch?: StaffPitch | null,
  octaveShift: StaffOctaveShift = 0,
): StaffPitch {
  const alter = keySigAlterMap[step] ?? 0;
  const refDiatonic = referencePitch
    ? pitchToDiatonicStep(referencePitch)
    : (clef === 'treble' ? 4 * 7 + 4 /* G4 */ : 3 * 7 + 1 /* D3 */) + octaveShift * 7;

  const stepIdx = STEP_TO_INDEX[step];
  let bestOctave = clef === 'treble' ? 4 : 3;
  let bestDist = Infinity;

  for (let oct = 1; oct <= 7; oct++) {
    const d = oct * 7 + stepIdx;
    const dist = Math.abs(d - refDiatonic);
    if (dist < bestDist) {
      bestDist = dist;
      bestOctave = oct;
    }
  }

  return { step, alter, octave: bestOctave };
}

/**
 * Shifts a StaffPitch chromatically by `deltaSemitones` (+1 or -1 typically).
 */
export function shiftPitchSemitone(
  pitch: StaffPitch,
  deltaSemitones: number,
  preferFlat: boolean,
  keySigAlterMap?: Record<PitchStep, -1 | 0 | 1>,
): StaffPitch {
  return midiToPitch(pitchToMidi(pitch) + deltaSemitones, preferFlat, keySigAlterMap);
}

/**
 * Shifts a StaffPitch by `deltaOctaves` (+1 or -1), keeping step and alter identical.
 */
export function shiftPitchOctave(pitch: StaffPitch, deltaOctaves: number): StaffPitch {
  const nextOct = Math.max(1, Math.min(7, pitch.octave + deltaOctaves));
  return { ...pitch, octave: nextOct };
}

/**
 * Toggles enharmonic spelling for an altered pitch (e.g. C#4 <-> Db4, F#4 <-> Gb4).
 * Natural pitches remain unchanged.
 */
export function togglePitchEnharmonic(pitch: StaffPitch): StaffPitch {
  if (pitch.alter === 0) return pitch;
  const midi = pitchToMidi(pitch);
  // Flip sharp -> flat or flat -> sharp
  const targetPreferFlat = pitch.alter > 0;
  return midiToPitch(midi, targetPreferFlat);
}

export type DisplayedAccidental = 'sharp' | 'flat' | 'natural' | null;

/**
 * Resolves displayed accidentals for every pitch in every event of a measure,
 * following standard per-measure accidental memory (initialized from keySigAlterMap,
 * persisted by (step, octave) until the barline).
 */
export function resolveMeasureAccidentals(
  events: StaffEvent[],
  keySigAlterMap: Record<PitchStep, -1 | 0 | 1>,
): DisplayedAccidental[][] {
  const activeState = new Map<string, -1 | 0 | 1>();
  const result: DisplayedAccidental[][] = [];

  for (const ev of events) {
    if (ev.isRest || ev.pitches.length === 0) {
      result.push([]);
      continue;
    }
    const evAccs: DisplayedAccidental[] = [];
    for (const p of ev.pitches) {
      const key = `${p.step}:${p.octave}`;
      const current = activeState.has(key) ? activeState.get(key)! : keySigAlterMap[p.step];
      if (p.alter !== current || p.forceAccidental) {
        evAccs.push(p.alter === 1 ? 'sharp' : p.alter === -1 ? 'flat' : 'natural');
        activeState.set(key, p.alter);
      } else {
        evAccs.push(null);
      }
    }
    result.push(evAccs);
  }

  return result;
}

/**
 * Computes effective duration of a StaffEvent in quarter-note beats,
 * supporting dotted notes, whole-note measure clamping, and triplets (tuplet === 3).
 */
export function staffEventQuarterBeats(
  ev: Pick<StaffEvent, 'duration' | 'dotted' | 'tuplet'>,
  capacityQ: number,
): number {
  let base: number;
  switch (ev.duration) {
    case 'whole':
      base = !ev.dotted && !ev.tuplet && capacityQ < 4 ? capacityQ : 4;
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
  if (ev.dotted) base *= 1.5;
  if (ev.tuplet === 3) base *= 2 / 3;
  return base;
}

export interface LeadingRestItem {
  duration: RhythmDuration;
  dotted?: boolean;
  beatsQ: number;
  startQ: number;
}

/**
 * Decomposes a mid-measure `startBeatOffset` (in quarter-note beats) into canonical musical rests
 * respecting strong-beat boundaries (e.g. 2.0 -> [half], 1.5 -> [quarter, eighth], 3.0 -> [half, quarter]).
 */
export function decomposeLeadingRests(startBeatOffset: number): LeadingRestItem[] {
  const EPS = 1e-4;
  let remaining = Math.max(0, Math.round(startBeatOffset * 16) / 16);
  let pos = 0;
  const rests: LeadingRestItem[] = [];

  while (remaining > EPS) {
    // Allow half rest only when starting on beat 0 or beat 2 (strong half-bar boundaries)
    if (remaining >= 2 - EPS && Math.abs(pos % 2) < EPS) {
      rests.push({ duration: 'half', beatsQ: 2, startQ: pos });
      pos += 2;
      remaining -= 2;
    } else if (remaining >= 1 - EPS && Math.abs(pos % 1) < EPS) {
      rests.push({ duration: 'quarter', beatsQ: 1, startQ: pos });
      pos += 1;
      remaining -= 1;
    } else if (remaining >= 0.5 - EPS && Math.abs(pos % 0.5) < EPS) {
      rests.push({ duration: 'eighth', beatsQ: 0.5, startQ: pos });
      pos += 0.5;
      remaining -= 0.5;
    } else if (remaining >= 0.25 - EPS) {
      rests.push({ duration: 'sixteenth', beatsQ: 0.25, startQ: pos });
      pos += 0.25;
      remaining -= 0.25;
    } else {
      break;
    }
  }

  return rests;
}

/**
 * Transposes a key label (e.g. 'F', 'Bb', 'Am') by `semitones` using `preferFlat`.
 */
export function transposeKeyLabel(keyLabel: string, semitones: number, preferFlat: boolean): string {
  const norm = normalizeKeyLabel(keyLabel);
  const isMinor = norm.endsWith('m');
  const rootPart = isMinor ? norm.slice(0, -1) : norm;
  const semi = KEY_LABEL_SEMITONE[rootPart];
  if (semi === undefined) return norm;
  const nextSemi = (((semi + semitones) % 12) + 12) % 12;
  if (isMinor) {
    return preferFlat ? SEMITONE_TO_MINOR_FLAT[nextSemi] : SEMITONE_TO_MINOR_SHARP[nextSemi];
  }
  return preferFlat ? SEMITONE_TO_MAJOR_FLAT[nextSemi] : SEMITONE_TO_MAJOR_SHARP[nextSemi];
}

/**
 * Toggles enharmonic spelling of a key label when applicable (F# <-> Gb, C# <-> Db, etc.).
 */
export function toggleEnharmonicKeyLabel(keyLabel: string): string {
  const norm = normalizeKeyLabel(keyLabel);
  const SWAP: Record<string, string> = {
    'C#': 'Db',
    Db: 'C#',
    'D#': 'Eb',
    Eb: 'D#',
    'F#': 'Gb',
    Gb: 'F#',
    'G#': 'Ab',
    Ab: 'G#',
    'A#': 'Bb',
    Bb: 'A#',
    'C#m': 'Dbm',
    Dbm: 'C#m',
    'D#m': 'Ebm',
    Ebm: 'D#m',
    'F#m': 'Gbm',
    Gbm: 'F#m',
    'G#m': 'Abm',
    Abm: 'G#m',
    'A#m': 'Bbm',
    Bbm: 'A#m',
  };
  return SWAP[norm] ?? norm;
}

/**
 * Returns contiguous measure index ranges [start, end] (inclusive) of measures having `ossia`.
 */
export function findContiguousOssiaGroups(measures: Measure[]): Array<[number, number]> {
  const groups: Array<[number, number]> = [];
  let start = -1;
  for (let i = 0; i < measures.length; i++) {
    if (measures[i]?.ossia) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      groups.push([start, i - 1]);
      start = -1;
    }
  }
  if (start !== -1) {
    groups.push([start, measures.length - 1]);
  }
  return groups;
}

function measureGroupOverflowScore(
  measures: Measure[],
  start: number,
  end: number,
  extraOctaveDelta: number,
): number {
  let overflow = 0;
  for (let i = start; i <= end; i++) {
    const ossia = measures[i]?.ossia;
    if (!ossia) continue;
    const shift = ossia.octaveShift ?? 0;
    for (const ev of ossia.events) {
      if (ev.isRest) continue;
      for (const p of ev.pitches) {
        const off = pitchToStaffOffset(
          { step: p.step, octave: p.octave + extraOctaveDelta },
          ossia.clef,
          shift,
        );
        if (off < STAFF_COMFORT_MIN_OFFSET) {
          overflow += STAFF_COMFORT_MIN_OFFSET - off;
        } else if (off > STAFF_COMFORT_MAX_OFFSET) {
          overflow += off - STAFF_COMFORT_MAX_OFFSET;
        }
      }
    }
  }
  return overflow;
}

/**
 * Transposes all `ossia` measures within [startIdx, endIdx] in place, updating `customKey`
 * and automatically folding any contiguous ossia passage by ±1 octave if transposition pushes
 * notes beyond the 2–3 ledger-line comfort zone.
 */
export function transposeOssiaMeasuresInPlace(
  measures: Measure[],
  startIdx: number,
  endIdx: number,
  semitones: number,
  preferFlat: boolean,
  targetSongKeyLabel?: string,
): void {
  if (semitones === 0) return;

  for (let i = startIdx; i <= endIdx; i++) {
    const ossia = measures[i]?.ossia;
    if (!ossia) continue;

    if (ossia.keySignatureMode === 'custom' && ossia.customKey) {
      ossia.customKey = transposeKeyLabel(ossia.customKey, semitones, preferFlat);
    }

    const effectiveKeySig =
      ossia.keySignatureMode === 'custom' && ossia.customKey
        ? getKeySignatureInfo(ossia.customKey)
        : ossia.keySignatureMode === 'auto' && targetSongKeyLabel
          ? getKeySignatureInfo(targetSongKeyLabel)
          : null;

    const pitchPreferFlat = effectiveKeySig ? effectiveKeySig.preferFlat : preferFlat;
    const alterMap = effectiveKeySig?.alterMap;

    ossia.events = ossia.events.map((ev) => {
      if (ev.isRest || ev.pitches.length === 0) return ev;
      return {
        ...ev,
        pitches: normalizeChordPitches(
          ev.pitches.map((p) => {
            const next = midiToPitch(pitchToMidi(p) + semitones, pitchPreferFlat, alterMap);
            return p.forceAccidental ? { ...next, forceAccidental: true } : next;
          }),
        ),
      };
    });
  }

  // Smart octave folding per contiguous ossia passage intersecting [startIdx, endIdx]
  const groups = findContiguousOssiaGroups(measures);
  for (const [gStart, gEnd] of groups) {
    if (gEnd < startIdx || gStart > endIdx) continue;
    // Only fold contiguous passages fully inside the transposed selection
    const fStart = Math.max(gStart, startIdx);
    const fEnd = Math.min(gEnd, endIdx);
    const currentOverflow = measureGroupOverflowScore(measures, fStart, fEnd, 0);
    if (currentOverflow === 0) continue;

    const downOverflow = measureGroupOverflowScore(measures, fStart, fEnd, -1);
    const upOverflow = measureGroupOverflowScore(measures, fStart, fEnd, 1);

    let bestDelta = 0;
    let bestScore = currentOverflow;
    if (downOverflow < bestScore) {
      bestScore = downOverflow;
      bestDelta = -1;
    }
    if (upOverflow < bestScore) {
      bestScore = upOverflow;
      bestDelta = 1;
    }

    if (bestDelta !== 0) {
      for (let i = fStart; i <= fEnd; i++) {
        const ossia = measures[i]?.ossia;
        if (!ossia) continue;
        ossia.events = ossia.events.map((ev) => ({
          ...ev,
          pitches: ev.pitches.map((p) => shiftPitchOctave(p, bestDelta)),
        }));
      }
    }
  }
}

/**
 * Toggles enharmonic spelling of all `ossia` measures within [startIdx, endIdx] in place.
 */
export function toggleEnharmonicOssiaMeasuresInPlace(
  measures: Measure[],
  startIdx: number,
  endIdx: number,
): void {
  for (let i = startIdx; i <= endIdx; i++) {
    const ossia = measures[i]?.ossia;
    if (!ossia) continue;

    if (ossia.keySignatureMode === 'custom' && ossia.customKey) {
      ossia.customKey = toggleEnharmonicKeyLabel(ossia.customKey);
    }

    ossia.events = ossia.events.map((ev) => {
      if (ev.isRest || ev.pitches.length === 0) return ev;
      return {
        ...ev,
        pitches: normalizeChordPitches(ev.pitches.map((p) => togglePitchEnharmonic(p))),
      };
    });
  }
}

/**
 * Formats a StaffPitch for compact UI labels (e.g. 'C#4', 'Bb3', 'E5').
 */
export function formatPitchLabel(p: StaffPitch): string {
  const acc = p.alter === 1 ? '♯' : p.alter === -1 ? '♭' : '';
  return `${p.step}${acc}${p.octave}`;
}
