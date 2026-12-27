import { describe, expect, it } from 'vitest';
import { createDemoLibrary, createEmptyMeasure } from '../src/core/model/defaults';
import type { SongDocument } from '../src/core/model/types';
import { buildLinearViewSong } from '../src/core/patterns/formUnroller';
import { layoutSongScene } from '../src/core/render/layoutEngine';
import {
  AdaptiveTempoTracker,
  DEFAULT_LINE_FALLBACK_BPM,
  audioTimeToTimelineBeat,
  beatToStripX,
  buildLineTimeline,
  resolveInitialLineBpm,
  stripXToBeat,
} from '../src/core/stage/lineScrollEngine';

function makeRepeatSong(): SongDocument {
  const demo = createDemoLibrary().songs[0];
  const m0 = createEmptyMeasure({ beats: 4, beatType: 4 }, { leftBarline: 'repeat-start' });
  m0.slots[0].rawText = 'Cmaj7';
  m0.ossia = {
    clef: 'treble',
    keySignatureMode: 'auto',
    events: [
      { id: 'o1', duration: 'quarter', pitches: [{ step: 'C', alter: 0, octave: 5 }] },
      { id: 'o2', duration: 'quarter', pitches: [{ step: 'E', alter: 0, octave: 5 }] },
    ],
  };
  const m1 = createEmptyMeasure({ beats: 4, beatType: 4 }, { rightBarline: 'repeat-end' });
  m1.slots[0].rawText = 'G7';
  const m2 = createEmptyMeasure({ beats: 4, beatType: 4 }, { rightBarline: 'final' });
  m2.slots[0].rawText = 'C6';
  m2.lineBreakAfter = true;
  m2.pageBreakAfter = true;

  return {
    ...demo,
    id: 'song_line_test',
    meta: {
      ...demo.meta,
      title: 'Linha Teste',
      composer: 'Compositor',
      version: 'Ao Vivo',
      bpm: 120,
      timeSignature: { beats: 4, beatType: 4 },
    },
    measures: [m0, m1, m2],
  };
}

describe('Single-line teleprompter layout & adaptive scroll engine', () => {
  it('lays out an entire multi-break song into 1 compact horizontal strip omitting header and preserving ossia', () => {
    const song = makeRepeatSong();
    const stripScene = layoutSongScene(song, { singleLineStrip: true });
    expect(stripScene.pages.length).toBe(1);

    const page = stripScene.pages[0];
    expect(page.measureBoxes.length).toBe(3);

    // All measures sit on the exact same horizontal row with strictly increasing X
    const ys = new Set(page.measureBoxes.map((mb) => mb.y));
    expect(ys.size).toBe(1);
    expect(page.measureBoxes[1].x).toBeGreaterThan(page.measureBoxes[0].x);
    expect(page.measureBoxes[2].x).toBeGreaterThan(page.measureBoxes[1].x);

    // Header (title, composer, arranger, version, genre/bpm) is omitted in "Em linha" to maximize vertical space
    const texts = page.primitives
      .filter((p) => p.type === 'text')
      .map((p) => (p.type === 'text' ? p.text : ''));
    expect(texts).not.toContain('Linha Teste');
    expect(texts).not.toContain('Compositor');
    expect(texts).not.toContain('Ao Vivo');
    expect(page.height).toBeLessThan(185);

    // Expanding via buildLinearViewSong preserves ossia staves across unrolled repeats!
    const { linearSong } = buildLinearViewSong(song);
    expect(linearSong.measures.length).toBe(5); // [m0, m1, m0, m1, m2]
    expect(linearSong.measures[0].ossia?.events.length).toBe(2);
    expect(linearSong.measures[2].ossia?.events.length).toBe(2);
  });

  it('maps timeline beats <-> strip X accurately in both keep-symbols and expand-linear modes', () => {
    const song = makeRepeatSong();

    // 1. Keep symbols (3 written bars, 5 played bars = 20 beats)
    const keepScene = layoutSongScene(song, { singleLineStrip: true });
    const keepTimeline = buildLineTimeline(song, keepScene.pages[0].measureBoxes, false);
    expect(keepTimeline.segments.length).toBe(5);
    expect(keepTimeline.totalBeats).toBe(20);

    // Beat 0 (pass 1 bar 0) and Beat 8 (pass 2 bar 0) point to the exact same written X!
    const p1 = beatToStripX(keepTimeline, 0);
    const p2 = beatToStripX(keepTimeline, 8);
    expect(p1.sourceMeasureIndex).toBe(0);
    expect(p2.sourceMeasureIndex).toBe(0);
    expect(p2.x).toBeCloseTo(p1.x, 3);

    // stripXToBeat chooses pass 1 when referenceBeat is near beat 2, and pass 2 when near beat 10
    const midBar0X = (keepTimeline.segments[0].xStart + keepTimeline.segments[0].xEnd) / 2;
    expect(stripXToBeat(keepTimeline, midBar0X, 1.5)).toBeCloseTo(2, 2);
    expect(stripXToBeat(keepTimeline, midBar0X, 9.5)).toBeCloseTo(10, 2);

    // 2. Expand linear (5 linear bars laid out monotonically)
    const { linearSong } = buildLinearViewSong(song);
    const linScene = layoutSongScene(linearSong, { singleLineStrip: true });
    const linTimeline = buildLineTimeline(song, linScene.pages[0].measureBoxes, true);
    expect(linTimeline.segments.length).toBe(5);
    expect(linTimeline.totalBeats).toBe(20);
    expect(beatToStripX(linTimeline, 8).x).toBeGreaterThan(beatToStripX(linTimeline, 4).x);
    expect(stripXToBeat(linTimeline, beatToStripX(linTimeline, 14.5).x, 0)).toBeCloseTo(14.5, 2);
  });

  it('pre-jumps back to repeat-start at the midpoint (50%) of a closing repeat bar and waits until beat 1 of the next pass', () => {
    const song = makeRepeatSong(); // [m0 ({:), m1 (:}), m2] -> unrolled: [m0(0..4), m1(4..8), m0(8..12), m1(12..16), m2(16..20)]
    const keepScene = layoutSongScene(song, { singleLineStrip: true });
    const timeline = buildLineTimeline(song, keepScene.pages[0].measureBoxes, false);

    const m0Start = keepScene.pages[0].measureBoxes[0].x;
    const m1Box = keepScene.pages[0].measureBoxes[1];
    const m1Mid = m1Box.x + m1Box.width * 0.5;

    // First half of closing repeat bar m1 (pass 1: beats 4..6) scrolls normally toward m1 midpoint
    const beforeMid = beatToStripX(timeline, 5.0); // frac = 0.25
    expect(beforeMid.x).toBeCloseTo(m1Box.x + m1Box.width * 0.25, 3);
    expect(beforeMid.isWaitingAtJumpTarget).toBeUndefined();
    const justBeforeMid = beatToStripX(timeline, 5.95);
    expect(justBeforeMid.x).toBeLessThan(m1Mid);
    expect(justBeforeMid.isWaitingAtJumpTarget).toBeUndefined();

    // At exact midpoint (beat 6.0, frac = 0.5) -> jumps immediately back to m0Start and waits!
    const atMid = beatToStripX(timeline, 6.0);
    expect(atMid.x).toBeCloseTo(m0Start, 3);
    expect(atMid.isWaitingAtJumpTarget).toBe(true);

    // Holds steady at m0Start throughout the entire second half (beats 6.0..7.99)
    expect(beatToStripX(timeline, 7.0).x).toBeCloseTo(m0Start, 3);
    expect(beatToStripX(timeline, 7.0).isWaitingAtJumpTarget).toBe(true);
    expect(beatToStripX(timeline, 7.99).x).toBeCloseTo(m0Start, 3);
    expect(beatToStripX(timeline, 7.99).isWaitingAtJumpTarget).toBe(true);

    // On beat 1 of pass 2 (beat 8.0) and onwards -> seamlessly resumes scrolling rightward across m0!
    const pass2Downbeat = beatToStripX(timeline, 8.0);
    expect(pass2Downbeat.x).toBeCloseTo(m0Start, 3);
    expect(pass2Downbeat.isWaitingAtJumpTarget).toBeUndefined();
    const pass2Beat2 = beatToStripX(timeline, 9.0);
    expect(pass2Beat2.x).toBeGreaterThan(m0Start);
    expect(pass2Beat2.isWaitingAtJumpTarget).toBeUndefined();

    // On the FINAL pass of m1 (beats 12..16, exiting forward to m2) -> does NOT jump back at midpoint!
    const finalPassMid = beatToStripX(timeline, 14.0); // frac = 0.5
    expect(finalPassMid.x).toBeCloseTo(m1Mid, 3);
    expect(finalPassMid.isWaitingAtJumpTarget).toBeUndefined();
    expect(beatToStripX(timeline, 15.0).x).toBeCloseTo(m1Box.x + m1Box.width * 0.75, 3);

    // In Expandir linear mode, no pre-jump ever happens (strictly monotonic)
    const { linearSong } = buildLinearViewSong(song);
    const linScene = layoutSongScene(linearSong, { singleLineStrip: true });
    const linTimeline = buildLineTimeline(song, linScene.pages[0].measureBoxes, true);
    expect(beatToStripX(linTimeline, 6.0).isWaitingAtJumpTarget).toBeUndefined();
    expect(beatToStripX(linTimeline, 6.0).x).toBeGreaterThan(beatToStripX(linTimeline, 5.0).x);
  });

  it('interpolates audio sync timestamps smoothly across repeats onto timeline beats', () => {
    const song = makeRepeatSong();
    // Per-bar sync taps every 2000ms (= 120 BPM in 4/4) across the 5 played bars
    song.audio = {
      url: '',
      sourceType: 'local',
      localFileName: 'test.mp3',
      syncMap: {
        mode: 'per-bar',
        anchorUnrolledIndex: 0,
        anchorBeat: 1,
        latencyOffsetMs: 0,
        timestampsMs: [1000, 3000, 5000, 7000, 9000],
      },
    };
    const scene = layoutSongScene(song, { singleLineStrip: true });
    const timeline = buildLineTimeline(song, scene.pages[0].measureBoxes, false);

    // Before first beat -> holds at beat 0
    expect(audioTimeToTimelineBeat(song, timeline, 200)).toBe(0);
    // At t = 2000ms (halfway through bar 0: 1000..3000ms) -> beat 2.0
    expect(audioTimeToTimelineBeat(song, timeline, 2000)).toBeCloseTo(2, 1);
    // At t = 5500ms (1 beat into pass 2 bar 0: unrolled index 2 starts at beat 8) -> beat 9.0
    expect(audioTimeToTimelineBeat(song, timeline, 5500)).toBeCloseTo(9, 1);
  });

  it('calibrates AdaptiveTempoTracker over the last 4 movements and brakes gently on rewind', () => {
    const song = makeRepeatSong();
    expect(resolveInitialLineBpm(song)).toBe(120);
    expect(resolveInitialLineBpm({ ...song, meta: { ...song.meta, bpm: undefined } })).toBe(
      DEFAULT_LINE_FALLBACK_BPM,
    );

    const tracker = new AdaptiveTempoTracker(100);
    expect(tracker.getEffectiveBpm()).toBe(100);

    // Seed at t=0, beat=0
    tracker.seed(0, 0);

    // 4 forward drag intervals at 120, 140, 100, 120 BPM -> exact mean = 120 BPM
    // 1) +4 beats in 2.0s => 120 BPM
    expect(tracker.recordUserRelease(2000, 4)).toBe(120);
    // 2) +7 beats in 3.0s => 140 BPM -> avg(120, 140) = 130
    expect(tracker.recordUserRelease(5000, 11)).toBe(130);
    // 3) +5 beats in 3.0s => 100 BPM -> avg(120, 140, 100) = 120
    expect(tracker.recordUserRelease(8000, 16)).toBe(120);
    // 4) +4 beats in 2.0s => 120 BPM -> avg(120, 140, 100, 120) = 120
    expect(tracker.recordUserRelease(10000, 20)).toBe(120);
    expect(tracker.getSamples().length).toBe(4);

    // 5th movement (+8 beats in 3.0s => 160 BPM): drops 1st sample (120), averages [140, 100, 120, 160] = 130!
    expect(tracker.recordUserRelease(13000, 28)).toBe(130);
    expect(tracker.getSamples().length).toBe(4);

    // User drags backward behind previous anchor (beat 28 -> beat 24): adds gentle brake sample into window!
    const bpmAfterRewind = tracker.recordUserRelease(15000, 24);
    expect(bpmAfterRewind).toBeLessThan(130);
    expect(bpmAfterRewind).toBeGreaterThan(80);
    expect(tracker.getSamples().length).toBe(4);
  });

  it('omits duplicate section badges & text annotations on ritornello repeat passes while preserving them on post-repeat bars, Casa 2, and D.S./Coda returns', () => {
    const base = createDemoLibrary().songs[0];

    // Form:
    // m0: Segno + [A] + "Tema" + {:
    // m1: "Breque" + Casa 1 + :} + To Coda
    // m2: Casa 2 + "2a vez"
    // m3: [B] + "Ponte" + D.S. al Coda
    // m4: Coda + [C] + "Final"
    const m0 = createEmptyMeasure({ beats: 4, beatType: 4 }, { leftBarline: 'repeat-start' });
    m0.section = 'A';
    m0.navMarkers = ['segno'];
    m0.slots[0].rawText = 'C';
    m0.annotations = [{ id: 'a0', beat: 1, text: 'Tema', position: 'above' }];

    const m1 = createEmptyMeasure({ beats: 4, beatType: 4 }, { rightBarline: 'repeat-end' });
    m1.volta = 1;
    m1.navMarkers = ['to-coda'];
    m1.slots[0].rawText = 'G7';
    m1.annotations = [{ id: 'a1', beat: 1, text: 'Breque', position: 'above' }];

    const m2 = createEmptyMeasure({ beats: 4, beatType: 4 });
    m2.volta = 2;
    m2.slots[0].rawText = 'F';
    m2.annotations = [{ id: 'a2', beat: 1, text: '2a vez', position: 'above' }];

    const m3 = createEmptyMeasure({ beats: 4, beatType: 4 });
    m3.section = 'B';
    m3.navMarkers = ['ds-al-coda'];
    m3.slots[0].rawText = 'Dm7';
    m3.annotations = [{ id: 'a3', beat: 1, text: 'Ponte', position: 'above' }];

    const m4 = createEmptyMeasure({ beats: 4, beatType: 4 }, { rightBarline: 'final' });
    m4.section = 'C';
    m4.navMarkers = ['coda'];
    m4.slots[0].rawText = 'C6';
    m4.annotations = [{ id: 'a4', beat: 1, text: 'Final', position: 'above' }];

    const song: SongDocument = {
      ...base,
      id: 'song_ds_repeat_labels',
      measures: [m0, m1, m2, m3, m4],
    };

    const { linearSong, steps } = buildLinearViewSong(song);
    // Unrolled sequence:
    // 0: m0 (pass 1 of repeat)            -> KEEP [A], "Tema"
    // 1: m1 (Casa 1, pass 1)              -> KEEP "Breque"
    // 2: m0 (pass 2 of repeat)            -> OMIT [A], "Tema" (ritornello repeat!)
    // 3: m2 (Casa 2, 1st time visited)    -> KEEP "2a vez"
    // 4: m3 ([B] Ponte, D.S. al Coda)     -> KEEP [B], "Ponte"
    // 5: m0 (D.S. return, pass 1)         -> REPEAT [A], "Tema" (new D.S. cycle!)
    // 6: m1 (To Coda -> jump to m4)       -> REPEAT "Breque" (new D.S. cycle!)
    // 7: m4 (Coda [C] Final)              -> KEEP [C], "Final"
    expect(steps.map((s) => s.measureIndex)).toEqual([0, 1, 0, 2, 3, 0, 1, 4]);

    // 0: Initial [A] "Tema"
    expect(linearSong.measures[0].section).toBe('A');
    expect(linearSong.measures[0].annotations.map((a) => a.text)).toEqual(['Tema']);
    // 1: Initial Casa 1 "Breque"
    expect(linearSong.measures[1].annotations.map((a) => a.text)).toEqual(['Breque']);
    // 2: Ritornello 2nd pass -> NO duplicate [A] or "Tema", single barline
    expect(linearSong.measures[2].section).toBeUndefined();
    expect(linearSong.measures[2].annotations).toEqual([]);
    expect(linearSong.measures[2].leftBarline).toBe('single');
    // 3: Casa 2 ("2a vez") visited for the first time -> KEPT!
    expect(linearSong.measures[3].annotations.map((a) => a.text)).toEqual(['2a vez']);
    // 4: Post-repeat section [B] "Ponte" -> KEPT!
    expect(linearSong.measures[4].section).toBe('B');
    expect(linearSong.measures[4].annotations.map((a) => a.text)).toEqual(['Ponte']);
    // 5: Return via D.S. al Coda -> [A] and "Tema" REPEATED!
    expect(linearSong.measures[5].section).toBe('A');
    expect(linearSong.measures[5].annotations.map((a) => a.text)).toEqual(['Tema']);
    expect(linearSong.measures[5].leftBarline).toBe('double');
    // 6: Bar inside D.S. return -> "Breque" REPEATED!
    expect(linearSong.measures[6].annotations.map((a) => a.text)).toEqual(['Breque']);
    // 7: Coda [C] "Final" -> KEPT!
    expect(linearSong.measures[7].section).toBe('C');
    expect(linearSong.measures[7].annotations.map((a) => a.text)).toEqual(['Final']);
  });

  it('preserves one-bar (%) and two-bar (//) repeat symbols when preserveRepeatSymbols is enabled for Expandir linear', () => {
    const base = createDemoLibrary().songs[0];
    const m0 = createEmptyMeasure({ beats: 4, beatType: 4 }, { leftBarline: 'repeat-start' });
    m0.slots[0].rawText = 'Dm7';
    const m1 = createEmptyMeasure({ beats: 4, beatType: 4 }, { repeatSymbol: 'one-bar' });
    const m2 = createEmptyMeasure({ beats: 4, beatType: 4 }, { repeatSymbol: 'two-bar' });
    const m3 = createEmptyMeasure({ beats: 4, beatType: 4 }, { rightBarline: 'repeat-end' });

    const song: SongDocument = {
      ...base,
      id: 'song_keep_repeat_symbols',
      measures: [m0, m1, m2, m3],
    };

    const { linearSong } = buildLinearViewSong(song, { preserveRepeatSymbols: true });
    // Unrolled 2 passes of 4 bars = 8 bars
    expect(linearSong.measures.length).toBe(8);

    // Pass 1 preserves % and //
    expect(linearSong.measures[0].slots[0].rawText).toBe('Dm7');
    expect(linearSong.measures[1].repeatSymbol).toBe('one-bar');
    expect(linearSong.measures[2].repeatSymbol).toBe('two-bar');
    expect(linearSong.measures[3].repeatSymbol).toBeUndefined();
    expect(linearSong.measures[3].slots[0].rawText).toBe('');

    // Pass 2 also preserves % and //
    expect(linearSong.measures[4].slots[0].rawText).toBe('Dm7');
    expect(linearSong.measures[5].repeatSymbol).toBe('one-bar');
    expect(linearSong.measures[6].repeatSymbol).toBe('two-bar');
    expect(linearSong.measures[7].repeatSymbol).toBeUndefined();
    expect(linearSong.measures[7].slots[0].rawText).toBe('');
  });
});
