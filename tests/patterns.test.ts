import { describe, expect, it } from 'vitest';
import { createEmptyMeasure, makeMeasure } from '../src/core/model/defaults';
import {
  analyzePatterns,
  applyPatternSuggestion,
  autoCompactMeasures,
  buildProjectedSequence,
} from '../src/core/patterns/patternEngine';
import { unrollForm } from '../src/core/patterns/formUnroller';

const ts44 = { beats: 4, beatType: 4 };

describe('patternEngine & FormUnroller', () => {
  it('regression: F - G - A - B - F - G - A - B with trailing blank bars suggests repeat from F (index 0), never from G', () => {
    const measures = [
      makeMeasure(['F'], ts44, { leftBarline: 'double' }),
      makeMeasure(['G'], ts44),
      makeMeasure(['A'], ts44),
      makeMeasure(['B'], ts44),
      makeMeasure(['F'], ts44),
      makeMeasure(['G'], ts44),
      makeMeasure(['A'], ts44),
      makeMeasure(['B'], ts44),
      // Trailing empty placeholder bars like in a brand-new song
      createEmptyMeasure(ts44),
      createEmptyMeasure(ts44),
      createEmptyMeasure(ts44),
      createEmptyMeasure(ts44),
    ];

    const sugs = analyzePatterns(measures);
    expect(sugs.length).toBeGreaterThan(0);
    expect(sugs[0].kind).toBe('simple-repeat');
    expect(sugs[0].startIndex).toBe(0);
    expect(sugs[0].barsSaved).toBe(4);

    const compacted = applyPatternSuggestion(measures, sugs[0]);
    expect(compacted[0].slots[0].rawText).toBe('F');
    expect(compacted[0].leftBarline).toBe('repeat-start');
    expect(compacted[3].slots[0].rawText).toBe('B');
    expect(compacted[3].rightBarline).toBe('repeat-end');
  });
  it('detects and applies Volta Brackets (Casas 1, 2, 3 e 4)', () => {
    // 3 passes of 4-bar phrase sharing 3-bar prefix [C, Am, Dm] with endings [G7], [G7b9], [C6]
    const measures = [
      makeMeasure(['C'], ts44, { section: 'A' }),
      makeMeasure(['A-7'], ts44),
      makeMeasure(['D-7'], ts44),
      makeMeasure(['G7'], ts44),

      makeMeasure(['C'], ts44),
      makeMeasure(['A-7'], ts44),
      makeMeasure(['D-7'], ts44),
      makeMeasure(['G7(b9)'], ts44),

      makeMeasure(['C'], ts44),
      makeMeasure(['A-7'], ts44),
      makeMeasure(['D-7'], ts44),
      makeMeasure(['C6'], ts44),
    ];

    const suggestions = analyzePatterns(measures);
    const volta = suggestions.find((s) => s.kind === 'volta-repeat');
    expect(volta).toBeDefined();
    expect(volta?.barsSaved).toBe(6);

    const compacted = applyPatternSuggestion(measures, volta!);
    expect(compacted.length).toBe(6); // 3 prefix + casa 1 + casa 2 + casa 3
    expect(compacted[0].leftBarline).toBe('repeat-start');
    expect(compacted[3].volta).toBe(1);
    expect(compacted[3].rightBarline).toBe('repeat-end');
    expect(compacted[4].volta).toBe(2);
    expect(compacted[4].rightBarline).toBe('repeat-end');
    expect(compacted[5].volta).toBe(3);

    // Unrolling the compacted volta form must reproduce all 12 original bars in exact order!
    const unrolled = unrollForm(compacted);
    expect(unrolled.map((u) => compacted[u.measureIndex].slots[0].rawText)).toEqual([
      'C', 'A-7', 'D-7', 'G7',
      'C', 'A-7', 'D-7', 'G7(b9)',
      'C', 'A-7', 'D-7', 'C6',
    ]);
  });

  it('detects contiguous simple repeat {: :} and local % symbols', () => {
    const measures = [
      makeMeasure(['D'], ts44, { section: 'A' }),
      makeMeasure(['B7'], ts44),
      makeMeasure(['E-7'], ts44),
      makeMeasure(['E-7'], ts44),
      makeMeasure(['D'], ts44),
      makeMeasure(['B7'], ts44),
      makeMeasure(['E-7'], ts44),
      makeMeasure(['E-7'], ts44),
    ];

    const compacted = autoCompactMeasures(measures);
    expect(compacted.length).toBe(4);
    expect(compacted[0].leftBarline).toBe('repeat-start');
    expect(compacted[3].rightBarline).toBe('repeat-end');
    expect(compacted[3].repeatSymbol).toBe('one-bar');

    const unrolled = unrollForm(compacted);
    expect(unrolled.length).toBe(8);
  });

  it('detects D.C. al Coda (when returning to bar 0) and D.C./D.S. al Coda (2x) multi-cycle forms', () => {
    // A (4 bars) -> B (4 bars) -> A (4 bars) -> Coda (2 bars)
    const A = () => [
      makeMeasure(['CΔ7'], ts44),
      makeMeasure(['A-7'], ts44),
      makeMeasure(['D-7'], ts44),
      makeMeasure(['G7'], ts44),
    ];
    const B = () => [
      makeMeasure(['FΔ7'], ts44, { section: 'B' }),
      makeMeasure(['F-7'], ts44),
      makeMeasure(['E-7'], ts44),
      makeMeasure(['A7'], ts44),
    ];
    const Coda = [
      makeMeasure(['D-7'], ts44),
      makeMeasure(['C6'], ts44),
    ];

    const a1 = A();
    a1[0].section = 'A';
    const a2 = A();
    a2[0].section = 'A';

    const linear = [...a1, ...B(), ...a2, ...Coda];
    const sugs = analyzePatterns(linear);
    const dc = sugs.find((s) => s.kind === 'segno-coda');
    expect(dc).toBeDefined();

    const compacted = applyPatternSuggestion(linear, dc!);
    expect(compacted.length).toBe(10); // A(4) + B(4) + Coda(2) — saved 4 bars!
    expect(compacted[0].navMarkers).toBeUndefined(); // D.C. returns to bar 0 without redundant Segno!
    expect(compacted[3].navMarkers).toContain('to-coda');
    expect(compacted[7].navMarkers).toContain('dc-al-coda');
    expect(compacted[8].navMarkers).toContain('coda');

    // Unrolling D.C. al Coda reproduces all 14 bars in exact playback sequence!
    const unrolled = unrollForm(compacted);
    expect(unrolled.map((u) => compacted[u.measureIndex].slots[0].rawText)).toEqual(
      linear.map((m) => m.slots[0].rawText),
    );

    // Multi-cycle 2x: A -> B -> A -> B -> A -> Coda => D.C. al Coda (2x)!
    const a3 = A();
    a3[0].section = 'A';
    const multiLinear = [...a1, ...B(), ...a2, ...B(), ...a3, ...Coda];
    const multiDc = analyzePatterns(multiLinear).find((s) => s.kind === 'segno-coda');
    expect(multiDc).toBeDefined();
    expect(multiDc?.payload.kind).toBe('segno-coda');
    if (multiDc?.payload.kind === 'segno-coda') {
      expect(multiDc.payload.useDaCapo).toBe(true);
      expect(multiDc.payload.navRepeatCount).toBe(2);
    }
    const multiCompacted = applyPatternSuggestion(multiLinear, multiDc!);
    expect(multiCompacted.length).toBe(10); // A(4) + B(4) + Coda(2) — saved 12 bars!
    expect(multiCompacted[7].navRepeatCount).toBe(2);
    const multiUnrolled = unrollForm(multiCompacted);
    expect(multiUnrolled.map((u) => multiCompacted[u.measureIndex].slots[0].rawText)).toEqual(
      multiLinear.map((m) => m.slots[0].rawText),
    );
  });

  it('never crosses section markers (In, A, B) and prioritizes repeats starting right on section markers', () => {
    // [In] ends with D | G, and [A] starts with D | G | C | F repeated twice.
    // Repeat MUST start cleanly at [A] (index 4), NEVER crossing from [In] into [A]!
    const measures = [
      makeMeasure(['E-7'], ts44, { section: 'In' }),
      makeMeasure(['A7'], ts44),
      makeMeasure(['D'], ts44),
      makeMeasure(['G'], ts44),

      makeMeasure(['D'], ts44, { section: 'A' }),
      makeMeasure(['G'], ts44),
      makeMeasure(['C'], ts44),
      makeMeasure(['F'], ts44),

      makeMeasure(['D'], ts44),
      makeMeasure(['G'], ts44),
      makeMeasure(['C'], ts44),
      makeMeasure(['F'], ts44),
    ];

    const sugs = analyzePatterns(measures);
    const rep = sugs.find((s) => s.kind === 'simple-repeat');
    expect(rep).toBeDefined();
    expect(rep?.startIndex).toBe(4); // starts right on [A]!
    expect(rep?.endIndex).toBe(11);

    // Identical [In] and [A] sections must NOT be merged into one repeat crossing [A]!
    const diffSections = [
      makeMeasure(['C'], ts44, { section: 'In' }),
      makeMeasure(['A-7'], ts44),
      makeMeasure(['D-7'], ts44),
      makeMeasure(['G7'], ts44),
      makeMeasure(['C'], ts44, { section: 'A' }),
      makeMeasure(['A-7'], ts44),
      makeMeasure(['D-7'], ts44),
      makeMeasure(['G7'], ts44),
    ];
    const merged = analyzePatterns(diffSections).find((s) => s.kind === 'simple-repeat');
    expect(merged).toBeUndefined();
  });

  it('aligns Segno (𝄋) and To Coda (⊕) cleanly to section markers without crossing [In] -> [A] -> [B]', () => {
    const intro = [
      makeMeasure(['D-7'], ts44, { section: 'In' }),
      makeMeasure(['G7'], ts44),
      makeMeasure(['CΔ7'], ts44),
      makeMeasure(['A-7'], ts44),
    ];
    const secA = (withLabel: boolean) => [
      makeMeasure(['CΔ7'], ts44, withLabel ? { section: 'A' } : {}),
      makeMeasure(['A-7'], ts44),
      makeMeasure(['D-7'], ts44),
      makeMeasure(['G7'], ts44),
    ];
    const secB = [
      makeMeasure(['FΔ7'], ts44, { section: 'B' }),
      makeMeasure(['F-7'], ts44),
      makeMeasure(['E-7'], ts44),
      makeMeasure(['A7'], ts44),
    ];
    const coda = [makeMeasure(['D-7'], ts44), makeMeasure(['C6'], ts44)];

    const linear = [...intro, ...secA(true), ...secB, ...secA(true), ...coda];
    const ds = analyzePatterns(linear).find((s) => s.kind === 'segno-coda');
    expect(ds).toBeDefined();
    expect(ds?.payload.kind).toBe('segno-coda');
    if (ds?.payload.kind === 'segno-coda') {
      expect(ds.payload.segnoIndex).toBe(4); // right on [A], never inside [In]!
      expect(ds.payload.toCodaIndex).toBe(7); // ends cleanly right before [B]!
    }
  });

  it('detects full multi-section form repeated 3x (e.g. O Amanhã: In -> A B C x3) as D.S. (2x) and unrolls identically', () => {
    const intro = [
      makeMeasure(['G7'], ts44, { section: 'In' }),
      makeMeasure(['C'], ts44),
      makeMeasure(['G7'], ts44),
      makeMeasure(['C'], ts44),
    ];
    const makeABC = (labeled: boolean) => [
      makeMeasure(['C'], ts44, labeled ? { section: 'A' } : {}),
      makeMeasure(['A7'], ts44),
      makeMeasure(['D-7'], ts44),
      makeMeasure(['G7'], ts44),
      makeMeasure(['E-7'], ts44, labeled ? { section: 'B' } : {}),
      makeMeasure(['A7'], ts44),
      makeMeasure(['D-7'], ts44),
      makeMeasure(['G7'], ts44),
      makeMeasure(['F'], ts44, labeled ? { section: 'C' } : {}),
      makeMeasure(['F-'], ts44),
      makeMeasure(['C'], ts44),
      makeMeasure(['G7'], ts44),
    ];

    // Repeat A B C 3x after Intro (total = 4 + 36 = 40 bars)
    const linear = [...intro, ...makeABC(true), ...makeABC(true), ...makeABC(false)];
    const sugs = analyzePatterns(linear);
    const ds = sugs.find((s) => s.kind === 'segno-coda');
    expect(ds).toBeDefined();
    expect(ds?.payload.kind).toBe('segno-coda');
    if (ds?.payload.kind === 'segno-coda') {
      expect(ds.payload.isPlainJump).toBe(true);
      expect(ds.payload.useDaCapo).toBe(false);
      expect(ds.payload.segnoIndex).toBe(4); // right on [A]!
      expect(ds.payload.dsIndex).toBe(15); // end of [C]!
      expect(ds.payload.navRepeatCount).toBe(2); // D.S. (2x)!
    }

    const compacted = applyPatternSuggestion(linear, ds!);
    expect(compacted.length).toBe(16); // In(4) + A(4) + B(4) + C(4) — saved 24 bars!
    expect(compacted[4].navMarkers).toContain('segno');
    expect(compacted[15].navMarkers).toContain('ds');
    expect(compacted[15].navRepeatCount).toBe(2);

    // Unrolling reproduces all 40 bars in exact order (keeps Audio Sync 100% locked!)
    const unrolled = unrollForm(compacted);
    expect(unrolled.length).toBe(40);
    expect(unrolled.map((u) => compacted[u.measureIndex].slots[0].rawText)).toEqual(
      linear.map((m) => m.slots[0].rawText),
    );
  });

  it('prefers an 8-bar simple repeat over a 4-bar 4-house volta when an 8-bar section repeats 2x (Arruda de Guiné)', () => {
    const eightBarPhrase = () => [
      makeMeasure(['D-'], ts44),
      makeMeasure(['G7'], ts44),
      makeMeasure(['C'], ts44),
      makeMeasure(['A7'], ts44),
      makeMeasure(['D-'], ts44),
      makeMeasure(['G7'], ts44),
      makeMeasure(['C'], ts44),
      makeMeasure(['C#o'], ts44),
    ];

    const linear = [...eightBarPhrase(), ...eightBarPhrase()];
    const sugs = analyzePatterns(linear);

    // Must suggest the simpler 8-bar simple repeat (zero voltas), NOT a 4-bar 4-house volta (1, 2, 3, 4)!
    expect(sugs.length).toBeGreaterThan(0);
    expect(sugs[0].kind).toBe('simple-repeat');
    expect(sugs[0].payload).toMatchObject({
      kind: 'simple-repeat',
      blockStart: 0,
      blockLen: 8,
      repeatCount: 2,
    });
    expect(sugs.some((s) => s.kind === 'volta-repeat')).toBe(false);

    const compacted = autoCompactMeasures(linear);
    expect(compacted.length).toBe(8);
    expect(compacted[0].leftBarline).toBe('repeat-start');
    expect(compacted[7].rightBarline).toBe('repeat-end');
    expect(compacted.every((m) => m.volta === undefined)).toBe(true);
    expect(unrollForm(compacted).length).toBe(16);
  });

  it('rejects D.S./D.C. suggestions that would destroy the real played form (e.g. {: A :} B C A B Coda) and handles trailing empty bars in D.C. al Fine', () => {
    // 1. {: A(4) :} B(4) C(4) A(4) B(4) Coda(4) -> played sequence is 28 bars (A, A, B, C, A, B, Coda).
    // A naive D.C. al Coda with To Coda at end of B would re-trigger {: A :} on the return (32 bars!),
    // destroying the form and shifting B and Coda out of sync with the MP3!
    const brokenCandidateSong = [
      makeMeasure(['C'], ts44, { section: 'A', leftBarline: 'repeat-start' }),
      makeMeasure(['Am7'], ts44),
      makeMeasure(['Dm7'], ts44),
      makeMeasure(['G7'], ts44, { rightBarline: 'repeat-end' }),
      makeMeasure(['F'], ts44, { section: 'B' }),
      makeMeasure(['Fm6'], ts44),
      makeMeasure(['Em7'], ts44),
      makeMeasure(['A7'], ts44),
      makeMeasure(['Dm7'], ts44, { section: 'C' }),
      makeMeasure(['G7'], ts44),
      makeMeasure(['C7M'], ts44),
      makeMeasure(['E7'], ts44),
      makeMeasure(['C'], ts44, { section: 'A' }),
      makeMeasure(['Am7'], ts44),
      makeMeasure(['Dm7'], ts44),
      makeMeasure(['G7'], ts44),
      makeMeasure(['F'], ts44, { section: 'B' }),
      makeMeasure(['Fm6'], ts44),
      makeMeasure(['Em7'], ts44),
      makeMeasure(['A7'], ts44),
      makeMeasure(['C6'], ts44, { section: 'D' }),
      makeMeasure(['F7M'], ts44),
      makeMeasure(['G7'], ts44),
      makeMeasure(['C7M'], ts44),
    ];

    const beforeProj = buildProjectedSequence(brokenCandidateSong);
    expect(beforeProj.length).toBe(28);

    const sugs = analyzePatterns(brokenCandidateSong);
    // Must NOT suggest the form-breaking D.C. al Coda (s1=0 -> 32 bars != 28 bars)!
    expect(
      sugs.some(
        (s) => s.payload.kind === 'segno-coda' && s.payload.useDaCapo === true,
      ),
    ).toBe(false);
    // Every suggestion that IS returned must preserve the exact 28-bar projected timeline bar-for-bar
    for (const s of sugs) {
      const afterProj = buildProjectedSequence(applyPatternSuggestion(brokenCandidateSong, s));
      expect(afterProj).toEqual(beforeProj);
    }

    // 2. A(4) B(4) A(4) + 4 trailing empty placeholder bars -> MUST produce valid D.C. al Fine (NOT broken D.C. al Coda into empty bars!)
    const abaWithEmptyTail = [
      makeMeasure(['C'], ts44, { section: 'A' }),
      makeMeasure(['Am7'], ts44),
      makeMeasure(['Dm7'], ts44),
      makeMeasure(['G7'], ts44),
      makeMeasure(['F'], ts44, { section: 'B' }),
      makeMeasure(['Fm6'], ts44),
      makeMeasure(['Em7'], ts44),
      makeMeasure(['A7'], ts44),
      makeMeasure(['C'], ts44, { section: 'A' }),
      makeMeasure(['Am7'], ts44),
      makeMeasure(['Dm7'], ts44),
      makeMeasure(['G7'], ts44),
      createEmptyMeasure(ts44),
      createEmptyMeasure(ts44),
      createEmptyMeasure(ts44),
      createEmptyMeasure(ts44),
    ];

    const dcFineBefore = buildProjectedSequence(abaWithEmptyTail);
    expect(dcFineBefore.length).toBe(12);

    const dcFineSug = analyzePatterns(abaWithEmptyTail).find((s) => s.kind === 'segno-coda');
    expect(dcFineSug).toBeTruthy();
    expect(dcFineSug?.title).toContain('D.C. al Fine');

    const compactedFine = applyPatternSuggestion(abaWithEmptyTail, dcFineSug!);
    expect(compactedFine[3].navMarkers).toContain('fine');
    expect(compactedFine[7].navMarkers).toContain('dc-al-fine');
    // Projected sequence (and MP3 syncMap bar alignment) is 100% identical!
    expect(buildProjectedSequence(compactedFine)).toEqual(dcFineBefore);
  });

  it('places Segno on first [A] and D.S. at end of penúltima linha in Malandro é Malandro (never inside {: :})', () => {
    const ts24 = { beats: 2, beatType: 4 };
    const intro = [
      makeMeasure(['D-'], ts24, { leftBarline: 'repeat-start' }),
      makeMeasure(['G7'], ts24),
      makeMeasure(['E-'], ts24, { volta: 1 }),
      makeMeasure(['A-'], ts24, { rightBarline: 'repeat-end' }),
      makeMeasure(['C'], ts24, { volta: 2 }),
      makeMeasure(['A-'], ts24),
    ];
    const secA = (repeatCount?: number) => [
      makeMeasure(['D-'], ts24, { section: 'A', leftBarline: 'repeat-start' }),
      makeMeasure(['G7'], ts24),
      makeMeasure(['C'], ts24),
      makeMeasure(['A-'], ts24, { rightBarline: 'repeat-end', repeatCount }),
    ];
    const secB = (repeatCount?: number) => [
      makeMeasure(['D-'], ts24, { section: 'B', leftBarline: 'repeat-start' }),
      makeMeasure(['G7'], ts24),
      makeMeasure(['C', 'Bb7'], ts24),
      makeMeasure(['A7'], ts24, { rightBarline: 'repeat-end', repeatCount }),
      makeMeasure(['D-'], ts24),
      makeMeasure(['G7'], ts24),
      makeMeasure(['C'], ts24),
      makeMeasure(['A-'], ts24),
    ];

    // Exact structure from "Malandro é malandro":
    // Intro(6) + [A(2x) + B(2x) + A(2x) + B(3x)] + [A(2x) + B(2x) + A(2x) + B(3x)] + A(4x)
    const malandro = [
      ...intro,
      ...secA(),
      ...secB(),
      ...secA(),
      ...secB(3),
      ...secA(),
      ...secB(),
      ...secA(),
      ...secB(3),
      ...secA(4),
    ];

    const beforeProj = buildProjectedSequence(malandro);
    const ds = analyzePatterns(malandro).find((s) => s.kind === 'segno-coda');
    expect(ds).toBeTruthy();
    expect(ds?.payload.kind).toBe('segno-coda');
    if (ds?.payload.kind === 'segno-coda') {
      expect(ds.payload.segnoIndex).toBe(6); // right on first [A], NEVER inside {: :}!
      expect(ds.payload.dsIndex).toBe(29); // end of second [B] (3x)
      expect(ds.payload.isPlainJump).toBe(true);
      expect(ds.barsSaved).toBe(24);
    }

    const compacted = applyPatternSuggestion(malandro, ds!);
    expect(compacted[6].navMarkers).toContain('segno');
    expect(compacted[29].navMarkers).toContain('ds');
    // Final [A] (4x) stays intact right after the D.S.!
    expect(compacted[compacted.length - 1].repeatCount).toBe(4);
    // Exact 100% playback / MP3-sync equivalence!
    expect(buildProjectedSequence(compacted)).toEqual(beforeProj);
  });

  it('unrolls grouped voltas (1. 2. 3. -> 4., and 5./6.) accurately', () => {
    const ts44 = { beats: 4, beatType: 4 };
    const measures = [
      makeMeasure(['C'], ts44, { leftBarline: 'repeat-start' }),
      makeMeasure(['Dm7'], ts44, { volta: 1, voltas: [1, 2, 3], rightBarline: 'repeat-end' }),
      makeMeasure(['G7'], ts44, { volta: 4 }),
      makeMeasure(['C6'], ts44),
    ];

    const steps = unrollForm(measures);
    // Passes 1, 2, 3 play [0, 1]; pass 4 plays [0, 2, 3]
    expect(steps.map((s) => s.measureIndex)).toEqual([0, 1, 0, 1, 0, 1, 0, 2, 3]);

    // Also supports 5 and 6 grouped endings
    const sixPass = [
      makeMeasure(['Am7'], ts44, { leftBarline: 'repeat-start' }),
      makeMeasure(['D7'], ts44, { volta: 1, voltas: [1, 2, 3, 4, 5], rightBarline: 'repeat-end' }),
      makeMeasure(['G6'], ts44, { volta: 6 }),
    ];
    expect(unrollForm(sixPass).map((s) => s.measureIndex)).toEqual([
      0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 2,
    ]);
  });

  it('plays Casa 2/3/4 cleanly when the volta measure ALSO has leftBarline repeat-start', () => {
    const ts44 = { beats: 4, beatType: 4 };
    const measures = [
      makeMeasure(['C'], ts44, { leftBarline: 'repeat-start' }),
      makeMeasure(['F'], ts44, { volta: 1, rightBarline: 'repeat-end' }),
      makeMeasure(['G7'], ts44, { volta: 2, leftBarline: 'repeat-start' }),
      makeMeasure(['C7'], ts44, { rightBarline: 'repeat-end' }),
      makeMeasure(['Am7'], ts44),
    ];

    const steps = unrollForm(measures);
    // Pass 1: 0, 1 -> repeat back to 0
    // Pass 2: 0, skip 1, enter Casa 2 (2) which starts an inner repeat [2, 3] x2, then 4!
    expect(steps.map((s) => s.measureIndex)).toEqual([0, 1, 0, 2, 3, 2, 3, 4]);
  });
});
