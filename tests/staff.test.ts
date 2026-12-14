import { describe, expect, it } from 'vitest';
import type { Measure, StaffEvent, StaffPitch } from '../src/core/model/types';
import {
  decomposeLeadingRests,
  findContiguousOssiaGroups,
  getKeySignatureInfo,
  getKeySignatureStaffOffsets,
  midiToPitch,
  normalizeChordPitches,
  pickNearestOctavePitch,
  pitchToMidi,
  pitchToStaffOffset,
  resolveMeasureAccidentals,
  staffEventQuarterBeats,
  toggleEnharmonicOssiaMeasuresInPlace,
  transposeOssiaMeasuresInPlace,
} from '../src/core/staff/staffEngine';
import { transposeSongForView } from '../src/core/chord/chordEngine';
import { createNewSong } from '../src/core/model/defaults';

function makeBar(ossia?: Measure['ossia']): Measure {
  return {
    id: 'm',
    slots: [
      { id: 's1', beat: 1, rawText: 'Cmaj7' },
      { id: 's2', beat: 2, rawText: '' },
      { id: 's3', beat: 3, rawText: '' },
      { id: 's4', beat: 4, rawText: '' },
    ],
    annotations: [],
    ossia,
  };
}

describe('staffEngine — key signatures & staff coordinates', () => {
  it('computes major & relative minor key signatures accurately', () => {
    const g = getKeySignatureInfo('G');
    expect(g.fifths).toBe(1);
    expect(g.steps).toEqual(['F']);
    expect(g.alterMap.F).toBe(1);

    const em = getKeySignatureInfo('Em');
    expect(em.fifths).toBe(1);
    expect(em.alterMap.F).toBe(1);

    const gb = getKeySignatureInfo('Gb');
    expect(gb.fifths).toBe(-6);
    expect(gb.steps).toEqual(['B', 'E', 'A', 'D', 'G', 'C']);
    expect(gb.alterMap.C).toBe(-1);
    expect(gb.alterMap.F).toBe(0);

    expect(getKeySignatureStaffOffsets('treble', getKeySignatureInfo('D'))).toEqual([8, 5]);
    expect(getKeySignatureStaffOffsets('bass', getKeySignatureInfo('Eb'))).toEqual([2, 5, 1]);
  });

  it('maps pitches to staff half-space offsets for Treble, Bass, 8va and 8vb', () => {
    expect(pitchToStaffOffset({ step: 'E', octave: 4 }, 'treble')).toBe(0); // bottom line
    expect(pitchToStaffOffset({ step: 'B', octave: 4 }, 'treble')).toBe(4); // middle line
    expect(pitchToStaffOffset({ step: 'F', octave: 5 }, 'treble')).toBe(8); // top line
    expect(pitchToStaffOffset({ step: 'C', octave: 4 }, 'treble')).toBe(-2); // 1st ledger below

    expect(pitchToStaffOffset({ step: 'G', octave: 2 }, 'bass')).toBe(0); // bottom line
    expect(pitchToStaffOffset({ step: 'D', octave: 3 }, 'bass')).toBe(4); // middle line
    expect(pitchToStaffOffset({ step: 'A', octave: 3 }, 'bass')).toBe(8); // top line
    expect(pitchToStaffOffset({ step: 'C', octave: 4 }, 'bass')).toBe(10); // 1st ledger above

    // 8va writes C6 at C5 position (offset 5)
    expect(pitchToStaffOffset({ step: 'C', octave: 6 }, 'treble', 1)).toBe(5);
    // 8vb writes G1 at G2 position (offset 0)
    expect(pitchToStaffOffset({ step: 'G', octave: 1 }, 'bass', -1)).toBe(0);
  });
});

describe('staffEngine — accidental memory, triplets & leading rests', () => {
  it('tracks per-measure accidental state and natural cancellations', () => {
    const keyG = getKeySignatureInfo('G').alterMap; // F#
    const events: StaffEvent[] = [
      { id: '1', duration: 'quarter', pitches: [{ step: 'F', alter: 1, octave: 4 }] }, // in key -> null
      { id: '2', duration: 'quarter', pitches: [{ step: 'F', alter: 0, octave: 4 }] }, // natural -> 'natural'
      { id: '3', duration: 'quarter', pitches: [{ step: 'F', alter: 0, octave: 4 }] }, // persists -> null
      { id: '4', duration: 'quarter', pitches: [{ step: 'F', alter: 1, octave: 4 }] }, // back to sharp -> 'sharp'
    ];
    expect(resolveMeasureAccidentals(events, keyG)).toEqual([
      [null],
      ['natural'],
      [null],
      ['sharp'],
    ]);
  });

  it('computes triplet and dotted durations accurately', () => {
    const tripEighth = staffEventQuarterBeats({ duration: 'eighth', tuplet: 3 }, 4);
    expect(tripEighth * 3).toBeCloseTo(1.0, 6);
    const tripQuarter = staffEventQuarterBeats({ duration: 'quarter', tuplet: 3 }, 4);
    expect(tripQuarter * 3).toBeCloseTo(2.0, 6);
    expect(staffEventQuarterBeats({ duration: 'quarter', dotted: true }, 4)).toBe(1.5);
  });

  it('decomposes mid-measure startBeatOffset into canonical strong-beat rests', () => {
    expect(decomposeLeadingRests(2).map((r) => r.duration)).toEqual(['half']);
    expect(decomposeLeadingRests(3).map((r) => r.duration)).toEqual(['half', 'quarter']);
    expect(decomposeLeadingRests(1.5).map((r) => r.duration)).toEqual(['quarter', 'eighth']);
    expect(decomposeLeadingRests(2.5).map((r) => r.duration)).toEqual(['half', 'eighth']);
  });
});

describe('staffEngine — MuseScore nearest octave, polyphony & transposition', () => {
  it('picks nearest octave and applies key signature accidental', () => {
    const keyF = getKeySignatureInfo('F').alterMap; // Bb
    const ref: StaffPitch = { step: 'A', alter: 0, octave: 4 };
    expect(pickNearestOctavePitch('B', keyF, 'treble', ref)).toEqual({
      step: 'B',
      alter: -1,
      octave: 4,
    });
    expect(pickNearestOctavePitch('C', keyF, 'treble', ref)).toEqual({
      step: 'C',
      alter: 0,
      octave: 5,
    });
  });

  it('normalizes stacked chord pitches ascending without duplicates', () => {
    const chord = normalizeChordPitches([
      { step: 'G', alter: 0, octave: 4 },
      { step: 'C', alter: 0, octave: 4 },
      { step: 'E', alter: 0, octave: 4 },
      { step: 'C', alter: 0, octave: 4 },
    ]);
    expect(chord.map((p) => `${p.step}${p.octave}`)).toEqual(['C4', 'E4', 'G4']);
  });

  it('transposes ossia passages, custom keys, and auto-folds octave when exceeding ledger comfort bounds', () => {
    // High melody sitting near top of treble staff (B5..D6 -> offsets 11..13)
    const bars: Measure[] = [
      makeBar({
        clef: 'treble',
        keySignatureMode: 'custom',
        customKey: 'F',
        events: [
          { id: 'e1', duration: 'quarter', pitches: [{ step: 'B', alter: -1, octave: 5 }] },
          { id: 'e2', duration: 'quarter', pitches: [{ step: 'D', alter: 0, octave: 6 }] },
        ],
      }),
      makeBar({
        clef: 'treble',
        keySignatureMode: 'auto',
        events: [
          { id: 'e3', duration: 'half', pitches: [{ step: 'C', alter: 0, octave: 6 }] },
        ],
      }),
    ];

    expect(findContiguousOssiaGroups(bars)).toEqual([[0, 1]]);

    // Transpose UP +5 semitones (would land on Eb6, G6, F6 -> 4+ ledger lines above!)
    // Smart octave folding should drop the entire contiguous passage down 1 octave to Eb5, G5, F5!
    transposeOssiaMeasuresInPlace(bars, 0, 1, 5, true, 'F');
    expect(bars[0].ossia?.customKey).toBe('Bb');
    const midis = [
      ...bars[0].ossia!.events.map((e) => pitchToMidi(e.pitches[0])),
      ...bars[1].ossia!.events.map((e) => pitchToMidi(e.pitches[0])),
    ];
    // Original MIDIs: Bb5=82, D6=86, C6=84 -> +5 = 87, 91, 89 -> folded -12 = 75 (Eb5), 79 (G5), 77 (F5)
    expect(midis).toEqual([75, 79, 77]);
  });

  it('toggles enharmonic spelling on ossia notes and custom keys without touching naturals', () => {
    const bars: Measure[] = [
      makeBar({
        clef: 'treble',
        keySignatureMode: 'custom',
        customKey: 'F#',
        events: [
          {
            id: 'e1',
            duration: 'quarter',
            pitches: [
              { step: 'F', alter: 1, octave: 4 },
              { step: 'A', alter: 1, octave: 4 },
              { step: 'C', alter: 0, octave: 5 },
            ],
          },
        ],
      }),
    ];
    toggleEnharmonicOssiaMeasuresInPlace(bars, 0, 0);
    expect(bars[0].ossia?.customKey).toBe('Gb');
    expect(bars[0].ossia?.events[0].pitches).toEqual([
      { step: 'G', alter: -1, octave: 4 },
      { step: 'B', alter: -1, octave: 4 },
      { step: 'C', alter: 0, octave: 5 },
    ]);
  });

  it('transposes ossia non-destructively inside transposeSongForView', () => {
    const song = createNewSong('sl1', 0, 'Teste');
    song.meta.key = 'C';
    song.measures[0].ossia = {
      clef: 'treble',
      keySignatureMode: 'auto',
      events: [{ id: 'e1', duration: 'quarter', pitches: [{ step: 'E', alter: 0, octave: 4 }] }],
    };

    const view = transposeSongForView(song, 2, false);
    expect(view.meta.key).toBe('D');
    expect(view.measures[0].ossia?.events[0].pitches[0]).toEqual({ step: 'F', alter: 1, octave: 4 });
    // Original remains untouched
    expect(song.measures[0].ossia?.events[0].pitches[0]).toEqual({ step: 'E', alter: 0, octave: 4 });
    expect(midiToPitch(66, false, getKeySignatureInfo('D').alterMap)).toEqual({
      step: 'F',
      alter: 1,
      octave: 4,
    });
  });
});
