import { describe, expect, it } from 'vitest';
import {
  autoCapitalizeChordInput,
  computeKeyTransposition,
  detectSongKey,
  formatChordForRender,
  getSongWrittenKey,
  parseChord,
  toggleEnharmonicChord,
  toggleEnharmonicMeasuresInPlace,
  transposeChord,
  transposeMeasuresInPlace,
} from '../src/core/chord/chordEngine';
import { createEmptyMeasure, createNewSong, makeMeasure } from '../src/core/model/defaults';

describe('chordEngine', () => {
  it('auto-capitalizes valid chord roots and slash basses while protecting prose words', () => {
    expect(autoCapitalizeChordInput('d')).toBe('D');
    expect(autoCapitalizeChordInput('e-7')).toBe('E-7');
    expect(autoCapitalizeChordInput('f#m7/b')).toBe('F#m7/B');
    expect(autoCapitalizeChordInput('bb7')).toBe('Bb7');
    expect(autoCapitalizeChordInput('a7sus')).toBe('A7sus');
    expect(autoCapitalizeChordInput('w/g')).toBe('w/G');
    expect(autoCapitalizeChordInput('w/f#')).toBe('w/F#');
    // Must NEVER mangle normal prose words or free text!
    expect(autoCapitalizeChordInput('breque')).toBe('breque');
    expect(autoCapitalizeChordInput('fim')).toBe('fim');
    expect(autoCapitalizeChordInput('acorde')).toBe('acorde');
    expect(autoCapitalizeChordInput('???')).toBe('???');
  });

  it('handles iReal shorthands: w (empty chord), w/G (slash-only bass), and N.C.', () => {
    const empty = formatChordForRender('w', 'ireal');
    expect(empty.kind).toBe('empty');

    const slashOnly = formatChordForRender('w/G', 'ireal');
    expect(slashOnly.kind).toBe('slash-only');
    expect(slashOnly.bassRoot).toBe('G');

    const slashFlat = formatChordForRender('w/Bb', 'ireal');
    expect(slashFlat.kind).toBe('slash-only');
    expect(slashFlat.bassRoot).toBe('B');
    expect(slashFlat.bassAccidental).toBe('♭');

    const nc = formatChordForRender('N.C.', 'ireal');
    expect(nc.kind).toBe('no-chord');
  });

  it('formats dialects cleanly (iReal vs MPB vs Literal)', () => {
    const irealMin = formatChordForRender('Em7', 'ireal');
    expect(irealMin).toMatchObject({ kind: 'chord', root: 'E', extension: '-7' });

    const irealMaj = formatChordForRender('C7M', 'ireal');
    expect(irealMaj).toMatchObject({ kind: 'chord', root: 'C', extension: 'Δ7' });

    const irealHalfDim = formatChordForRender('F#m7(b5)', 'ireal');
    expect(irealHalfDim).toMatchObject({ kind: 'chord', root: 'F', accidental: '♯', extension: 'ø' });

    const mpbMin = formatChordForRender('E-7', 'mpb');
    expect(mpbMin).toMatchObject({ kind: 'chord', root: 'E', extension: 'm7' });

    const mpbMaj = formatChordForRender('CΔ7', 'mpb');
    expect(mpbMaj).toMatchObject({ kind: 'chord', root: 'C', extension: '7M' });

    const lit = formatChordForRender('C7M(9/#11)', 'literal');
    expect(lit).toMatchObject({ kind: 'chord', root: 'C', extension: '7M(9/#11)' });

    const free = formatChordForRender('só percussão!', 'ireal');
    expect(free).toMatchObject({ kind: 'literal', literalText: 'só percussão!' });
  });

  it('transposes chords and slash-only basses without corrupting free text', () => {
    expect(transposeChord('D', 2, false)).toBe('E');
    expect(transposeChord('E-7', -1, true)).toBe('Eb-7');
    expect(transposeChord('D7/F#', 1, true)).toBe('Eb7/G');
    expect(transposeChord('w/G', 2, false)).toBe('w/A');
    expect(transposeChord('N.C.', 3, false)).toBe('N.C.');
    expect(transposeChord('breque!', 5, false)).toBe('breque!');

    expect(toggleEnharmonicChord('F#m7/C#')).toBe('Gbm7/Db');
    expect(toggleEnharmonicChord('w/Bb')).toBe('w/A#');
  });

  it('decomposes long/complex chords into 4 structural parts (root, chordType, extensions, bass) for stacked engraving', () => {
    const complex = formatChordForRender('Dbsus7(#11)/Ab', 'ireal');
    expect(complex).toMatchObject({
      kind: 'chord',
      root: 'D',
      accidental: '♭',
      chordType: 'sus7',
      extensions: '(♯11)',
      bassRoot: 'A',
      bassAccidental: '♭',
    });

    const majExt = formatChordForRender('Cmaj7(#11)/G', 'ireal');
    expect(majExt).toMatchObject({
      kind: 'chord',
      root: 'C',
      chordType: 'Δ7',
      extensions: '(♯11)',
      bassRoot: 'G',
    });

    const noParen = formatChordForRender('G7b9/B', 'ireal');
    expect(noParen).toMatchObject({
      kind: 'chord',
      root: 'G',
      chordType: '7',
      extensions: '♭9',
      bassRoot: 'B',
    });
  });

  it('supports direct half-diminished ø / Ø input alongside m7b5 across styles and transposition', () => {
    expect(parseChord('Bø').isChord).toBe(true);
    expect(parseChord('F#Ø').isChord).toBe(true);
    expect(parseChord('Eø7(9)').isChord).toBe(true);

    expect(formatChordForRender('Bø', 'ireal')).toMatchObject({
      kind: 'chord',
      root: 'B',
      chordType: 'ø',
    });
    expect(formatChordForRender('F#Ø', 'ireal')).toMatchObject({
      kind: 'chord',
      root: 'F',
      accidental: '♯',
      chordType: 'ø',
    });
    expect(formatChordForRender('Eø7(9)', 'ireal')).toMatchObject({
      kind: 'chord',
      root: 'E',
      chordType: 'ø',
      extensions: '(9)',
    });

    expect(transposeChord('Bø', 2, false)).toBe('C#ø');
    expect(transposeChord('EØ', 1, true)).toBe('Fø');
  });

  it('auto-detects song key (defaulting to C major for empty songs) and computes key transposition accurately', () => {
    const emptySong = createNewSong('setlist_1', 0, 'Vazia', 'Samba');
    expect(detectSongKey(emptySong.measures).label).toBe('C');
    expect(getSongWrittenKey(emptySong)).toMatchObject({ label: 'C', isAuto: true });

    const ts44 = { beats: 4, beatType: 4 };
    const minorSong = {
      ...emptySong,
      measures: [
        makeMeasure(['F#m7'], ts44, { section: 'A' }),
        makeMeasure(['Bm7'], ts44),
        createEmptyMeasure(ts44),
      ],
    };
    expect(getSongWrittenKey(minorSong)).toMatchObject({ label: 'F#m', isMinor: true, isAuto: true });

    // Manual override supersedes auto detection without changing chords
    const manualSong = { ...minorSong, meta: { ...minorSong.meta, key: 'A' } };
    expect(getSongWrittenKey(manualSong)).toMatchObject({ label: 'A', isMinor: false, isAuto: false });

    expect(computeKeyTransposition('D', 'F')).toEqual({ semitones: 3, preferFlat: true });
    expect(computeKeyTransposition('C', 'Bb')).toEqual({ semitones: -2, preferFlat: true });
  });

  it('detects harmonic field and chooses relative major vs minor using equal-weight dominant & tonic counts', () => {
    const ts44 = { beats: 4, beatType: 4 };
    const bars = (chords: string[]) => chords.map((c) => makeMeasure([c], ts44));

    // Starts on ii (Dm7), clearly in C major harmonic field
    expect(detectSongKey(bars(['Dm7', 'G7', 'C7M', 'F7M']))).toMatchObject({
      label: 'C',
      isMinor: false,
    });

    // Arruda de Guiné progression (starts on Dm, resolves to C with G7 and passing C#°)
    expect(detectSongKey(bars(['D-', 'G7', 'C', 'A7', 'D-', 'G7', 'C', 'C#°']))).toMatchObject({
      label: 'C',
      isMinor: false,
    });

    // Starts on Dm7, clearly in A minor (V7/vi = E7, iiø = Bm7b5, tonics = Am)
    expect(
      detectSongKey(bars(['Dm7', 'E7', 'Am7', 'F7M', 'Bm7b5', 'E7', 'Am6', 'E7'])),
    ).toMatchObject({
      label: 'Am',
      isMinor: true,
    });

    // Tied tonics (1 C vs 1 Am) -> decided by dominants (2 E7 vs 1 G7 => Am)
    expect(detectSongKey(bars(['C', 'Am', 'E7', 'E7', 'G7', 'Dm7']))).toMatchObject({
      label: 'Am',
      isMinor: true,
    });

    // Tied dominants (1 G7 vs 1 E7) -> decided by tonics (2 C vs 1 Am => C)
    expect(detectSongKey(bars(['C', 'C', 'Am', 'E7', 'G7', 'Dm7']))).toMatchObject({
      label: 'C',
      isMinor: false,
    });

    // Respects one-bar (%) repeats when counting tonics and dominants
    const withRepeats = [
      makeMeasure(['E7'], ts44),
      makeMeasure([], ts44, { repeatSymbol: 'one-bar' }),
      makeMeasure(['Am7'], ts44),
      makeMeasure([], ts44, { repeatSymbol: 'one-bar' }),
      makeMeasure(['G7'], ts44),
      makeMeasure(['C'], ts44),
    ];
    expect(detectSongKey(withRepeats)).toMatchObject({
      label: 'Am',
      isMinor: true,
    });
  });

  it('keeps minor-major 7th chords (-maj7 / mΔ7) together in chordType across iReal and MPB styles', () => {
    expect(formatChordForRender('G-maj7/F#', 'ireal')).toMatchObject({
      kind: 'chord',
      root: 'G',
      chordType: '-Δ7',
      extensions: '',
      bassRoot: 'F',
      bassAccidental: '♯',
    });
    expect(formatChordForRender('G-maj7/F#', 'mpb')).toMatchObject({
      kind: 'chord',
      root: 'G',
      chordType: 'm7M',
      extensions: '',
      bassRoot: 'F',
      bassAccidental: '♯',
    });
  });

  it('spells transposed slash basses harmonically by 3rd, 5th, or 7th interval relative to chord root (never B/Eb or A/Db)', () => {
    // Major 3rd in flat-preferring keys (e.g. Gb / Db / F major): must spell B/D#, A/C#, E/G#, D/F#, F#/A#
    expect(transposeChord('C/E', -1, true)).toBe('B/D#');
    expect(transposeChord('C7/E', -1, true)).toBe('B7/D#');
    expect(transposeChord('Bb/D', -1, true)).toBe('A/C#');
    expect(transposeChord('F/A', -1, true)).toBe('E/G#');
    expect(transposeChord('Eb7/G', -1, true)).toBe('D7/F#');
    expect(transposeChord('G/B', -1, false)).toBe('F#/A#');

    // Minor 3rd even in sharp-preferring keys: must spell Cm/Eb, Fm/Ab, Gm/Bb, Bbm/Db
    expect(transposeChord('Bm/D', 1, false)).toBe('Cm/Eb');
    expect(transposeChord('Em/G', 1, false)).toBe('Fm/Ab');
    expect(transposeChord('F#m/A', 1, false)).toBe('Gm/Bb');
    expect(transposeChord('Am/C', 1, true)).toBe('Bbm/Db');

    // 5th (perfect, diminished on ø/b5, augmented on +/#5)
    expect(transposeChord('C/G', -1, true)).toBe('B/F#');
    expect(transposeChord('C/G', 1, true)).toBe('Db/Ab');
    expect(transposeChord('Bø/F', 1, false)).toBe('Cø/Gb');
    expect(transposeChord('B+/G', 1, true)).toBe('C+/G#');

    // 7th (major 7th descending clichés in flat keys, minor 7th in sharp keys)
    expect(transposeChord('Bbm/A', -1, true)).toBe('Am/G#');
    expect(transposeChord('Ebm/D', -1, true)).toBe('Dm/C#');
    expect(transposeChord('Abm/G', -1, true)).toBe('Gm/F#');
    expect(transposeChord('B/A', 1, false)).toBe('C/Bb');
    expect(transposeChord('E7/D', 1, false)).toBe('F7/Eb');
    expect(transposeChord('A7/G', 1, true)).toBe('Bb7/Ab');
    expect(transposeChord('A7/G', 1, false)).toBe('A#7/G#');

    // Impractical white-key enharmonics (E#, B#, Fb, Cb) fall back cleanly to natural notes
    expect(transposeChord('C/E', 1, false)).toBe('C#/F');
    expect(transposeChord('G/B', 1, false)).toBe('G#/C');

    // Non-chord-tone bass (e.g. 2nd/4th) follows key's preferFlat normally
    expect(transposeChord('C/D', 1, true)).toBe('Db/Eb');
    expect(transposeChord('C/D', 1, false)).toBe('C#/D#');

    // Manual input without transposition (semitones = 0) or direct rendering is never altered
    expect(transposeChord('B/Eb', 0, true)).toBe('B/Eb');
    expect(formatChordForRender('A/Db', 'ireal')).toMatchObject({
      root: 'A',
      bassRoot: 'D',
      bassAccidental: '♭',
    });

    // toggleEnharmonicChord (Toolbar "Alternar Enarmonia") must preserve/fix 3rd/5th/7th bass spelling
    expect(toggleEnharmonicChord('B/D#')).toBe('B/D#');
    expect(toggleEnharmonicChord('B/Eb')).toBe('B/D#');
    expect(toggleEnharmonicChord('A/C#')).toBe('A/C#');
    expect(toggleEnharmonicChord('A/Db')).toBe('A/C#');
    expect(toggleEnharmonicChord('F#/A#')).toBe('Gb/Bb');
    expect(toggleEnharmonicChord('Gb/Bb')).toBe('F#/A#');
    expect(toggleEnharmonicChord('C/F#')).toBe('C/Gb');

    // Measure-range transpose & enharmonic toggle also handle slash-only basses (w/E, w/D)
    const ts44 = { beats: 4, beatType: 4 };
    const prog = [
      makeMeasure(['C', 'w/E'], ts44),
      makeMeasure(['Bb', 'w/D'], ts44),
      makeMeasure(['F#', 'B/D#'], ts44),
    ];
    transposeMeasuresInPlace(prog, 0, 1, -1, true);
    expect(prog[0].slots.slice(0, 2).map((s) => s.rawText)).toEqual(['B', 'w/D#']);
    expect(prog[1].slots.slice(0, 2).map((s) => s.rawText)).toEqual(['A', 'w/C#']);

    toggleEnharmonicMeasuresInPlace(prog, 2, 2);
    expect(prog[2].slots.slice(0, 2).map((s) => s.rawText)).toEqual(['Gb', 'B/D#']);
  });

  it('never throws on arbitrary Unicode or symbols', () => {
    for (const s of ['', ' ', '★☆', '123', 'C7(b9/#11/13)', 'breque forte!!']) {
      expect(() => parseChord(s)).not.toThrow();
      expect(() => formatChordForRender(s, 'ireal')).not.toThrow();
    }
  });
});
