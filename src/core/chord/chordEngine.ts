import type { ChordStyle, Measure, SongDocument } from '../model/types';
import {
  toggleEnharmonicOssiaMeasuresInPlace,
  transposeKeyLabel,
  transposeOssiaMeasuresInPlace,
} from '../staff/staffEngine';

export interface ParsedChord {
  isChord: boolean;
  isNoChord: boolean;
  isEmptyRoot: boolean;
  root?: string; // 'A'..'G'
  accidental?: '#' | 'b' | '';
  /** Full unsplit quality string (backward-compatible for transposition & MusicXML) */
  quality?: string;
  /** Core chord type / quality: e.g. 'sus7', '7sus4', 'maj7', 'm7', '-7', '7', 'ø', '°7' */
  chordType?: string;
  /** Upper extensions & alterations: e.g. '(#11)', '(b9/13)', '(9)', 'b9#11', '(add9)' */
  extensions?: string;
  bassRoot?: string;
  bassAccidental?: '#' | 'b' | '';
  raw: string;
}

export interface FormattedChordParts {
  kind: 'empty' | 'no-chord' | 'slash-only' | 'chord' | 'literal';
  root?: string;
  accidental?: '♯' | '♭' | '';
  /** Combined extension string (for compact horizontal rendering) */
  extension?: string;
  /** Core chord type separated for stacked engraving (e.g. 'sus7', 'Δ7', '-7', '7') */
  chordType?: string;
  /** Extensions/alterations separated for stacked engraving (e.g. '(♯11)', '(♭9/13)') */
  extensions?: string;
  bassRoot?: string;
  bassAccidental?: '♯' | '♭' | '';
  literalText?: string;
}

const NOTE_TO_SEMITONE: Record<string, number> = {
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
  'B#': 0,
};

const SHARP_NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NOTES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

const DIATONIC_LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
const DIATONIC_SEMITONES = [0, 2, 4, 5, 7, 9, 11] as const;
const AVOID_WHITE_ENHARMONICS = new Set(['E#', 'B#', 'Fb', 'Cb']);

const ENHARMONIC_SWAP: Record<string, string> = {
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
};

function normalizeAccidentalAscii(acc?: string): '#' | 'b' | '' {
  if (!acc) return '';
  if (acc === '#' || acc === '♯') return '#';
  if (acc === 'b' || acc === '♭') return 'b';
  return '';
}

function toDisplayAccidental(acc?: string): '♯' | '♭' | '' {
  if (!acc) return '';
  if (acc === '#' || acc === '♯') return '♯';
  if (acc === 'b' || acc === '♭') return '♭';
  return '';
}

const VALID_QUALITY_RE =
  /^(?:$|[-+°øØΔ^0-9(#♯♭]|maj|min|dim|aug|sus|add|alt|m(?![a-ln-z])|M(?![a-z])|o(?![a-z]))/;

/**
 * Separates a chord quality suffix into:
 * - chordType: core harmonic identity (maj7, 7M, sus7, 7sus4, -7, m7, ø, °7, 7, 6, 6/9, +, etc.)
 * - extensions: tensions & alterations ((#11), (b9/13), b9#11, add9, alt, etc.)
 */
export function splitChordTypeAndExtensions(quality: string): {
  chordType: string;
  extensions: string;
} {
  const q = quality.trim();
  if (!q) return { chordType: '', extensions: '' };

  // 1. If parentheses exist, everything before the first '(' is typically chordType
  //    (unless it's half-diminished m7(b5) in iReal, handled later by formatter!)
  const parenIdx = q.indexOf('(');
  if (parenIdx >= 0) {
    return {
      chordType: q.slice(0, parenIdx).trim(),
      extensions: q.slice(parenIdx).trim(),
    };
  }

  // 2. No parentheses: match leading core chord type, then remaining alterations/tensions
  //    Examples:
  //    "sus7#11" -> type "sus7", ext "#11"
  //    "7b9#11"  -> type "7", ext "b9#11"
  //    "m7b5"    -> type "m7b5", ext "" (half-dim)
  //    "7sus4b9" -> type "7sus4", ext "b9"
  //    "maj7#11" -> type "maj7", ext "#11"
  //    "7alt"    -> type "7", ext "alt"
  //    "m9"      -> type "m9", ext ""
  //    "6/9"     -> type "6/9", ext ""
  if (/^(?:m|min|-)?7[b♭]5$/i.test(q)) {
    return { chordType: q, extensions: '' };
  }

  const coreMatch = q.match(
    /^((?:(?:maj|min|dim|aug|m|M|-|\+|°|ø|Δ|\^|o)(?:(?:maj|Δ|\^)(?:13|11|9|7)|7M|6\/9|sus[24]?|7sus[24]?|13|11|9|7|6|5)?)|(?:7M|6\/9|7sus[24]?|sus7|sus[24]?|13|11|9|7|6|5))(.*)$/i,
  );
  if (coreMatch) {
    const type = coreMatch[1] ?? '';
    const rest = (coreMatch[2] ?? '').trim();
    // Keep tight compound suffixes like "7sus" or "7sus4" together in chordType!
    if (/^sus[24]?$/i.test(rest) && /^(?:7|9|13)$/.test(type)) {
      return { chordType: type + rest, extensions: '' };
    }
    return { chordType: type, extensions: rest };
  }

  return { chordType: q, extensions: '' };
}

/**
 * Passively parses a chord string into 4 components (root, chordType, extensions, bass).
 * Never throws or rejects arbitrary text.
 */
export function parseChord(rawInput: string): ParsedChord {
  const raw = rawInput.trim();
  if (!raw) {
    return { isChord: false, isNoChord: false, isEmptyRoot: false, raw };
  }

  // N.C. / NC
  if (/^n\.?c\.?$/i.test(raw)) {
    return { isChord: false, isNoChord: true, isEmptyRoot: false, raw: 'N.C.' };
  }

  // Empty/invisible chord ('w') or slash-bass only ('w/G', 'w/Bb', '/G')
  const emptySlashMatch = raw.match(/^(?:w|W)?\/([A-Ga-g])([#b♯♭]?)$/);
  if (emptySlashMatch) {
    return {
      isChord: true,
      isNoChord: false,
      isEmptyRoot: true,
      bassRoot: emptySlashMatch[1].toUpperCase(),
      bassAccidental: normalizeAccidentalAscii(emptySlashMatch[2]),
      raw,
    };
  }
  if (/^w$/i.test(raw)) {
    return {
      isChord: true,
      isNoChord: false,
      isEmptyRoot: true,
      raw,
    };
  }

  // Split optional slash bass (only if after last '/' is a valid note name)
  let mainPart = raw;
  let bassRoot: string | undefined;
  let bassAccidental: '#' | 'b' | '' | undefined;

  const slashMatch = raw.match(/^(.+?)\/([A-Ga-g])([#b♯♭]?)$/);
  if (slashMatch) {
    mainPart = slashMatch[1];
    bassRoot = slashMatch[2].toUpperCase();
    bassAccidental = normalizeAccidentalAscii(slashMatch[3]);
  }

  const rootMatch = mainPart.match(/^([A-Ga-g])([#b♯♭]?)(.*)$/);
  if (!rootMatch) {
    return { isChord: false, isNoChord: false, isEmptyRoot: false, raw };
  }

  const root = rootMatch[1].toUpperCase();
  const accidental = normalizeAccidentalAscii(rootMatch[2]);
  const quality = (rootMatch[3] ?? '').replace(/Ø/g, 'ø');

  // Reject normal prose words like "breque", "fim", "volta", "coda", "acorde"
  if (!VALID_QUALITY_RE.test(quality)) {
    return { isChord: false, isNoChord: false, isEmptyRoot: false, raw };
  }

  const { chordType, extensions } = splitChordTypeAndExtensions(quality);

  return {
    isChord: true,
    isNoChord: false,
    isEmptyRoot: false,
    root,
    accidental,
    quality,
    chordType,
    extensions,
    bassRoot,
    bassAccidental,
    raw,
  };
}

/**
 * Auto-capitalizes chord root and slash bass while leaving arbitrary prose words intact.
 */
export function autoCapitalizeChordInput(rawInput: string): string {
  if (!rawInput) return rawInput;
  const trimmed = rawInput.trim();
  if (!trimmed) return rawInput;

  // Preserve w/Baixo (capitalize bass note, keep 'w' lowercase)
  const wSlash = trimmed.match(/^([wW])\/([a-gA-G])([#b♯♭]?)$/);
  if (wSlash) {
    return `w/${wSlash[2].toUpperCase()}${wSlash[3] ?? ''}`;
  }

  // Never auto-capitalize single-letter iReal shorthands w, x, n
  if (/^[wxn]$/.test(trimmed)) {
    return trimmed;
  }

  const parsed = parseChord(trimmed);
  if (!parsed.isChord || parsed.isEmptyRoot || !parsed.root) {
    return rawInput;
  }

  let out = `${parsed.root}${parsed.accidental ?? ''}${parsed.quality ?? ''}`;
  if (parsed.bassRoot) {
    out += `/${parsed.bassRoot}${parsed.bassAccidental ?? ''}`;
  }
  return out;
}

function prettifyAccidentalsInExt(str: string): string {
  return str.replace(/b(\d)/g, '♭$1').replace(/#(\d)/g, '♯$1');
}

function formatPartForIReal(chordType: string, extensions: string): {
  chordType: string;
  extensions: string;
} {
  const full = `${chordType}${extensions}`;

  // Half-diminished shortcuts -> ø
  if (
    /^(?:m|min|-)?7\(?[b♭]5\)?$/i.test(full) ||
    /^(?:m|min|-)?7\(5[-b♭]\)$/i.test(full) ||
    /^h7?$/i.test(full) ||
    /^ø7?$/.test(full)
  ) {
    return { chordType: 'ø', extensions: '' };
  }

  let t = chordType;
  let ext = extensions;

  // Handle m7b5 with further tensions like m7b5(11) or direct ø / ø7 input
  if (/^(?:m|min|-)?7[b♭]5$/i.test(t) || /^[øØ]7?$/.test(t)) {
    t = 'ø';
  } else {
    t = t.replace(/^dim/i, '°').replace(/^o(?=\d|$)/, '°').replace(/^ø7?(?=\(|$)/i, 'ø');
    t = t.replace(/^min/i, '-');
    t = t.replace(/^m(?=$|\d|\(|[b#♯♭+Δ^]|maj)/, '-');
    t = t.replace(/7M\b/, 'Δ7');
    t = t.replace(/maj(\d*)/i, (_, digits) => `Δ${digits}`);
    t = t.replace(/\^(\d*)/, (_, digits) => `Δ${digits}`);
    t = t.replace(/^M7\b/, 'Δ7');
    t = prettifyAccidentalsInExt(t);
  }

  ext = prettifyAccidentalsInExt(ext);
  return { chordType: t, extensions: ext };
}

function formatPartForMPB(chordType: string, extensions: string): {
  chordType: string;
  extensions: string;
} {
  const full = `${chordType}${extensions}`;
  if (/^ø7?$/.test(full) || /^h7?$/i.test(full) || /^-7\(?[b♭]5\)?$/.test(full)) {
    return { chordType: 'm7', extensions: '(b5)' };
  }

  let t = chordType;
  t = t.replace(/^dim/i, '°').replace(/^o(?=\d|$)/, '°');
  t = t.replace(/^-/, 'm');
  t = t.replace(/^min/i, 'm');
  t = t.replace(/[Δ^]7/, '7M');
  t = t.replace(/maj7/i, '7M');
  t = t.replace(/maj9/i, '7M(9)');
  t = t.replace(/[Δ^]9/, '7M(9)');
  t = t.replace(/[Δ^]$/, '7M');

  // If MPB produced "7M(9)" inside chordType, split cleanly for stacking
  if (t.includes('(')) {
    const split = splitChordTypeAndExtensions(t);
    return { chordType: split.chordType, extensions: `${split.extensions}${extensions}` };
  }

  return { chordType: t, extensions };
}

/**
 * Formats a BeatSlot's rawText into structured 4-part visual tokens
 * (root/accidental, chordType, extensions, bassRoot/bassAccidental)
 * for both horizontal and smart stacked engraving!
 */
export function formatChordForRender(rawInput: string, style: ChordStyle): FormattedChordParts {
  const raw = rawInput.trim();
  if (!raw) {
    return { kind: 'empty' };
  }

  const parsed = parseChord(raw);

  if (parsed.isNoChord) {
    return { kind: 'no-chord', literalText: 'N.C.' };
  }

  if (parsed.isEmptyRoot) {
    if (parsed.bassRoot) {
      return {
        kind: 'slash-only',
        bassRoot: parsed.bassRoot,
        bassAccidental: toDisplayAccidental(parsed.bassAccidental),
      };
    }
    return { kind: 'empty' };
  }

  if (!parsed.isChord || !parsed.root) {
    return { kind: 'literal', literalText: raw };
  }

  const rawType = parsed.chordType ?? '';
  const rawExt = parsed.extensions ?? '';

  if (style === 'literal') {
    return {
      kind: 'chord',
      root: parsed.root,
      accidental: toDisplayAccidental(parsed.accidental),
      chordType: rawType,
      extensions: rawExt,
      extension: `${rawType}${rawExt}`,
      bassRoot: parsed.bassRoot,
      bassAccidental: toDisplayAccidental(parsed.bassAccidental),
    };
  }

  const formatted =
    style === 'ireal'
      ? formatPartForIReal(rawType, rawExt)
      : formatPartForMPB(rawType, rawExt);

  return {
    kind: 'chord',
    root: parsed.root,
    accidental: toDisplayAccidental(parsed.accidental),
    chordType: formatted.chordType,
    extensions: formatted.extensions,
    extension: `${formatted.chordType}${formatted.extensions}`,
    bassRoot: parsed.bassRoot,
    bassAccidental: toDisplayAccidental(parsed.bassAccidental),
  };
}

function transposeNoteName(
  root: string,
  acc: '#' | 'b' | '',
  semitones: number,
  preferFlat: boolean,
): string {
  const key = `${root}${acc}`;
  const current = NOTE_TO_SEMITONE[key];
  if (current === undefined) return key;
  const target = (((current + semitones) % 12) + 12) % 12;
  return preferFlat ? FLAT_NOTES[target] : SHARP_NOTES[target];
}

function spellDiatonicInterval(
  rootLetter: string,
  targetSemitone: number,
  degreeOffset: number,
): string | null {
  const rootIdx = DIATONIC_LETTERS.indexOf(rootLetter as (typeof DIATONIC_LETTERS)[number]);
  if (rootIdx < 0) return null;
  const targetIdx = (rootIdx + degreeOffset) % 7;
  const targetLetter = DIATONIC_LETTERS[targetIdx];
  const naturalSemi = DIATONIC_SEMITONES[targetIdx];
  const diff = (targetSemitone - naturalSemi + 12) % 12;

  let spelled: string | null = null;
  if (diff === 0) spelled = targetLetter;
  else if (diff === 1) spelled = `${targetLetter}#`;
  else if (diff === 11) spelled = `${targetLetter}b`;
  else return null; // Reject double-accidentals (## / bb)

  // Avoid impractical white-key enharmonics (E#, B#, Fb, Cb) on lead sheets
  if (AVOID_WHITE_ENHARMONICS.has(spelled)) return null;
  return spelled;
}

/**
 * Spells a transposed slash-bass note harmonically relative to the transposed chord root
 * whenever the bass is a 3rd, 5th, or 7th of the chord (e.g. B/D# instead of B/Eb,
 * A/C# instead of A/Db, Cm/Eb instead of Cm/D#, C/Bb instead of C/A#, B/F# instead of B/Gb).
 * Non-chord-tone basses (2nd, 4th, 6th, etc.) fall back to the target key's `preferFlat`.
 */
function spellBassRelativeToChord(
  newRoot: string,
  quality: string,
  bassSemitone: number,
  preferFlat: boolean,
): string {
  const rootSemi = NOTE_TO_SEMITONE[newRoot];
  const rootLetter = newRoot[0];
  if (rootSemi === undefined || !rootLetter) {
    return preferFlat ? FLAT_NOTES[bassSemitone] : SHARP_NOTES[bassSemitone];
  }

  const interval = (bassSemitone - rootSemi + 12) % 12;
  const q = quality.trim();
  const hq = classifyChordQuality(q);
  const hasFlat5 = hq === 'half-dim' || hq === 'dim' || /(?:[b♭-]5|5[b♭-])/.test(q);
  const hasSharp5 = /^(?:\+|aug)/i.test(q) || /[#♯+]5|5[#♯+]/.test(q);
  const isSus = /sus/i.test(q);

  let degreeOffset: number | null = null;

  // 3rd of the chord (major 3rd on major/dominant; minor 3rd on minor/half-dim/dim)
  if (interval === 4 && (hq === 'major' || hq === 'dominant') && !isSus) {
    degreeOffset = 2;
  } else if (interval === 3 && (hq === 'minor' || hq === 'half-dim' || hq === 'dim')) {
    degreeOffset = 2;
  }
  // 5th of the chord (perfect 5th, diminished 5th on b5/ø/°, augmented 5th on +/#5)
  else if (interval === 7 && !hasFlat5 && !hasSharp5) {
    degreeOffset = 4;
  } else if (interval === 6 && hasFlat5) {
    degreeOffset = 4;
  } else if (interval === 8 && hasSharp5) {
    degreeOffset = 4;
  }
  // 7th of the chord (minor 7th or major 7th)
  else if (interval === 10 || interval === 11) {
    degreeOffset = 6;
  }

  if (degreeOffset !== null) {
    const diatonic = spellDiatonicInterval(rootLetter, bassSemitone, degreeOffset);
    if (diatonic) return diatonic;
  }

  return preferFlat ? FLAT_NOTES[bassSemitone] : SHARP_NOTES[bassSemitone];
}

export interface ChordContext {
  root: string;
  quality: string;
}

export function transposeChord(
  rawInput: string,
  semitones: number,
  preferFlat = false,
  contextChord?: ChordContext,
): string {
  if (semitones === 0 || !rawInput.trim()) return rawInput;
  const parsed = parseChord(rawInput);
  if (!parsed.isChord) return rawInput;

  if (parsed.isEmptyRoot) {
    if (!parsed.bassRoot) return rawInput;
    const bassKey = `${parsed.bassRoot}${parsed.bassAccidental ?? ''}`;
    const origBassSemi = NOTE_TO_SEMITONE[bassKey];
    const newBass =
      contextChord && origBassSemi !== undefined
        ? spellBassRelativeToChord(
            contextChord.root,
            contextChord.quality,
            (((origBassSemi + semitones) % 12) + 12) % 12,
            preferFlat,
          )
        : transposeNoteName(
            parsed.bassRoot,
            parsed.bassAccidental ?? '',
            semitones,
            preferFlat,
          );
    return `w/${newBass}`;
  }

  if (!parsed.root) return rawInput;
  const newRoot = transposeNoteName(parsed.root, parsed.accidental ?? '', semitones, preferFlat);
  let result = `${newRoot}${parsed.quality ?? ''}`;
  if (parsed.bassRoot) {
    const bassKey = `${parsed.bassRoot}${parsed.bassAccidental ?? ''}`;
    const origBassSemi = NOTE_TO_SEMITONE[bassKey];
    const newBass =
      origBassSemi !== undefined
        ? spellBassRelativeToChord(
            newRoot,
            parsed.quality ?? '',
            (((origBassSemi + semitones) % 12) + 12) % 12,
            preferFlat,
          )
        : transposeNoteName(
            parsed.bassRoot,
            parsed.bassAccidental ?? '',
            semitones,
            preferFlat,
          );
    result += `/${newBass}`;
  }
  return result;
}

export function toggleEnharmonicChord(rawInput: string, contextChord?: ChordContext): string {
  const parsed = parseChord(rawInput);
  if (!parsed.isChord) return rawInput;

  const swap = (root: string, acc: '#' | 'b' | '') => {
    const note = `${root}${acc}`;
    return ENHARMONIC_SWAP[note] ?? note;
  };

  if (parsed.isEmptyRoot) {
    if (!parsed.bassRoot) return rawInput;
    const bassKey = `${parsed.bassRoot}${parsed.bassAccidental ?? ''}`;
    const bassSemi = NOTE_TO_SEMITONE[bassKey];
    if (contextChord && bassSemi !== undefined) {
      const swappedBass = swap(parsed.bassRoot, parsed.bassAccidental ?? '');
      const preferSwappedFlat = swappedBass.endsWith('b');
      return `w/${spellBassRelativeToChord(
        contextChord.root,
        contextChord.quality,
        bassSemi,
        preferSwappedFlat,
      )}`;
    }
    return `w/${swap(parsed.bassRoot, parsed.bassAccidental ?? '')}`;
  }

  if (!parsed.root) return rawInput;
  const newRoot = swap(parsed.root, parsed.accidental ?? '');
  let result = `${newRoot}${parsed.quality ?? ''}`;
  if (parsed.bassRoot) {
    const bassKey = `${parsed.bassRoot}${parsed.bassAccidental ?? ''}`;
    const bassSemi = NOTE_TO_SEMITONE[bassKey];
    if (bassSemi !== undefined) {
      const swappedBass = swap(parsed.bassRoot, parsed.bassAccidental ?? '');
      const preferSwappedFlat = swappedBass.endsWith('b');
      const newBass = spellBassRelativeToChord(
        newRoot,
        parsed.quality ?? '',
        bassSemi,
        preferSwappedFlat,
      );
      result += `/${newBass}`;
    } else {
      result += `/${swap(parsed.bassRoot, parsed.bassAccidental ?? '')}`;
    }
  }
  return result;
}

function extractChordContext(rawInput: string): ChordContext | undefined {
  const parsed = parseChord(rawInput);
  if (parsed.isNoChord) return undefined;
  if (parsed.isChord && !parsed.isEmptyRoot && parsed.root) {
    return {
      root: `${parsed.root}${parsed.accidental ?? ''}`,
      quality: parsed.quality ?? '',
    };
  }
  return undefined;
}

/**
 * Transposes a contiguous measure range in-place while tracking the sounding chord context
 * so slash-only bass slots (e.g. `C   w/E` -> `B   w/D#`) also spell harmonically!
 */
export function transposeMeasuresInPlace(
  measures: Measure[],
  startMeasure: number,
  endMeasure: number,
  semitones: number,
  preferFlat = false,
  targetSongKeyLabel?: string,
): void {
  if (semitones === 0) return;
  let activeContext: ChordContext | undefined;

  for (let i = startMeasure; i <= endMeasure; i++) {
    const m = measures[i];
    if (!m) continue;
    for (const s of m.slots) {
      if (s.rawText.trim()) {
        const nextRaw = transposeChord(s.rawText, semitones, preferFlat, activeContext);
        s.rawText = nextRaw;
        const parsedNext = parseChord(nextRaw);
        if (parsedNext.isNoChord) {
          activeContext = undefined;
        } else if (parsedNext.isChord && !parsedNext.isEmptyRoot && parsedNext.root) {
          activeContext = extractChordContext(nextRaw);
        }
      }
      if (s.secondaryChord?.trim()) {
        s.secondaryChord = transposeChord(s.secondaryChord, semitones, preferFlat, activeContext);
      }
    }
  }

  transposeOssiaMeasuresInPlace(
    measures,
    startMeasure,
    endMeasure,
    semitones,
    preferFlat,
    targetSongKeyLabel,
  );
}

/**
 * Toggles enharmonic spelling (# <-> b) across a contiguous measure range in-place while
 * keeping chord-tone slash basses (3rd, 5th, 7th) harmonically consistent (e.g. B/D#, A/C#).
 */
export function toggleEnharmonicMeasuresInPlace(
  measures: Measure[],
  startMeasure: number,
  endMeasure: number,
): void {
  let activeContext: ChordContext | undefined;

  // Seed context from preceding chord before startMeasure so toggling enharmonic
  // on a selected measure starting with a slash-only bass (e.g. `w/Eb`) respects the sounding chord
  for (let i = startMeasure - 1; i >= 0 && !activeContext; i--) {
    const prevM = measures[i];
    if (!prevM) continue;
    for (let sIdx = prevM.slots.length - 1; sIdx >= 0; sIdx--) {
      const txt = prevM.slots[sIdx].rawText.trim();
      if (!txt) continue;
      const p = parseChord(txt);
      if (p.isNoChord) {
        i = -1;
        break;
      }
      if (p.isChord && !p.isEmptyRoot && p.root) {
        activeContext = extractChordContext(txt);
        break;
      }
    }
  }

  for (let i = startMeasure; i <= endMeasure; i++) {
    const m = measures[i];
    if (!m) continue;
    for (const s of m.slots) {
      if (s.rawText.trim()) {
        const nextRaw = toggleEnharmonicChord(s.rawText, activeContext);
        s.rawText = nextRaw;
        const parsedNext = parseChord(nextRaw);
        if (parsedNext.isNoChord) {
          activeContext = undefined;
        } else if (parsedNext.isChord && !parsedNext.isEmptyRoot && parsedNext.root) {
          activeContext = extractChordContext(nextRaw);
        }
      }
      if (s.secondaryChord?.trim()) {
        s.secondaryChord = toggleEnharmonicChord(s.secondaryChord, activeContext);
      }
    }
  }

  toggleEnharmonicOssiaMeasuresInPlace(measures, startMeasure, endMeasure);
}

export function chordFingerprint(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  const parsed = parseChord(trimmed);
  if (parsed.isNoChord) return 'N.C.';
  if (parsed.isEmptyRoot) {
    return parsed.bassRoot ? `w/${parsed.bassRoot}${parsed.bassAccidental ?? ''}` : 'w';
  }
  if (!parsed.isChord || !parsed.root) return trimmed;
  const formatted = formatPartForIReal(parsed.chordType ?? '', parsed.extensions ?? '');
  const bass = parsed.bassRoot ? `/${parsed.bassRoot}${parsed.bassAccidental ?? ''}` : '';
  return `${parsed.root}${parsed.accidental ?? ''}${formatted.chordType}${formatted.extensions}${bass}`;
}

export interface KeyOption {
  semitone: number;
  label: string;
  preferFlat: boolean;
}

export const KEY_OPTIONS: KeyOption[] = [
  { semitone: 0, label: 'C', preferFlat: false },
  { semitone: 1, label: 'Db', preferFlat: true },
  { semitone: 2, label: 'D', preferFlat: false },
  { semitone: 3, label: 'Eb', preferFlat: true },
  { semitone: 4, label: 'E', preferFlat: false },
  { semitone: 5, label: 'F', preferFlat: true },
  { semitone: 6, label: 'F#', preferFlat: false },
  { semitone: 7, label: 'G', preferFlat: false },
  { semitone: 8, label: 'Ab', preferFlat: true },
  { semitone: 9, label: 'A', preferFlat: false },
  { semitone: 10, label: 'Bb', preferFlat: true },
  { semitone: 11, label: 'B', preferFlat: false },
];

export const MINOR_KEY_OPTIONS: KeyOption[] = [
  { semitone: 0, label: 'Cm', preferFlat: true },
  { semitone: 1, label: 'C#m', preferFlat: false },
  { semitone: 2, label: 'Dm', preferFlat: true },
  { semitone: 3, label: 'Ebm', preferFlat: true },
  { semitone: 4, label: 'Em', preferFlat: false },
  { semitone: 5, label: 'Fm', preferFlat: true },
  { semitone: 6, label: 'F#m', preferFlat: false },
  { semitone: 7, label: 'Gm', preferFlat: true },
  { semitone: 8, label: 'G#m', preferFlat: false },
  { semitone: 9, label: 'Am', preferFlat: false },
  { semitone: 10, label: 'Bbm', preferFlat: true },
  { semitone: 11, label: 'Bm', preferFlat: false },
];

export interface ParsedKeyInfo {
  semitone: number;
  label: string;
  isMinor: boolean;
  preferFlat: boolean;
}

export function parseKeyLabel(rawKey: string): ParsedKeyInfo {
  const cleaned = rawKey.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  const m = cleaned.match(/^([A-Ga-g])([#b]?)(m|-|min)?$/i);
  if (!m) {
    return { semitone: 0, label: 'C', isMinor: false, preferFlat: false };
  }
  const noteKey = `${m[1].toUpperCase()}${m[2] ?? ''}`;
  const semitone = NOTE_TO_SEMITONE[noteKey] ?? 0;
  const isMinor = Boolean(m[3]);
  const table = isMinor ? MINOR_KEY_OPTIONS : KEY_OPTIONS;
  const opt = table[semitone] ?? table[0];
  return {
    semitone,
    label: opt.label,
    isMinor,
    preferFlat: opt.preferFlat,
  };
}

type HarmonicQuality = 'major' | 'minor' | 'dominant' | 'half-dim' | 'dim';

interface ExtractedChord {
  semitone: number;
  quality: HarmonicQuality;
}

function classifyChordQuality(rawQuality: string): HarmonicQuality {
  const q = rawQuality.trim();
  if (!q) return 'major';
  if (/^[øØ]/.test(q) || /^(?:m|min|-)7?\(?[b♭]5\)?/i.test(q)) {
    return 'half-dim';
  }
  if (/^(?:°|dim|o(?=\d|\(|$))/i.test(q)) {
    return 'dim';
  }
  if (/^(?:-|min|MIN|m(?!aj))/.test(q)) {
    return 'minor';
  }
  if (/^(?:maj|MAJ|7M|M7|M9|M13|Δ|\^)/.test(q)) {
    return 'major';
  }
  if (/^(?:7|9|11|13|alt|sus\d*7|7sus|(?:\+|aug)(?:7|9|11|13))/i.test(q)) {
    return 'dominant';
  }
  return 'major';
}

function extractChordsFromMeasures(measures: Measure[]): ExtractedChord[] {
  const perMeasure: ExtractedChord[][] = [];

  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    if (m.repeatSymbol === 'one-bar' && i >= 1) {
      perMeasure.push(perMeasure[i - 1] ?? []);
      continue;
    }
    if (m.repeatSymbol === 'two-bar' && i >= 2) {
      perMeasure.push(perMeasure[i - 2] ?? []);
      continue;
    }

    const barChords: ExtractedChord[] = [];
    for (const s of m.slots) {
      const parsed = parseChord(s.rawText);
      if (parsed.isChord && !parsed.isEmptyRoot && parsed.root) {
        const noteKey = `${parsed.root}${normalizeAccidentalAscii(parsed.accidental)}`;
        const semitone = NOTE_TO_SEMITONE[noteKey];
        if (semitone !== undefined) {
          barChords.push({
            semitone,
            quality: classifyChordQuality(parsed.quality ?? parsed.chordType ?? ''),
          });
        }
      }
    }
    perMeasure.push(barChords);
  }

  return perMeasure.flat();
}

function scoreChordInMajorField(chord: ExtractedChord, fieldRoot: number): number {
  const interval = (chord.semitone - fieldRoot + 12) % 12;
  switch (chord.quality) {
    case 'major':
      if (interval === 0) return 3.0; // I
      if (interval === 5) return 2.5; // IV
      if (interval === 7) return 2.0; // V (triad)
      return -1.5;
    case 'dominant':
      if (interval === 7) return 3.0; // V7 (dominant of relative major)
      if (interval === 4) return 3.0; // V7/vi (harmonic minor dominant of relative minor)
      if (interval === 9) return 1.5; // V7/ii
      if (interval === 2) return 1.5; // V7/V
      if (interval === 0) return 1.0; // V7/IV
      return -1.5;
    case 'minor':
      if (interval === 9) return 3.0; // vi (relative minor tonic)
      if (interval === 2) return 2.5; // ii
      if (interval === 4) return 2.0; // iii
      if (interval === 5) return 1.0; // iv (borrowed minor subdominant)
      return -1.5;
    case 'half-dim':
      if (interval === 11) return 2.5; // viiø / iiø of relative minor
      if (interval === 2) return 1.0; // iiø (borrowed)
      return -1.5;
    case 'dim':
      if (interval === 11) return 2.5; // vii°
      if (interval === 8) return 2.0; // vii°/vi (e.g. G#° in C/Am)
      if (interval === 1) return 1.2; // #I° (e.g. C#° in C/Am)
      if (interval === 3) return 1.0; // #II° (e.g. D#° in C/Am)
      if (interval === 6) return 1.0; // #IV° (e.g. F#° in C/Am)
      return -1.5;
  }
}

/**
 * Infers the song's key by analyzing its harmonic field across all measures (including % / // repeats).
 * Once the harmonic field (Major / relative minor pair) is identified, decides between relative major
 * and relative minor using two equal-weight criteria (50% / 50%):
 *  1. Dominant count: V7 of major (e.g. G7) vs V7/vi of relative minor (e.g. E7)
 *  2. Tonic count: Major tonic (e.g. C) vs relative minor tonic (e.g. Am)
 * Defaults to C major ('C') for empty charts.
 */
const detectSongKeyCache = new WeakMap<Measure[], ParsedKeyInfo>();

export function detectSongKey(measures: Measure[]): ParsedKeyInfo {
  const cached = detectSongKeyCache.get(measures);
  if (cached) return cached;
  const computed = detectSongKeyUncached(measures);
  detectSongKeyCache.set(measures, computed);
  return computed;
}

function detectSongKeyUncached(measures: Measure[]): ParsedKeyInfo {
  const chords = extractChordsFromMeasures(measures);
  if (chords.length === 0) {
    return { semitone: 0, label: 'C', isMinor: false, preferFlat: false };
  }

  const firstChord = chords[0];
  const lastChord = chords[chords.length - 1];

  // 1. Identify the best-fitting harmonic field (0..11 = major root, relative minor = (k + 9) % 12)
  let bestField = 0;
  let bestFieldScore = -Infinity;

  for (let k = 0; k < 12; k++) {
    let score = 0;
    for (const chord of chords) {
      score += scoreChordInMajorField(chord, k);
    }

    const relMinor = (k + 9) % 12;
    const matchesFirstTonic =
      (firstChord.semitone === k && firstChord.quality === 'major') ||
      (firstChord.semitone === relMinor && firstChord.quality === 'minor');
    const matchesLastTonic =
      (lastChord.semitone === k && lastChord.quality === 'major') ||
      (lastChord.semitone === relMinor && lastChord.quality === 'minor');

    // Tiny deterministic tiebreak (does not override any real harmonic field difference)
    const tiebreak = (matchesFirstTonic ? 0.02 : 0) + (matchesLastTonic ? 0.01 : 0);
    const total = score + tiebreak;

    if (total > bestFieldScore) {
      bestFieldScore = total;
      bestField = k;
    }
  }

  // 2. Decide between Relative Major (bestField) and Relative Minor ((bestField + 9) % 12)
  //    using two equal-weight criteria: dominants (50%) and tonics (50%)
  const majorRoot = bestField;
  const minorRoot = (bestField + 9) % 12;
  const majorDomRoot = (bestField + 7) % 12; // V7 of major (e.g. G7 for C)
  const minorDomRoot = (bestField + 4) % 12; // V7/vi of relative minor (e.g. E7 for Am)

  let domMajorCount = 0;
  let domMinorCount = 0;
  let tonicMajorCount = 0;
  let tonicMinorCount = 0;

  for (const chord of chords) {
    if (chord.quality === 'dominant') {
      if (chord.semitone === majorDomRoot) domMajorCount++;
      else if (chord.semitone === minorDomRoot) domMinorCount++;
    } else if (chord.quality === 'major' && chord.semitone === majorRoot) {
      tonicMajorCount++;
    } else if (chord.quality === 'minor' && chord.semitone === minorRoot) {
      tonicMinorCount++;
    }
  }

  let majorScore = 0;
  let minorScore = 0;

  // Criterion 1: Dominants (weight 1.0)
  const totalDom = domMajorCount + domMinorCount;
  if (totalDom > 0) {
    majorScore += domMajorCount / totalDom;
    minorScore += domMinorCount / totalDom;
  }

  // Criterion 2: Tonics (weight 1.0)
  const totalTonic = tonicMajorCount + tonicMinorCount;
  if (totalTonic > 0) {
    majorScore += tonicMajorCount / totalTonic;
    minorScore += tonicMinorCount / totalTonic;
  }

  let isMinor: boolean;
  if (Math.abs(majorScore - minorScore) > 1e-6) {
    isMinor = minorScore > majorScore;
  } else {
    // Exact tie: prefer whichever tonic appears first or last in the song
    const firstIsMinor = firstChord.semitone === minorRoot && firstChord.quality === 'minor';
    const firstIsMajor = firstChord.semitone === majorRoot && firstChord.quality === 'major';
    const lastIsMinor = lastChord.semitone === minorRoot && lastChord.quality === 'minor';
    const lastIsMajor = lastChord.semitone === majorRoot && lastChord.quality === 'major';

    if (firstIsMinor !== firstIsMajor) {
      isMinor = firstIsMinor;
    } else if (lastIsMinor !== lastIsMajor) {
      isMinor = lastIsMinor;
    } else {
      isMinor = false;
    }
  }

  const finalRoot = isMinor ? minorRoot : majorRoot;
  const table = isMinor ? MINOR_KEY_OPTIONS : KEY_OPTIONS;
  const opt = table[finalRoot] ?? table[0];
  return {
    semitone: finalRoot,
    label: opt.label,
    isMinor,
    preferFlat: opt.preferFlat,
  };
}

const writtenKeyCache = new WeakMap<
  Pick<SongDocument, 'meta' | 'measures'>,
  {
    rawKey: string | undefined;
    measures: Measure[];
    result: ParsedKeyInfo & { isAuto: boolean };
  }
>();

/**
 * Resolves the written key of a song: manual `meta.key` if set, otherwise auto-detected (or 'C' if empty).
 * Memoized per immutable SongDocument reference (validated against `meta.key` and `measures` ref).
 */
export function getSongWrittenKey(
  song: Pick<SongDocument, 'meta' | 'measures'>,
): ParsedKeyInfo & { isAuto: boolean } {
  const rawKey = song.meta.key;
  const cached = writtenKeyCache.get(song);
  if (cached && cached.rawKey === rawKey && cached.measures === song.measures) {
    return cached.result;
  }
  const result: ParsedKeyInfo & { isAuto: boolean } =
    rawKey && rawKey.trim()
      ? { ...parseKeyLabel(rawKey), isAuto: false }
      : { ...detectSongKey(song.measures), isAuto: true };
  writtenKeyCache.set(song, { rawKey, measures: song.measures, result });
  return result;
}

/**
 * Computes shortest signed semitone delta and accidental preference between two key labels.
 */
export function computeKeyTransposition(
  fromKey: string,
  toKey: string,
): { semitones: number; preferFlat: boolean } {
  const from = parseKeyLabel(fromKey);
  const to = parseKeyLabel(toKey);
  const diff = (((to.semitone - from.semitone) % 12) + 12) % 12;
  const semitones = diff > 6 ? diff - 12 : diff;
  return { semitones, preferFlat: to.preferFlat };
}

/**
 * Returns a non-destructive transposed copy of a SongDocument for live Stage / Reader viewing.
 */
export function transposeSongForView(
  song: SongDocument,
  semitones: number,
  preferFlat = false,
): SongDocument {
  if (semitones === 0) return song;
  let activeContext: ChordContext | undefined;

  const baseKey = getSongWrittenKey(song).label;
  const targetKeyLabel = transposeKeyLabel(baseKey, semitones, preferFlat);

  const nextMeasures: Measure[] = song.measures.map((m) => ({
    ...m,
    ossia: m.ossia
      ? {
          ...m.ossia,
          events: m.ossia.events.map((ev) => ({
            ...ev,
            pitches: ev.pitches.map((p) => ({ ...p })),
            articulations: ev.articulations ? [...ev.articulations] : undefined,
          })),
        }
      : undefined,
    slots: m.slots.map((s) => {
      const hasMain = s.rawText.trim().length > 0;
      const hasSec = Boolean(s.secondaryChord?.trim());
      if (!hasMain && !hasSec) return s;

      const nextRaw = hasMain
        ? transposeChord(s.rawText, semitones, preferFlat, activeContext)
        : s.rawText;
      if (hasMain) {
        const parsedNext = parseChord(nextRaw);
        if (parsedNext.isNoChord) {
          activeContext = undefined;
        } else if (parsedNext.isChord && !parsedNext.isEmptyRoot && parsedNext.root) {
          activeContext = extractChordContext(nextRaw);
        }
      }
      const nextSec = hasSec
        ? transposeChord(s.secondaryChord!, semitones, preferFlat, activeContext)
        : s.secondaryChord;

      return {
        ...s,
        rawText: nextRaw,
        secondaryChord: nextSec,
      };
    }),
  }));

  transposeOssiaMeasuresInPlace(
    nextMeasures,
    0,
    nextMeasures.length - 1,
    semitones,
    preferFlat,
    targetKeyLabel,
  );

  return {
    ...song,
    meta: song.meta.key
      ? { ...song.meta, key: targetKeyLabel }
      : song.meta,
    measures: nextMeasures,
  };
}
