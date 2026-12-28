import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { createDemoLibrary, makeMeasure } from '../src/core/model/defaults';
import { autoCompactMeasures } from '../src/core/patterns/patternEngine';
import { computeTrimmedPageHeight, layoutSongScene } from '../src/core/render/layoutEngine';
import { PAGE_HEIGHT, PAGE_WIDTH } from '../src/core/render/sceneTypes';
import {
  exportSongsToPdfBytes,
  sanitizeExportFilename,
  type FontBytesMap,
} from '../src/core/pdf/pdfExporter';

function loadLocalFontBytes(): FontBytesMap {
  const dir = path.resolve(process.cwd(), 'public/fonts');
  return {
    chordBold: new Uint8Array(fs.readFileSync(path.join(dir, 'BarlowCondensed-Bold.ttf'))),
    chordSemiBold: new Uint8Array(fs.readFileSync(path.join(dir, 'BarlowCondensed-SemiBold.ttf'))),
    chordMedium: new Uint8Array(fs.readFileSync(path.join(dir, 'BarlowCondensed-Medium.ttf'))),
    uiRegular: new Uint8Array(fs.readFileSync(path.join(dir, 'Barlow-Regular.ttf'))),
    uiMedium: new Uint8Array(fs.readFileSync(path.join(dir, 'Barlow-Medium.ttf'))),
    uiSemiBold: new Uint8Array(fs.readFileSync(path.join(dir, 'Barlow-SemiBold.ttf'))),
  };
}

describe('Unified RenderScene & 1:1 Vector PDF Parity', () => {
  it('generates deterministic 9:16 RenderScene and identical embedded-font PDF for single song & setlist', async () => {
    const { songs } = createDemoLibrary();
    const oMarSerenou = songs[0];

    const scene = layoutSongScene(oMarSerenou);
    expect(scene.width).toBe(PAGE_WIDTH);
    expect(scene.height).toBe(PAGE_HEIGHT);
    expect(scene.width / scene.height).toBeCloseTo(9 / 16, 6);
    expect(scene.pages.length).toBe(1);
    expect(scene.pages[0].measureBoxes.length).toBe(oMarSerenou.measures.length);

    // Verify taller measures (barHeight >= 40) and row spacing above (↓ / ↓↓ / ↓↓↓)
    const row0Y = scene.pages[0].measureBoxes[0].y;
    const row1Y = scene.pages[0].measureBoxes[4].y;
    expect(scene.pages[0].measureBoxes[0].height).toBeGreaterThanOrEqual(40);
    const spacedSong = {
      ...oMarSerenou,
      measures: oMarSerenou.measures.map((m, idx) => (idx === 4 ? { ...m, spaceAbove: 2 as const } : m)),
    };
    const spacedScene = layoutSongScene(spacedSong);
    expect(spacedScene.pages[0].measureBoxes[4].y - spacedScene.pages[0].measureBoxes[0].y).toBeGreaterThan(
      row1Y - row0Y + 30,
    );

    // Every primitive must remain cleanly inside the page bounds
    for (const mbox of scene.pages[0].measureBoxes) {
      expect(mbox.x).toBeGreaterThan(0);
      expect(mbox.x + mbox.width).toBeLessThan(PAGE_WIDTH);
      expect(mbox.y + mbox.height).toBeLessThan(PAGE_HEIGHT);
    }

    const fonts = loadLocalFontBytes();
    const singlePdf = await exportSongsToPdfBytes([oMarSerenou], fonts);
    const headerStr = new TextDecoder().decode(singlePdf.slice(0, 8));
    expect(headerStr.startsWith('%PDF-')).toBe(true);

    const parsedPdf = await PDFDocument.load(singlePdf);
    expect(parsedPdf.getPageCount()).toBe(1);
    const { width, height } = parsedPdf.getPage(0).getSize();
    const expectedTrimmedHeight = computeTrimmedPageHeight(scene.pages[0], scene.pages.length);
    expect(width).toBeCloseTo(PAGE_WIDTH, 1);
    expect(height).toBeCloseTo(expectedTrimmedHeight, 1);
    expect(height).toBeLessThan(PAGE_HEIGHT);

    // Export full multi-song setlist songbook PDF (including auto-compacted Volta Casas 1 & 2 AND Stacked Complex Chords + Custom Widths!)
    const compactedDemo = {
      ...songs[1],
      meta: { ...songs[1].meta, title: 'Rascunho Enxugado (Casas 1 e 2)' },
      measures: autoCompactMeasures(songs[1].measures),
    };
    const ts44 = { beats: 4, beatType: 4 };
    const stackedShowcase = {
      ...songs[2],
      meta: { ...songs[2].meta, title: 'Acordes Empilhados & Larguras', genre: 'Jazz / MPB' },
      measures: [
        makeMeasure(['Dbsus7(#11)/Ab'], ts44, { section: 'A', leftBarline: 'repeat-start', widthScale: 1.25 }),
        makeMeasure(['Cmaj7(#11)/G', '', 'G7(b9/13)'], ts44, { widthScale: 1.35 }),
        makeMeasure(['A7sus/E'], ts44, { widthScale: 0.7 }),
        makeMeasure(['F#m7(b5)/E'], ts44, { rightBarline: 'repeat-end', widthScale: 0.7 }),
        makeMeasure(['CΔ7', '', 'w/B'], ts44, { leftBarline: 'double', timeSignature: { beats: 3, beatType: 4 } }),
        makeMeasure(['A-7', '', 'w/G'], ts44),
        makeMeasure(['Bb7(b9/#11)/D'], ts44, { timeSignature: { beats: 2, beatType: 4 } }),
        makeMeasure(['N.C.'], ts44, { rightBarline: 'final', annotations: [{ id: 'a1', text: 'breque', position: 'below' }] }),
      ],
    };
    const songbookPdf = await exportSongsToPdfBytes([songs[0], compactedDemo, stackedShowcase], fonts);
    const parsedBook = await PDFDocument.load(songbookPdf);
    expect(parsedBook.getPageCount()).toBe(3);

    // Optional preview dump when CIFRA_WRITE_PREVIEW_DIR is set
    if (process.env.CIFRA_WRITE_PREVIEW_DIR) {
      fs.mkdirSync(process.env.CIFRA_WRITE_PREVIEW_DIR, { recursive: true });
      fs.writeFileSync(path.join(process.env.CIFRA_WRITE_PREVIEW_DIR, 'o_mar_serenou.pdf'), singlePdf);
      fs.writeFileSync(path.join(process.env.CIFRA_WRITE_PREVIEW_DIR, 'songbook.pdf'), songbookPdf);
    }
  });

  it('keeps above-staff text annotations aligned on the same baseline and shifted right past section/volta/nav symbols', () => {
    const { songs } = createDemoLibrary();
    const ts44 = { beats: 4, beatType: 4 };
    const testSong = {
      ...songs[0],
      meta: { ...songs[0].meta, timeSignature: ts44, barsPerSystem: 4 },
      measures: [
        makeMeasure(['D'], ts44, {
          section: 'A',
          leftBarline: 'double',
          annotations: [{ id: 't1', text: 'A cigana leu', position: 'above', beat: 1 }],
        }),
        makeMeasure(['A7'], ts44, {
          annotations: [{ id: 't2', text: 'na mão', position: 'above', beat: 1 }],
        }),
      ],
    };

    const scene = layoutSongScene(testSong);
    const prims = scene.pages[0].primitives;
    const t1 = prims.find((p) => p.type === 'text' && p.text === 'A cigana leu');
    const t2 = prims.find((p) => p.type === 'text' && p.text === 'na mão');
    expect(t1?.type).toBe('text');
    expect(t2?.type).toBe('text');
    if (t1?.type === 'text' && t2?.type === 'text') {
      // Exact same horizontal baseline (y), positioned close above barTopY!
      expect(t1.y).toBe(t2.y);
      const m0 = scene.pages[0].measureBoxes[0];
      expect(t1.y).toBeGreaterThan(m0.y - 4.5);
      expect(t1.y).toBeLessThan(m0.y);
      // t1 is shifted right past the [A] badge (which ends at barX + 13.5)!
      expect(t1.x).toBeGreaterThan(m0.x + 15);
    }
  });

  it('interrupts volta bracket horizontal lines cleanly around colliding symbols and above-staff text', () => {
    const { songs } = createDemoLibrary();
    const ts44 = { beats: 4, beatType: 4 };
    const testSong = {
      ...songs[0],
      meta: { ...songs[0].meta, timeSignature: ts44, barsPerSystem: 4 },
      measures: [
        makeMeasure(['Am7'], ts44, {
          volta: 1,
          navMarkers: ['to-coda'],
          annotations: [{ id: 'a_volta', text: 'Break forte', position: 'above', beat: 3 }],
        }),
        makeMeasure(['D7'], ts44, {
          volta: 1,
        }),
      ],
    };

    const scene = layoutSongScene(testSong);
    const prims = scene.pages[0].primitives;
    const m0 = scene.pages[0].measureBoxes[0];
    const m1 = scene.pages[0].measureBoxes[1];

    // Identify horizontal volta bracket line(s) sitting above m0..m1 (barTopY - 14.5)
    const voltaY = m0.y - 14.5;
    const horizVoltaSegments = prims.filter(
      (p): p is Extract<typeof p, { type: 'line' }> =>
        p.type === 'line' &&
        Math.abs(p.y1 - voltaY) < 0.5 &&
        Math.abs(p.y2 - voltaY) < 0.5 &&
        p.x1 >= m0.x - 1 &&
        p.x2 <= m1.x + m1.width + 1,
    );

    // Must be split into multiple segments around the 'To Coda' + annotation obstacles rather than one unbroken span
    expect(horizVoltaSegments.length).toBeGreaterThanOrEqual(2);
    const unbrokenSpan = horizVoltaSegments.find(
      (l) => l.x1 <= m0.x + 15 && l.x2 >= m1.x + m1.width - 1,
    );
    expect(unbrokenSpan).toBeUndefined();

    // Must also emit white background halo rects behind colliding symbols/text
    const haloRects = prims.filter((p) => p.type === 'rect' && p.fill === '#ffffff');
    expect(haloRects.length).toBeGreaterThan(0);
  });

  it('uses compact margins, larger annotation font (13.5pt), pushes right-overflowing text flush to row barline, and strips diacritics cleanly in PDF filenames', () => {
    const { songs } = createDemoLibrary();
    const ts44 = { beats: 4, beatType: 4 };
    const testSong = {
      ...songs[0],
      meta: { ...songs[0].meta, title: 'O Amanhã — São João', timeSignature: ts44, barsPerSystem: 4 },
      measures: [
        makeMeasure(['C'], ts44),
        makeMeasure(['Am'], ts44),
        makeMeasure(['F'], ts44),
        makeMeasure(['G7'], ts44, {
          annotations: [{ id: 'end_txt', text: 'Ritardando até o final', position: 'above', beat: 2 }],
        }),
      ],
    };

    const scene = layoutSongScene(testSong);
    const prims = scene.pages[0].primitives;
    const m0 = scene.pages[0].measureBoxes[0];
    const m3 = scene.pages[0].measureBoxes[3];
    const rowRightX = m3.x + m3.width;

    // Smaller page margins & wider system grid
    expect(m0.x).toBeLessThan(45);
    expect(rowRightX - m0.x).toBeGreaterThan(520);

    // Larger text font and pushed left so the end of the last word aligns flush with rowRightX
    const endTxt = prims.find((p) => p.type === 'text' && p.text === 'Ritardando até o final');
    expect(endTxt?.type).toBe('text');
    if (endTxt?.type === 'text') {
      expect(endTxt.fontSize).toBeGreaterThanOrEqual(13.5);
      expect(endTxt.align).toBe('right');
      expect(endTxt.x).toBeCloseTo(rowRightX, 2);
    }

    // Export filenames preserve base Latin letters without accents instead of deleting characters
    expect(sanitizeExportFilename('Amanhã')).toBe('Amanha');
    expect(sanitizeExportFilename('Águas de Março')).toBe('Aguas de Marco');
    expect(sanitizeExportFilename('São João')).toBe('Sao Joao');
  });

  it('squeezes narrow 2-chord measures horizontally (scaleX) while keeping full chord vertical height in SVG and PDF', async () => {
    const { songs } = createDemoLibrary();
    const ts24 = { beats: 2, beatType: 4 };
    const narrowSamba = {
      ...songs[0],
      meta: { ...songs[0].meta, timeSignature: ts24, barsPerSystem: 8 },
      measures: [
        makeMeasure(['Am7(b5)', 'D7(b9)'], ts24),
        makeMeasure(['Gm7'], ts24),
      ],
    };

    const scene = layoutSongScene(narrowSamba);
    const prims = scene.pages[0].primitives;
    const m0 = scene.pages[0].measureBoxes[0];

    const squeezedGroups = prims.filter(
      (p): p is Extract<typeof p, { type: 'scaleX' }> => p.type === 'scaleX',
    );
    expect(squeezedGroups.length).toBeGreaterThanOrEqual(2);
    for (const g of squeezedGroups) {
      expect(g.scaleX).toBeGreaterThanOrEqual(0.4);
      expect(g.scaleX).toBeLessThan(1);
      const rootTxt = g.children.find((c) => c.type === 'text');
      expect(rootTxt?.type).toBe('text');
      if (rootTxt?.type === 'text') {
        // Keeps full chord vertical height (~90% of barHeight) even when squeezed into 1 beat!
        expect(rootTxt.fontSize).toBeGreaterThanOrEqual(m0.height * 0.85);
      }
    }

    // Export vector PDF with compressed chords seamlessly
    const fonts = loadLocalFontBytes();
    const pdfBytes = await exportSongsToPdfBytes([narrowSamba], fonts);
    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('renders tablature rhythmic notation with top beams when above and inverted bottom beams when below, and exports to PDF', async () => {
    const { songs } = createDemoLibrary();
    const ts24 = { beats: 2, beatType: 4 };
    const rhythmSong = {
      ...songs[0],
      meta: { ...songs[0].meta, timeSignature: ts24 },
      measures: [
        makeMeasure(['A7'], ts24, {
          rhythmAnnotations: [
            {
              id: 'rhy_above',
              position: 'above',
              events: [
                { id: 'e1', duration: 'sixteenth' },
                { id: 'e2', duration: 'sixteenth' },
                { id: 'e3', duration: 'sixteenth' },
                { id: 'e4', duration: 'sixteenth' },
                { id: 'e5', duration: 'quarter', isRest: true },
              ],
            },
          ],
        }),
        makeMeasure(['E7'], ts24, {
          rhythmAnnotations: [
            {
              id: 'rhy_below',
              position: 'below',
              events: [
                { id: 'e6', duration: 'eighth' },
                { id: 'e7', duration: 'eighth' },
                { id: 'e8', duration: 'sixteenth' },
                { id: 'e9', duration: 'sixteenth' },
              ],
            },
          ],
        }),
      ],
    };

    const scene = layoutSongScene(rhythmSong);
    const m0 = scene.pages[0].measureBoxes[0];
    const m1 = scene.pages[0].measureBoxes[1];
    expect(m0.rhythmBoxes?.length).toBe(1);
    expect(m1.rhythmBoxes?.length).toBe(1);

    const boxAbove = m0.rhythmBoxes![0];
    const boxBelow = m1.rhythmBoxes![0];
    expect(boxAbove.y + boxAbove.height).toBeLessThanOrEqual(m0.y + 2);
    expect(boxBelow.y).toBeGreaterThanOrEqual(m1.y + m1.height - 2);

    // Verify beam lines are near the top of boxAbove and near the bottom of boxBelow (inverted!)
    const prims = scene.pages[0].primitives;
    const beamLinesAbove = prims.filter(
      (p): p is Extract<typeof p, { type: 'line' }> =>
        p.type === 'line' &&
        p.strokeWidth >= 1.8 &&
        Math.abs(p.y1 - p.y2) < 0.01 &&
        p.x1 >= boxAbove.x &&
        p.x2 <= boxAbove.x + boxAbove.width &&
        p.y1 >= boxAbove.y &&
        p.y1 <= boxAbove.y + boxAbove.height,
    );
    const beamLinesBelow = prims.filter(
      (p): p is Extract<typeof p, { type: 'line' }> =>
        p.type === 'line' &&
        p.strokeWidth >= 1.8 &&
        Math.abs(p.y1 - p.y2) < 0.01 &&
        p.x1 >= boxBelow.x &&
        p.x2 <= boxBelow.x + boxBelow.width &&
        p.y1 >= boxBelow.y &&
        p.y1 <= boxBelow.y + boxBelow.height,
    );
    expect(beamLinesAbove.length).toBeGreaterThanOrEqual(2);
    expect(beamLinesBelow.length).toBeGreaterThanOrEqual(2);
    const aboveMidY = boxAbove.y + boxAbove.height / 2;
    const belowMidY = boxBelow.y + boxBelow.height / 2;
    expect(beamLinesAbove[0].y1).toBeLessThan(aboveMidY); // beams on TOP
    expect(beamLinesBelow[0].y1).toBeGreaterThan(belowMidY); // beams on BOTTOM (inverted!)

    const fonts = loadLocalFontBytes();
    const pdfBytes = await exportSongsToPdfBytes([rhythmSong], fonts);
    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('renders slash-only bass chords (W/D) with invisible root spacer and smaller subscripted /D matching E-/D', () => {
    const { songs } = createDemoLibrary();
    const ts24 = { beats: 2, beatType: 4 };
    const slashSong = {
      ...songs[0],
      meta: { ...songs[0].meta, title: 'Teste Baixo', timeSignature: ts24, barsPerSystem: 4 },
      measures: [
        makeMeasure(['E-', 'W/D'], ts24),
        makeMeasure(['E-', 'E-/D'], ts24),
      ],
    };

    const scene = layoutSongScene(slashSong);
    const flatPrims = scene.pages[0].primitives.flatMap((p) =>
      p.type === 'scaleX' ? p.children : [p],
    );
    const m0 = scene.pages[0].measureBoxes[0];
    const m0Slot1 = m0.slots[1];

    // Find 'E' root of bar 0 beat 1 and 'D' bass of bar 0 beat 2 (W/D)
    const bar0Texts = flatPrims.filter(
      (p): p is Extract<typeof p, { type: 'text' }> =>
        p.type === 'text' && p.x >= m0.x && p.x <= m0.x + m0.width && p.y >= m0.y && p.y <= m0.y + m0.height + 8,
    );
    const rootE = bar0Texts.find((t) => t.text === 'E');
    const bassD = bar0Texts.find((t) => t.text === 'D');
    expect(rootE).toBeTruthy();
    expect(bassD).toBeTruthy();

    // 1. /D in W/D uses smaller subscripted font size (~56% of root) & lowered baseline below E
    expect(bassD!.fontSize).toBeLessThan(rootE!.fontSize * 0.65);
    expect(bassD!.y).toBeGreaterThan(rootE!.y);

    // 2. Invisible "W" reserves clear horizontal root width before the slash inside beat 2's slot
    const slashLine = flatPrims.find(
      (p): p is Extract<typeof p, { type: 'line' }> =>
        p.type === 'line' &&
        p.x1 >= m0Slot1.x &&
        p.x1 <= m0.x + m0.width &&
        p.x2 > p.x1 &&
        p.y1 > p.y2,
    );
    expect(slashLine).toBeTruthy();
    expect(slashLine!.x1 - m0Slot1.x).toBeGreaterThanOrEqual(8);
  });

  it('connects cross-barline rhythmic ties all the way to the first figure of the next measure', () => {
    const { songs } = createDemoLibrary();
    const ts24 = { beats: 2, beatType: 4 };
    const tieSong = {
      ...songs[0],
      meta: { ...songs[0].meta, timeSignature: ts24, barsPerSystem: 4 },
      measures: [
        makeMeasure(['A7'], ts24, {
          rhythmAnnotations: [
            {
              id: 'r1',
              position: 'above',
              events: [
                { id: 'e1', duration: 'eighth' },
                { id: 'e2', duration: 'eighth' },
                { id: 'e3', duration: 'sixteenth' },
                { id: 'e4', duration: 'eighth' },
                { id: 'e5', duration: 'sixteenth', tieToNext: true },
              ],
            },
          ],
        }),
        makeMeasure(['D7'], ts24, {
          rhythmAnnotations: [
            {
              id: 'r2',
              position: 'above',
              events: [{ id: 'e6', duration: 'quarter' }],
            },
          ],
        }),
      ],
    };

    const scene = layoutSongScene(tieSong);
    const m0 = scene.pages[0].measureBoxes[0];
    const m1 = scene.pages[0].measureBoxes[1];
    const barlineX = m0.x + m0.width;

    // Find the tie quadratic arc path ("M x1 y1 Q mx cy x2 y2") crossing the barline between m0 and m1
    const tieArcs = scene.pages[0].primitives
      .filter((p): p is Extract<typeof p, { type: 'path' }> => p.type === 'path' && p.d.includes(' Q '))
      .map((p) => {
        const match = p.d.match(/^M ([\d.-]+) ([\d.-]+) Q ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+)$/);
        return match
          ? {
              x1: parseFloat(match[1]),
              y1: parseFloat(match[2]),
              x2: parseFloat(match[5]),
              y2: parseFloat(match[6]),
            }
          : null;
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);

    const crossBarTie = tieArcs.find((t) => t.x1 < barlineX && t.x2 > m1.x + 2);
    expect(crossBarTie).toBeTruthy();
    // Should span cleanly all the way to the first stem of measure 1 (well past the barline)
    expect(crossBarTie!.x2 - crossBarTie!.x1).toBeGreaterThan(20);
  });

  it('shifts volta bracket to the right of section badge when both appear on the same measure and formats grouped voltas', () => {
    const { songs } = createDemoLibrary();
    const ts44 = { beats: 4, beatType: 4 };
    const song = {
      ...songs[0],
      meta: { ...songs[0].meta, title: 'Teste Volta', timeSignature: ts44, barsPerSystem: 4 },
      measures: [
        makeMeasure(['C'], ts44, { section: 'A', volta: 1, voltas: [1, 2, 3], rightBarline: 'repeat-end' }),
        makeMeasure(['G7'], ts44, { volta: 4 }),
      ],
    };

    const scene = layoutSongScene(song);
    const prims = scene.pages[0].primitives;
    const m0 = scene.pages[0].measureBoxes[0];

    // Section badge rect starts at m0.x - 1 with width 18 (right edge = m0.x + 17)
    const badgeRect = prims.find(
      (p): p is Extract<typeof p, { type: 'rect' }> =>
        p.type === 'rect' && Math.abs(p.x - (m0.x - 1)) < 0.5 && p.width === 18,
    );
    expect(badgeRect).toBeTruthy();

    // Volta text should be "1. 2. 3." and positioned cleanly to the RIGHT of the section badge!
    const voltaText = prims.find(
      (p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text' && p.text === '1. 2. 3.',
    );
    expect(voltaText).toBeTruthy();
    expect(voltaText!.x).toBeGreaterThan(badgeRect!.x + badgeRect!.width + 2);
  });

  it('prioritizes long song titles and wraps long composer/arranger names without overlap', () => {
    const { songs } = createDemoLibrary();
    const ts44 = { beats: 4, beatType: 4 };
    const longHeaderSong = {
      ...songs[0],
      meta: {
        ...songs[0].meta,
        title: 'Samba da Benção e da Saudade Sem Fim',
        composer: 'Baden Powell de Aquino & Vinicius de Moraes & Toquinho',
        arranger: 'Arranjo Especial Orquestra Sinfônica Brasileira',
        timeSignature: ts44,
        barsPerSystem: 4,
      },
      measures: [makeMeasure(['C'], ts44), makeMeasure(['G7'], ts44)],
    };

    const scene = layoutSongScene(longHeaderSong);
    const texts = scene.pages[0].primitives.filter(
      (p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text',
    );
    const titleNode = texts.find((t) => t.align === 'left' && t.font === 'chordSemiBold');
    const rightNodes = texts.filter((t) => t.align === 'right');

    expect(titleNode).toBeTruthy();
    // Long composer + arranger wrapped into multiple right-aligned lines without colliding with title or measures
    expect(rightNodes.length).toBeGreaterThanOrEqual(4);
    const lowestHeaderY = Math.max(...rightNodes.map((n) => n.y));
    expect(scene.pages[0].measureBoxes[0].y).toBeGreaterThan(lowestHeaderY);

    // Super-long title occupying almost the entire page width -> author lines drop cleanly BELOW the title
    const fullWidthTitleSong = {
      ...longHeaderSong,
      meta: {
        ...longHeaderSong.meta,
        title: 'Samba da Benção e da Saudade Sem Fim na Madrugada Carioca',
      },
    };
    const scene2 = layoutSongScene(fullWidthTitleSong);
    const texts2 = scene2.pages[0].primitives.filter(
      (p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text',
    );
    const titleNode2 = texts2.find((t) => t.align === 'left' && t.font === 'chordSemiBold');
    const rightNodes2 = texts2.filter((t) => t.align === 'right');
    expect(titleNode2).toBeTruthy();
    expect(rightNodes2.length).toBeGreaterThanOrEqual(2);
    expect(rightNodes2[0].y).toBeGreaterThan(titleNode2!.y + 8);
    expect(scene2.pages[0].measureBoxes[0].y).toBeGreaterThan(Math.max(...rightNodes2.map((n) => n.y)));
  });

  it('keeps stacked chord qualities inside root cap height and centers minor "-" optically on slash chords like G-6/Bb', () => {
    const ts44 = { beats: 4, beatType: 4 };
    const chords = [
      'G-6/Bb',
      'G-7/F',
      'G-/F',
      'G-7(9)/F',
      'G-maj7/F#',
      'D7/A',
      'G7(9)',
      'Db7(#11)/Ab',
    ];
    const baseSong = createDemoLibrary().songs[0];
    const song = {
      ...baseSong,
      meta: {
        ...baseSong.meta,
        title: 'Stacked Alignment Matrix',
        timeSignature: ts44,
        barsPerSystem: 8,
        chordStyle: 'ireal' as const,
      },
      measures: chords.map((c) => makeMeasure([c], ts44)),
    };

    const scene = layoutSongScene(song);
    const page = scene.pages[0];

    const flattenPrims = (prims: typeof page.primitives): typeof page.primitives => {
      const out: typeof page.primitives = [];
      for (const p of prims) {
        if (p.type === 'scaleX') out.push(...flattenPrims(p.children));
        else out.push(p);
      }
      return out;
    };
    const allPrims = flattenPrims(page.primitives);

    for (let i = 0; i < chords.length; i++) {
      const mb = page.measureBoxes[i];
      const texts = allPrims.filter(
        (p): p is Extract<typeof p, { type: 'text' }> =>
          p.type === 'text' &&
          p.x >= mb.x &&
          p.x <= mb.x + mb.width &&
          p.y >= mb.y - 10 &&
          p.y <= mb.y + mb.height + 15,
      );
      const root = texts[0];
      expect(root).toBeTruthy();
      const rootCapTop = root.y - root.fontSize * 0.72;
      const rootCenterY = root.y - root.fontSize * 0.36;

      // Invariant 1: NO upper token in any stacked chord protrudes above the root's cap height
      for (const t of texts.slice(1)) {
        const capTop = t.y - t.fontSize * 0.72;
        expect(capTop).toBeGreaterThanOrEqual(rootCapTop - 0.5);
      }

      // Invariant 2: For 2-tier minor slash chords (G-6/Bb, G-7/F, G-/F, G-maj7/F#),
      // "-" sits optically near the vertical center of the root and lower than the following extension digit
      if (chords[i] === 'G-6/Bb') {
        const dash = texts.find((t) => t.text === '-');
        const six = texts.find((t) => t.text === '6');
        const bass = texts.find((t) => t.text === 'B');
        expect(dash).toBeTruthy();
        expect(six).toBeTruthy();
        expect(bass).toBeTruthy();
        // "-" baseline is lowered relative to "6" so its visual center (~y - 0.32*fs) aligns near rootCenterY
        expect(dash!.y).toBeGreaterThan(six!.y);
        const dashVisualCenter = dash!.y - dash!.fontSize * 0.32;
        expect(Math.abs(dashVisualCenter - rootCenterY)).toBeLessThan(root.fontSize * 0.06);
        // "6" sits below root cap top and cleanly above slash bass
        expect(six!.y).toBeLessThan(bass!.y - bass!.fontSize * 0.74);
      }
    }
  });

  it('renders contiguous occasional staves (ossia) with left overhang, polyphony, triplets, volta elevation, and exports cleanly to PDF', async () => {
    const { songs } = createDemoLibrary();
    const ts44 = { beats: 4, beatType: 4 };
    const ossiaSong = {
      ...songs[0],
      meta: { ...songs[0].meta, key: 'G', timeSignature: ts44, barsPerSystem: 4 },
      measures: [
        makeMeasure(['Cmaj7', '/B'], ts44, {
          section: 'A',
          leftBarline: 'repeat-start',
          ossia: {
            clef: 'treble',
            keySignatureMode: 'auto',
            events: [
              { id: 'n1', duration: 'quarter', pitches: [{ step: 'E', alter: 0, octave: 4 }], articulations: ['staccato'] },
              {
                id: 'n2',
                duration: 'quarter',
                pitches: [
                  { step: 'F', alter: 1, octave: 4 },
                  { step: 'G', alter: 0, octave: 4 }, // adjacent 2nd on same stem!
                ],
                articulations: ['accent'],
              },
              { id: 'n3', duration: 'eighth', tuplet: 3, pitches: [{ step: 'C', alter: 0, octave: 4 }] },
              { id: 'n4', duration: 'eighth', tuplet: 3, pitches: [{ step: 'D', alter: 0, octave: 4 }] },
              { id: 'n5', duration: 'eighth', tuplet: 3, pitches: [{ step: 'E', alter: 0, octave: 4 }], tieToNext: true },
              { id: 'n6', duration: 'quarter', pitches: [{ step: 'E', alter: 0, octave: 4 }], tieToNext: true },
            ],
          },
        }),
        makeMeasure(['Am7', '/G'], ts44, {
          volta: 1,
          ossia: {
            clef: 'treble',
            keySignatureMode: 'auto',
            events: [
              { id: 'n7', duration: 'quarter', pitches: [{ step: 'E', alter: 0, octave: 4 }] },
              { id: 'n8', duration: 'quarter', isRest: true, pitches: [] },
              { id: 'n9', duration: 'half', pitches: [{ step: 'B', alter: 0, octave: 4 }] },
            ],
          },
        }),
        makeMeasure(['A'], ts44, {
          ossia: undefined,
        }),
        makeMeasure(['Fmaj7'], ts44, {
          ossia: {
            clef: 'bass',
            keySignatureMode: 'custom',
            customKey: 'Eb',
            octaveShift: -1,
            startBeatOffset: 2,
            events: [
              { id: 'b1', duration: 'quarter', pitches: [{ step: 'G', alter: 0, octave: 2 }] },
              { id: 'b2', duration: 'quarter', pitches: [{ step: 'F', alter: 0, octave: 2 }] },
            ],
          },
        }),
      ],
    };

    const scene = layoutSongScene(ossiaSong);
    const page = scene.pages[0];
    const m0 = page.measureBoxes[0];
    const m1 = page.measureBoxes[1];
    const m2 = page.measureBoxes[2];
    const m3 = page.measureBoxes[3];

    expect(m0.ossiaBox).toBeTruthy();
    expect(m1.ossiaBox).toBeTruthy();
    expect(m2.ossiaBox).toBeUndefined();
    expect(m3.ossiaBox).toBeTruthy();

    // Bar 0 & Bar 3 start passages so their staves extend left of barX (left overhang for clef + keySig)
    expect(m0.ossiaBox!.x).toBeLessThan(m0.x);
    expect(m3.ossiaBox!.x).toBeLessThan(m3.x);
    // Bar 1 continues from Bar 0 seamlessly with a crisp black barline NOT covered by any later white rect!
    expect(m1.ossiaBox!.x).toBeCloseTo(m1.x, 1);
    const interBarlineIdx = page.primitives.findIndex(
      (p) =>
        p.type === 'line' &&
        Math.abs(p.x1 - m1.x) < 0.5 &&
        Math.abs(p.x2 - m1.x) < 0.5 &&
        Math.abs(p.y1 - m1.ossiaBox!.staffTopY) < 0.5 &&
        Math.abs(p.y2 - m1.ossiaBox!.staffBottomY) < 0.5 &&
        p.color !== '#ffffff',
    );
    expect(interBarlineIdx).toBeGreaterThan(-1);
    const whiteRectOverBarline = page.primitives
      .slice(interBarlineIdx + 1)
      .some(
        (p) =>
          p.type === 'rect' &&
          p.fill === '#ffffff' &&
          p.x <= m1.x &&
          p.x + p.width >= m1.x &&
          p.y <= m1.ossiaBox!.staffBottomY &&
          p.y + p.height >= m1.ossiaBox!.staffTopY,
      );
    expect(whiteRectOverBarline).toBe(false);

    // Ossia staff sits snugly right above chords (~6pt clearance) without overlapping barTopY
    expect(m0.ossiaBox!.staffBottomY).toBeLessThan(m0.y - 4);
    expect(m0.ossiaBox!.staffBottomY).toBeGreaterThan(m0.y - 9);
    expect(m0.ossiaBox!.events.length).toBe(6);

    // Volta "1." on bar 1 is elevated cleanly ABOVE the ossia staff band
    const voltaText = page.primitives.find((p) => p.type === 'text' && p.text === '1.');
    expect(voltaText).toBeTruthy();
    if (voltaText?.type === 'text') {
      expect(voltaText.y).toBeLessThan(m1.ossiaBox!.staffTopY - 8);
    }

    // Export vector PDF containing Treble + Bass clefs, key sigs, polyphony, triplets, 8vb, ties
    const fonts = loadLocalFontBytes();
    const pdfBytes = await exportSongsToPdfBytes([ossiaSong], fonts);
    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('uses compact top margin on ossia rows with no above-staff text or form markers, while preserving full clearance when form/text is present', () => {
    const base = createDemoLibrary().songs[0];
    const mkBar = (
      id: string,
      chord: string,
      extra: Partial<(typeof base)['measures'][number]> = {},
    ): (typeof base)['measures'][number] => ({
      id,
      annotations: [],
      slots: [
        { id: `${id}_s0`, beat: 1, rawText: chord },
        { id: `${id}_s1`, beat: 2, rawText: '' },
      ],
      ...extra,
    });
    const sampleOssia = {
      clef: 'treble' as const,
      keySignatureMode: 'auto' as const,
      events: [{ id: 'ev1', duration: 'half' as const, pitches: [{ step: 'G' as const, alter: 0 as const, octave: 4 }] }],
    };

    const makeSong = (row2HasFormOrText: boolean): typeof base => ({
      ...base,
      meta: { ...base.meta, barsPerSystem: 4, breakOnSection: false },
      measures: [
        // Row 1 (no below text)
        mkBar('b0', 'E5', { section: 'In' }),
        mkBar('b1', ''),
        mkBar('b2', ''),
        mkBar('b3', ''),
        // Row 2 (ossia row, optionally with form marker)
        mkBar('b4', 'E5', {
          ossia: sampleOssia,
          ...(row2HasFormOrText ? { section: 'A' } : {}),
        }),
        mkBar('b5', '', { ossia: sampleOssia }),
        mkBar('b6', '', { ossia: sampleOssia }),
        mkBar('b7', '', { ossia: sampleOssia }),
      ],
    });

    const cleanScene = layoutSongScene(makeSong(false));
    const formScene = layoutSongScene(makeSong(true));

    const cleanRow1Bottom = cleanScene.pages[0].measureBoxes[0].y + cleanScene.pages[0].measureBoxes[0].height;
    const cleanRow2StaffTop = cleanScene.pages[0].measureBoxes[4].ossiaBox!.staffTopY;
    const cleanGapToStaff = cleanRow2StaffTop - cleanRow1Bottom;

    const formRow1Bottom = formScene.pages[0].measureBoxes[0].y + formScene.pages[0].measureBoxes[0].height;
    const formRow2StaffTop = formScene.pages[0].measureBoxes[4].ossiaBox!.staffTopY;
    const formGapToStaff = formRow2StaffTop - formRow1Bottom;

    // Clean ossia row should be significantly tighter (> 15pt less empty void above the staff)
    // while still keeping comfortable non-overlapping room (> 12pt) below the previous row's barlines
    expect(cleanGapToStaff).toBeGreaterThan(12);
    expect(cleanGapToStaff).toBeLessThan(24);
    expect(formGapToStaff - cleanGapToStaff).toBeGreaterThan(15);
  });

  it('scales multi-chord measures up to full typography height when stretched or given wide horizontal space (including iReal small chords)', () => {
    const base = createDemoLibrary().songs[0];
    const makeFiveChordBar = (id: string, widthScale?: number, small?: boolean) => ({
      id,
      annotations: [],
      widthScale,
      slots: [
        { id: `${id}_0`, beat: 1, rawText: 'E', small },
        { id: `${id}_1`, beat: 2, rawText: 'A', small },
        { id: `${id}_2`, beat: 3, rawText: 'C#', small },
        { id: `${id}_3`, beat: 4, rawText: 'B', small },
        { id: `${id}_4`, beat: 5, rawText: 'F#', small },
      ],
    });
    const fillerBar = (id: string) => ({
      id,
      annotations: [],
      slots: [{ id: `${id}_0`, beat: 1, rawText: 'G' }],
    });

    // Cramped 5-chord bar alongside 3 other bars vs stretched wide 5-chord bar (widthScale 2.4)
    const crampedSong: typeof base = {
      ...base,
      meta: { ...base.meta, barsPerSystem: 4, breakOnSection: false },
      measures: [
        makeFiveChordBar('c0', 1, true),
        fillerBar('c1'),
        fillerBar('c2'),
        fillerBar('c3'),
      ],
    };
    const wideSong: typeof base = {
      ...base,
      meta: { ...base.meta, barsPerSystem: 4, breakOnSection: false },
      measures: [
        makeFiveChordBar('w0', 2.4, true),
        fillerBar('w1'),
      ],
    };

    const getRootEFontSize = (song: typeof base) => {
      const scene = layoutSongScene(song);
      const flat: typeof scene.pages[0]['primitives'] = [];
      const walk = (prims: typeof scene.pages[0]['primitives']) => {
        for (const p of prims) {
          if (p.type === 'scaleX') walk(p.children);
          else flat.push(p);
        }
      };
      walk(scene.pages[0].primitives);
      const eText = flat.find((p) => p.type === 'text' && p.text === 'E' && p.font === 'chordMedium');
      return {
        fontSize: eText && eText.type === 'text' ? eText.fontSize : 0,
        barHeight: scene.pages[0].measureBoxes[0].height,
      };
    };

    const cramped = getRootEFontSize(crampedSong);
    const wide = getRootEFontSize(wideSong);

    // Stretched/wide 5-chord bar (even with slot.small) must grow significantly and reach near full height
    expect(wide.fontSize).toBeGreaterThan(cramped.fontSize + 8);
    expect(wide.fontSize).toBeGreaterThanOrEqual(wide.barHeight * 0.90);
  });

  it('right-aligns repeat counts (3x, 4x) snugly next to repeat-end barline and keeps regular annotations unchanged', async () => {
    const { songs } = createDemoLibrary();
    const ts44 = { beats: 4, beatType: 4 };
    const testSong = {
      ...songs[0],
      meta: { ...songs[0].meta, title: 'Teste Retornello 3x/4x', timeSignature: ts44, barsPerSystem: 4, breakOnSection: false },
      measures: [
        // Row 1: Below repeat count, Above repeat count, Fallback repeatCount (no annotation), Regular below + above annotations
        makeMeasure(['B7(9)'], ts44, {
          leftBarline: 'repeat-start',
          rightBarline: 'repeat-end',
          repeatCount: 3,
          annotations: [{ id: 'rep_below', beat: 4, text: '3x', position: 'below' }],
        }),
        makeMeasure(['B7(9)'], ts44, {
          rightBarline: 'repeat-end',
          repeatCount: 4,
          annotations: [{ id: 'rep_above', beat: 4, text: '4x', position: 'above' }],
        }),
        makeMeasure(['Am7', '', 'D7', ''], ts44, {
          rightBarline: 'repeat-end',
          repeatCount: 5,
        }),
        makeMeasure(['Cmaj7'], ts44, {
          annotations: [
            { id: 'reg_above', beat: 1, text: 'Texto cima', position: 'above' },
            { id: 'reg_below', beat: 1, text: 'Texto baixo', position: 'below' },
          ],
        }),
        // Row 2: Combined regular text + repeat count, Volta + repeat count, 4-chord bar + repeat count, Trailing text
        makeMeasure(['Em7'], ts44, {
          rightBarline: 'repeat-end',
          repeatCount: 3,
          annotations: [
            { id: 'combo_reg_b', beat: 1, text: 'breque', position: 'below' },
            { id: 'combo_rep_b', beat: 4, text: '3x', position: 'below' },
            { id: 'combo_reg_a', beat: 1, text: 'Solo', position: 'above' },
            { id: 'combo_rep_a', beat: 4, text: '3x', position: 'above' },
          ],
        }),
        makeMeasure(['Dm7', 'G7/B'], ts44, {
          volta: 1,
          rightBarline: 'repeat-end',
          repeatCount: 3,
          annotations: [{ id: 'volta_rep', beat: 2, text: '3x', position: 'above' }],
        }),
        makeMeasure(['C', 'Am', 'F', 'G7'], ts44, {
          rightBarline: 'repeat-end',
          repeatCount: 4,
          annotations: [{ id: 'dense_rep_a', beat: 4, text: '4x', position: 'above' }],
        }),
        makeMeasure(['C', 'Am', 'F', 'G7/B'], ts44, {
          rightBarline: 'repeat-end',
          repeatCount: 4,
          annotations: [{ id: 'dense_rep_b', beat: 4, text: '4x', position: 'below' }],
        }),
      ],
    };

    const scene = layoutSongScene(testSong);
    const prims = scene.pages[0].primitives;
    const [m0, m1, m2, m3] = scene.pages[0].measureBoxes;

    const findTextInBar = (mb: typeof m0, txt: string) =>
      prims.find(
        (p): p is Extract<typeof p, { type: 'text' }> =>
          p.type === 'text' && p.text === txt && p.x >= mb.x && p.x <= mb.x + mb.width + 2,
      );

    const repBelow = findTextInBar(m0, '3x');
    const repAbove = findTextInBar(m1, '4x');
    const repFallback = findTextInBar(m2, '5x');
    const regAbove = findTextInBar(m3, 'Texto cima');
    const regBelow = findTextInBar(m3, 'Texto baixo');

    expect(repBelow).toBeTruthy();
    expect(repAbove).toBeTruthy();
    expect(repFallback).toBeTruthy();
    expect(regAbove).toBeTruthy();
    expect(regBelow).toBeTruthy();

    // 1. All repeat counts are right-aligned snugly to the repeat-end barline (within ~10pt of barRightX, clear of wing tip at barRightX - 6.65)
    for (const [node, mb] of [
      [repBelow!, m0],
      [repAbove!, m1],
      [repFallback!, m2],
    ] as const) {
      expect(node.align).toBe('right');
      const distFromBarRight = mb.x + mb.width - node.x;
      expect(distFromBarRight).toBeGreaterThanOrEqual(7);
      expect(distFromBarRight).toBeLessThanOrEqual(10);
    }

    // 2. Below repeat count sits higher (closer to barBottomY) than regular below annotation
    const m0Bottom = m0.y + m0.height;
    const m3Bottom = m3.y + m3.height;
    expect(repBelow!.y - m0Bottom).toBeLessThan(regBelow!.y - m3Bottom - 3);
    expect(repBelow!.y - m0Bottom).toBeGreaterThanOrEqual(11);

    // 3. Above repeat count (both editable annotation & fallback repeatCount) sits lower (closer to barTopY) than regular above annotation
    expect(repAbove!.y - m1.y).toBeGreaterThan(regAbove!.y - m3.y + 3);
    expect(repFallback!.y - m2.y).toBeCloseTo(repAbove!.y - m1.y, 2);

    // 4. Regular annotations keep their exact original vertical offsets
    expect(regAbove!.y).toBeCloseTo(m3.y - 3.0, 2);
    expect(regBelow!.y).toBeCloseTo(m3Bottom + 17.5, 2);

    if (process.env.CIFRA_WRITE_PREVIEW_DIR) {
      const fonts = loadLocalFontBytes();
      const pdfBytes = await exportSongsToPdfBytes([testSong], fonts);
      fs.mkdirSync(process.env.CIFRA_WRITE_PREVIEW_DIR, { recursive: true });
      fs.writeFileSync(path.join(process.env.CIFRA_WRITE_PREVIEW_DIR, 'repeat_preview.pdf'), pdfBytes);
    }
  });

  it('splits into a new page in both RenderScene and exported PDF when pageBreakAfter is set, without creating a blank trailing page', async () => {
    const { songs } = createDemoLibrary();
    const ts44 = { beats: 4, beatType: 4 };
    const song = {
      ...songs[0],
      meta: { ...songs[0].meta, title: 'Teste Quebra de Página', timeSignature: ts44, barsPerSystem: 4, breakOnSection: false },
      measures: [
        makeMeasure(['C'], ts44),
        makeMeasure(['Am'], ts44, { pageBreakAfter: true }),
        makeMeasure(['F'], ts44),
        makeMeasure(['G7'], ts44, { pageBreakAfter: true }), // on last bar -> must NOT create blank 3rd page!
      ],
    };

    const scene = layoutSongScene(song);
    expect(scene.pages.length).toBe(2);
    expect(scene.pages[0].measureBoxes.map((mb) => mb.measureIndex)).toEqual([0, 1]);
    expect(scene.pages[1].measureBoxes.map((mb) => mb.measureIndex)).toEqual([2, 3]);

    const fonts = loadLocalFontBytes();
    const pdfBytes = await exportSongsToPdfBytes([song], fonts);
    const parsedPdf = await PDFDocument.load(pdfBytes);
    expect(parsedPdf.getPageCount()).toBe(2);

    // Both pages match Visualization Mode trimmed heights (no empty blank paper at the bottom!)
    const p0Size = parsedPdf.getPage(0).getSize();
    const p1Size = parsedPdf.getPage(1).getSize();
    expect(p0Size.width).toBeCloseTo(PAGE_WIDTH, 1);
    expect(p0Size.height).toBeCloseTo(computeTrimmedPageHeight(scene.pages[0], 2), 1);
    expect(p0Size.height).toBeLessThan(PAGE_HEIGHT);
    expect(p1Size.width).toBeCloseTo(PAGE_WIDTH, 1);
    expect(p1Size.height).toBeCloseTo(computeTrimmedPageHeight(scene.pages[1], 2), 1);
    expect(p1Size.height).toBeLessThan(PAGE_HEIGHT);
  });

  it('embeds Visualization Mode form highlighter strokes behind musical ink on pure white PDF paper for single and setlist PDFs', async () => {
    const { songs } = createDemoLibrary();
    const songWithRepeats = songs[0]; // "O Mar Serenou" has repeat barlines |: and :|
    const fonts = loadLocalFontBytes();

    const plainBytes = await exportSongsToPdfBytes([songWithRepeats], fonts);
    const highlightedBytes = await exportSongsToPdfBytes([songWithRepeats], fonts, {
      formHighlightColor: 'yellow',
      formHighlightGroups: { repeats: true, nav: true, voltasAndCounts: true },
    });
    const disabledGroupsBytes = await exportSongsToPdfBytes([songWithRepeats], fonts, {
      formHighlightColor: 'yellow',
      formHighlightGroups: { repeats: false, nav: false, voltasAndCounts: false },
    });

    const plainPdf = await PDFDocument.load(plainBytes);
    const highlightedPdf = await PDFDocument.load(highlightedBytes);
    const disabledGroupsPdf = await PDFDocument.load(disabledGroupsBytes);

    expect(plainPdf.getPageCount()).toBe(1);
    expect(highlightedPdf.getPageCount()).toBe(1);
    expect(disabledGroupsPdf.getPageCount()).toBe(1);

    // Highlighted PDF contains extra vector paths + ExtGState opacity definitions for the chisel-tip strokes
    expect(highlightedBytes.byteLength).toBeGreaterThan(plainBytes.byteLength);
    // When all highlight groups are unchecked, no highlighter strokes are drawn
    expect(disabledGroupsBytes.byteLength).toBe(plainBytes.byteLength);

    // Multi-song Setlist PDF with active highlighter preserves trimmed page heights on every song
    const setlistBytes = await exportSongsToPdfBytes(songs, fonts, {
      formHighlightColor: 'orange',
      formHighlightGroups: { repeats: true, nav: true, voltasAndCounts: true },
    });
    const setlistPdf = await PDFDocument.load(setlistBytes);
    expect(setlistPdf.getPageCount()).toBeGreaterThanOrEqual(songs.length);

    if (process.env.CIFRA_WRITE_PREVIEW_DIR) {
      fs.mkdirSync(process.env.CIFRA_WRITE_PREVIEW_DIR, { recursive: true });
      fs.writeFileSync(
        path.join(process.env.CIFRA_WRITE_PREVIEW_DIR, 'stage_highlighted_preview.pdf'),
        highlightedBytes,
      );
    }
  });
});
