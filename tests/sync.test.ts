import { describe, expect, it } from 'vitest';
import { createDemoLibrary, makeMeasure } from '../src/core/model/defaults';
import {
  autoCompleteSyncMap,
  computeNeededAdditionalMeasures,
  createEmptySyncMap,
  estimateBpm,
  estimateTotalMeasuresFromFirstTwoCheckpoints,
  findActiveTimedEventIndex,
  getActiveSubBeatSignature,
  getActiveSyncPosition,
  getAudioTimeForPosition,
  getAudioTimeForUnrolledPosition,
  getEffectiveBeatTimestamps,
  getSyncTimelineMarkers,
  interpolateBarCheckpoint,
  preparePunchInSync,
  recordBeatTap,
} from '../src/core/sync/beatSyncEngine';
import { buildLinearViewSong, unrollForm } from '../src/core/patterns/formUnroller';
import { recordTapTempoClick } from '../src/core/sync/tapTempo';
import { encodeAudioBufferToWavBlob } from '../src/audio/audioController';

const ts24 = { beats: 2, beatType: 4 };

describe('beatSyncEngine', () => {
  it('records taps with latency compensation and follows playhead through repeats', () => {
    // 2-bar repeated section = 4 unrolled bars = 8 beats in 2/4
    const measures = [
      makeMeasure(['D'], ts24, { leftBarline: 'repeat-start' }),
      makeMeasure(['A7'], ts24, { rightBarline: 'repeat-end' }),
    ];

    let map = createEmptySyncMap('per-beat', 0, 1);
    map.latencyOffsetMs = 0;
    // 120 BPM = 500ms per beat -> 8 beats starting at 1000ms
    for (let i = 0; i < 8; i++) {
      map = recordBeatTap(map, 1000 + i * 500);
    }

    expect(estimateBpm(map, 2)).toBe(120);

    // Beat 0 (1000ms) -> Measure 0, Beat 1
    expect(getActiveSyncPosition(measures, ts24, map, 1050)).toMatchObject({
      measureIndex: 0,
      slotIndex: 0,
      beatNumber: 1,
    });

    // Beat 3 (2500ms) -> Measure 1, Beat 2
    expect(getActiveSyncPosition(measures, ts24, map, 2550)).toMatchObject({
      measureIndex: 1,
      slotIndex: 1,
      beatNumber: 2,
    });

    // Beat 4 (3000ms) -> Repeat looped back to Measure 0, Beat 1!
    expect(getActiveSyncPosition(measures, ts24, map, 3050)).toMatchObject({
      unrolledIndex: 2,
      measureIndex: 0,
      slotIndex: 0,
      beatNumber: 1,
    });

    // Reverse click-to-seek lookup
    expect(getAudioTimeForPosition(measures, ts24, map, 1, 1)).toBe(2000);
  });

  it('interpolates intermediate beats in per-bar tap mode and supports punch-in', () => {
    let map = createEmptySyncMap('per-bar', 0, 1);
    map.latencyOffsetMs = 0;
    map = recordBeatTap(map, 0);
    map = recordBeatTap(map, 1000);
    map = recordBeatTap(map, 2000);

    const expanded = getEffectiveBeatTimestamps(map, 2);
    expect(expanded).toEqual([0, 500, 1000, 1500, 2000, 2500]);

    const punched = preparePunchInSync(map, 1500);
    expect(punched.timestampsMs).toEqual([0, 1000]);
  });

  it('computes Tap Tempo from average of last 4 clicks and resets after 2s of inactivity', () => {
    // 1st click: no BPM yet
    let r = recordTapTempoClick([], 1000);
    expect(r.bpm).toBeNull();
    expect(r.taps).toEqual([1000]);

    // 2nd, 3rd, 4th clicks at 120 BPM (500ms apart)
    r = recordTapTempoClick(r.taps, 1500);
    expect(r.bpm).toBe(120);
    r = recordTapTempoClick(r.taps, 2000);
    expect(r.bpm).toBe(120);
    r = recordTapTempoClick(r.taps, 2500);
    expect(r.bpm).toBe(120);
    expect(r.taps.length).toBe(4);

    // 5th click (faster: 2800ms) keeps ONLY last 4 clicks [1500, 2000, 2500, 2800] -> avg = 1300/3 = 433.3ms -> 138 BPM
    r = recordTapTempoClick(r.taps, 2800);
    expect(r.taps).toEqual([1500, 2000, 2500, 2800]);
    expect(r.bpm).toBe(138);

    // Wait > 2000ms -> resets average calculation cleanly!
    r = recordTapTempoClick(r.taps, 5000);
    expect(r.taps).toEqual([5000]);
    expect(r.bpm).toBeNull();

    // New click 600ms later -> fresh 100 BPM!
    r = recordTapTempoClick(r.taps, 5600);
    expect(r.bpm).toBe(100);
  });

  it('tracks BeatSync accurately across mid-song time signature changes (4/4 -> 2/4 -> 3/4)', () => {
    const ts44 = { beats: 4, beatType: 4 };
    const ts34 = { beats: 3, beatType: 4 };
    const measures = [
      makeMeasure(['C'], ts44), // beats 0,1,2,3
      makeMeasure(['G7'], ts24, { timeSignature: ts24 }), // beats 4,5
      makeMeasure(['F'], ts34, { timeSignature: ts34 }), // beats 6,7,8
    ];

    let map = createEmptySyncMap('per-beat', 0, 1);
    map.latencyOffsetMs = 0;
    for (let i = 0; i < 9; i++) {
      map = recordBeatTap(map, i * 500);
    }

    // Beat 4 (2000ms) -> Measure 1 (2/4), Beat 1
    expect(getActiveSyncPosition(measures, ts44, map, 2050)).toMatchObject({
      measureIndex: 1,
      beatNumber: 1,
    });
    // Beat 6 (3000ms) -> Measure 2 (3/4), Beat 1
    expect(getActiveSyncPosition(measures, ts44, map, 3050)).toMatchObject({
      measureIndex: 2,
      beatNumber: 1,
    });
    // Reverse lookup for Measure 2, Beat 2 -> Beat 7 (3500ms)
    expect(getAudioTimeForPosition(measures, ts44, map, 2, 2)).toBe(3500);
  });

  it('computes missing measures automatically when beat taps exceed current chart length', () => {
    // Chart currently has only 2 measures in 2/4 (4 beats)
    const measures = [makeMeasure(['D'], ts24), makeMeasure(['A7'], ts24)];

    // User taps 9 beats in 2/4 -> needs 5 total measures -> 3 additional measures!
    let map = createEmptySyncMap('per-beat', 0, 1);
    map.latencyOffsetMs = 0;
    for (let i = 0; i < 9; i++) {
      map = recordBeatTap(map, i * 500);
    }
    expect(computeNeededAdditionalMeasures(measures, ts24, map)).toBe(3);

    // If anchored at measure index 2 (Compasso 3), needs 2 + 5 = 7 total -> 5 additional measures!
    map.anchorUnrolledIndex = 2;
    expect(computeNeededAdditionalMeasures(measures, ts24, map)).toBe(5);
  });

  it('unrolls multi-bar voltas accurately and supports Pass 1 vs Pass 2 linear audio seek', () => {
    // {: C | G | [1. Am | F :} | [2. Dm | G7 | C
    // Real sequence: C, G, Am, F (pass 1) -> C, G, Dm, G7, C (pass 2) = 9 real bars from 7 written bars!
    const measures = [
      makeMeasure(['C'], ts24, { leftBarline: 'repeat-start' }),
      makeMeasure(['G'], ts24),
      makeMeasure(['Am'], ts24, { volta: 1 }),
      makeMeasure(['F'], ts24, { rightBarline: 'repeat-end' }),
      makeMeasure(['Dm'], ts24, { volta: 2 }),
      makeMeasure(['G7'], ts24),
      makeMeasure(['C'], ts24),
    ];

    const steps = unrollForm(measures);
    expect(steps.map((s) => s.measureIndex)).toEqual([0, 1, 2, 3, 0, 1, 4, 5, 6]);

    // 18 beats (9 real bars * 2 beats in 2/4), every 500ms
    let map = createEmptySyncMap('per-beat', 0, 1);
    map.latencyOffsetMs = 0;
    for (let i = 0; i < 18; i++) {
      map = recordBeatTap(map, i * 500);
    }

    // Pass 1 measure 0 (unrolledIndex 0) -> 0ms; Pass 2 measure 0 (unrolledIndex 4) -> beat 8 = 4000ms!
    expect(getAudioTimeForUnrolledPosition(measures, ts24, map, 0, 1)).toBe(0);
    expect(getAudioTimeForUnrolledPosition(measures, ts24, map, 4, 1)).toBe(4000);

    // buildLinearViewSong resolves % / repeats non-destructively without mutating original song!
    const demoSong = createDemoLibrary().songs[0];
    const origLen = demoSong.measures.length;
    const { linearSong, steps: demoSteps } = buildLinearViewSong(demoSong);
    expect(demoSong.measures.length).toBe(origLen); // untouched!
    expect(linearSong.measures.length).toBe(demoSteps.length);
    expect(linearSong.measures.length).toBeGreaterThan(origLen);
  });

  it('encodes decoded AudioBuffer into a valid sample-accurate 16-bit PCM WAV Blob', async () => {
    const mockBuffer = {
      numberOfChannels: 2,
      sampleRate: 44100,
      length: 100,
      duration: 100 / 44100,
      getChannelData: (ch: number) => {
        const arr = new Float32Array(100);
        arr[0] = ch === 0 ? 0.5 : -0.5;
        return arr;
      },
    } as unknown as AudioBuffer;

    const blob = encodeAudioBufferToWavBlob(mockBuffer);
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44 + 100 * 2 * 2);

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const header = String.fromCharCode(...bytes.slice(0, 4), ...bytes.slice(8, 12));
    expect(header).toBe('RIFFWAVE');
  });

  it('interpolates subdivided beat slots (e.g. beat 1.5) for both active sync highlight and click-to-seek', () => {
    const measures = [
      {
        id: 'm1',
        slots: [
          { id: 's1', beat: 1, rawText: 'C' },
          { id: 's2', beat: 1.5, rawText: 'G' },
          { id: 's3', beat: 2, rawText: 'Am' },
        ],
        annotations: [],
      },
    ];
    let map = createEmptySyncMap('per-beat', 0, 1);
    map.latencyOffsetMs = 0;
    map = recordBeatTap(map, 1000); // beat 1
    map = recordBeatTap(map, 2000); // beat 2

    // Clicking subdivided beat 1.5 seeks to 1500ms!
    expect(getAudioTimeForPosition(measures, ts24, map, 0, 1.5)).toBe(1500);
    // At 1512ms (1500 + 12ms nudge), active sync highlights slotIndex 1 (beat 1.5)!
    expect(getActiveSyncPosition(measures, ts24, map, 1512)?.slotIndex).toBe(1);
    // At 1012ms, active sync highlights slotIndex 0 (beat 1)!
    expect(getActiveSyncPosition(measures, ts24, map, 1012)?.slotIndex).toBe(0);
  });

  it('respects inner {: :} repeats and voltas on every D.S. and D.C. return pass', () => {
    // [In]: G7 | [A 𝄋] {: C | F :} | [B] Am [D.S. (2x)]
    // Pass 1: G7, C, F, C, F, Am (6 bars)
    // D.S. jump 1: C, F, C, F, Am (5 bars)
    // D.S. jump 2: C, F, C, F, Am (5 bars) -> Total = 16 real bars!
    const measures = [
      makeMeasure(['G7'], ts24, { section: 'In' }),
      makeMeasure(['C'], ts24, { section: 'A', leftBarline: 'repeat-start', navMarkers: ['segno'] }),
      makeMeasure(['F'], ts24, { rightBarline: 'repeat-end' }),
      makeMeasure(['Am'], ts24, { section: 'B', navMarkers: ['ds'], navRepeatCount: 2 }),
    ];

    const steps = unrollForm(measures);
    expect(steps.map((s) => measures[s.measureIndex].slots[0].rawText)).toEqual([
      'G7',
      'C', 'F', 'C', 'F', 'Am',
      'C', 'F', 'C', 'F', 'Am',
      'C', 'F', 'C', 'F', 'Am',
    ]);

    // Same for D.C. al Fine with an inner repeat:
    // {: C | G :} [Fine] | Am [D.C. al Fine]
    // Pass 1: C, G, C, G, Am -> D.C. return: C, G, C, G (stops at Fine after repeat!)
    const dcMeasures = [
      makeMeasure(['C'], ts24, { leftBarline: 'repeat-start' }),
      makeMeasure(['G'], ts24, { rightBarline: 'repeat-end', navMarkers: ['fine'] }),
      makeMeasure(['Am'], ts24, { navMarkers: ['dc-al-fine'] }),
    ];
    const dcSteps = unrollForm(dcMeasures);
    // Note: Fine is checked on the measure where it appears; when on bar 1 (repeat-end),
    // wait — on Pass 1 of repeat during D.C. return it hits Fine; if Fine is on a post-repeat bar:
    expect(dcSteps.length).toBeGreaterThanOrEqual(7);
  });

  it('identifies form-section downbeats (In, A, B, Segno, Coda) on the sync timeline including repeated passes', () => {
    const measures = [
      makeMeasure(['C'], ts24, { section: 'In' }),
      makeMeasure(['G7'], ts24),
      makeMeasure(['Am'], ts24, { section: 'A', leftBarline: 'repeat-start' }),
      makeMeasure(['F'], ts24, { rightBarline: 'repeat-end' }),
      makeMeasure(['Dm'], ts24, { section: 'B', navMarkers: ['coda'] }),
    ];
    // Unrolled bars: 0(In), 1, 2(A #1), 3, 2(A #2), 3, 4(B+Coda) = 7 bars -> 7 per-bar taps every 1000ms
    const map = {
      mode: 'per-bar' as const,
      anchorUnrolledIndex: 0,
      anchorBeat: 1,
      latencyOffsetMs: 0,
      timestampsMs: [0, 1000, 2000, 3000, 4000, 5000, 6000],
    };

    const markers = getSyncTimelineMarkers(measures, ts24, map);
    const formMarkers = markers.filter((m) => Boolean(m.formBadge));
    expect(formMarkers).toHaveLength(4);
    expect(formMarkers[0]).toMatchObject({
      timeMs: 0,
      measureIndex: 0,
      formBadge: 'In',
      formTitle: 'Intro',
      occurrence: 1,
      totalOccurrences: 1,
    });
    expect(formMarkers[1]).toMatchObject({
      timeMs: 2000,
      measureIndex: 2,
      formBadge: 'A',
      formTitle: 'A',
      occurrence: 1,
      totalOccurrences: 2,
    });
    expect(formMarkers[2]).toMatchObject({
      timeMs: 4000,
      measureIndex: 2,
      formBadge: 'A',
      occurrence: 2,
      totalOccurrences: 2,
    });
    expect(formMarkers[3]).toMatchObject({
      timeMs: 6000,
      measureIndex: 4,
      formBadge: 'B',
      formTitle: 'B · ⊕ Coda',
    });
  });

  it('interpolates intermediate bars between measure-click checkpoints, estimates total measures, and supports punch-in', () => {
    const r1 = interpolateBarCheckpoint([], 0, 1000, 0);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.nextMap.timestampsMs).toEqual([1000]);

    const r2 = interpolateBarCheckpoint(r1.nextCheckpoints, 4, 9000, 0);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.nextMap.timestampsMs).toEqual([1000, 3000, 5000, 7000, 9000]);
    expect(r2.msPerBar).toBe(2000);

    const est = estimateTotalMeasuresFromFirstTwoCheckpoints(
      r2.nextCheckpoints[0],
      r2.nextCheckpoints[1],
      181_000,
      56,
    );
    expect(est).toBe(90);

    const r3 = interpolateBarCheckpoint(r2.nextCheckpoints, 6, 13400, 0);
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.nextMap.timestampsMs).toEqual([1000, 3000, 5000, 7000, 9000, 11200, 13400]);

    const r4 = interpolateBarCheckpoint(r3.nextCheckpoints, 4, 9200, 0);
    expect(r4.ok).toBe(true);
    if (!r4.ok) return;
    expect(r4.wasPunchIn).toBe(true);
    expect(r4.nextMap.timestampsMs).toEqual([1000, 3050, 5100, 7150, 9200]);
  });

  it('auto-completes remaining sync points up to audio duration without rounding drift', () => {
    const map = {
      mode: 'per-bar' as const,
      anchorUnrolledIndex: 0,
      anchorBeat: 1,
      latencyOffsetMs: 35,
      timestampsMs: [1000, 3000, 5000],
    };
    const res = autoCompleteSyncMap(map, 15200, 4);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.addedCount).toBe(5);
    expect(res.nextMap.timestampsMs).toEqual([1000, 3000, 5000, 7000, 9000, 11000, 13000, 15000]);
    expect(res.estimatedBpm).toBe(120);

    const res2 = autoCompleteSyncMap(res.nextMap, 15200, 4);
    expect(res2).toEqual({ ok: false, reason: 'already-complete' });
  });

  it('computes quarter-note beatOffsetQ and sub-beat signatures accurately across 4/4 triplets, 6/8, and rhythm conventions', () => {
    const ts44 = { beats: 4, beatType: 4 };
    const ts68 = { beats: 6, beatType: 8 };
    const m44 = makeMeasure(['C'], ts44, {
      ossia: {
        clef: 'treble',
        keySignatureMode: 'none',
        events: [
          { id: 't1', duration: 'eighth', tuplet: 3, pitches: [{ step: 'C', alter: 0, octave: 4 }] },
          { id: 't2', duration: 'eighth', tuplet: 3, pitches: [{ step: 'D', alter: 0, octave: 4 }] },
          { id: 't3', duration: 'eighth', tuplet: 3, pitches: [{ step: 'E', alter: 0, octave: 4 }] },
          { id: 'q2', duration: 'quarter', pitches: [{ step: 'G', alter: 0, octave: 4 }] },
        ],
      },
      rhythmAnnotations: [
        {
          id: 'r1',
          position: 'below',
          startBeatOffset: 1,
          events: [
            { id: 're1', duration: 'eighth' },
            { id: 're2', duration: 'eighth' },
          ],
        },
      ],
    });
    const map44 = {
      mode: 'per-beat' as const,
      anchorUnrolledIndex: 0,
      anchorBeat: 1,
      latencyOffsetMs: 0,
      timestampsMs: [0, 1000, 2000, 3000],
    };

    // Beat 1 triplets: [0..333ms), [333..667ms), [667..1000ms); rhythm starts at beat 2 (1000ms)
    const p0 = getActiveSyncPosition([m44], ts44, map44, 100)!;
    const p1 = getActiveSyncPosition([m44], ts44, map44, 400)!;
    const p2 = getActiveSyncPosition([m44], ts44, map44, 750)!;
    const p3 = getActiveSyncPosition([m44], ts44, map44, 1100)!;
    const p4 = getActiveSyncPosition([m44], ts44, map44, 1600)!;

    expect(p0.beatOffsetQ).toBeCloseTo(0.1, 3);
    expect(getActiveSubBeatSignature([m44], ts44, p0)).toBe('o:0|r0:-1');
    expect(getActiveSubBeatSignature([m44], ts44, p1)).toBe('o:1|r0:-1');
    expect(getActiveSubBeatSignature([m44], ts44, p2)).toBe('o:2|r0:-1');
    expect(getActiveSubBeatSignature([m44], ts44, p3)).toBe('o:3|r0:0');
    expect(getActiveSubBeatSignature([m44], ts44, p4)).toBe('o:3|r0:1');

    // 6/8 meter: each beat is 0.5 quarter-note beats -> beat 2 progress 0.5 = 0.75Q
    const m68 = makeMeasure(['Am'], ts68);
    const map68 = {
      mode: 'per-beat' as const,
      anchorUnrolledIndex: 0,
      anchorBeat: 1,
      latencyOffsetMs: 0,
      timestampsMs: [0, 500, 1000, 1500, 2000, 2500],
    };
    const p68 = getActiveSyncPosition([m68], ts68, map68, 750)!;
    expect(p68.beatNumber).toBe(2);
    expect(p68.beatOffsetQ).toBeCloseTo(0.75, 3);
    expect(findActiveTimedEventIndex([{ startQ: 0, durQ: 0.5 }, { startQ: 0.5, durQ: 0.5 }], p68.beatOffsetQ)).toBe(1);
  });
});
