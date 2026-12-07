import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  deobfuscateIrealProgression,
  obfuscateIrealProgression,
} from '../src/core/import/irealObfuscate';
import {
  isIrealInput,
  normalizeIrealChord,
  parseIrealInput,
  parseIrealToCifraBundle,
} from '../src/core/import/irealImporter';
import { exportSongsToPdfBytes } from '../src/core/pdf/pdfExporter';
import { layoutSongScene } from '../src/core/render/layoutEngine';

function loadFonts() {
  const fontDir = path.resolve(process.cwd(), 'public/fonts');
  const readFont = (f: string) => new Uint8Array(fs.readFileSync(path.join(fontDir, f)));
  return {
    chordMedium: readFont('BarlowCondensed-Medium.ttf'),
    chordSemiBold: readFont('BarlowCondensed-SemiBold.ttf'),
    chordBold: readFont('BarlowCondensed-Bold.ttf'),
    uiRegular: readFont('Barlow-Regular.ttf'),
    uiMedium: readFont('Barlow-Medium.ttf'),
    uiSemiBold: readFont('Barlow-SemiBold.ttf'),
  };
}

describe('iReal Pro Importer (irealb://, irealbook://, HTML playlists)', () => {
  it('round-trips obfuscation and normalizes iReal chord tokens', () => {
    const sample = '[*iT24<*68 Intro>E, |A^7, |C#h/G, |B7/F#, |sF#-7,E/G#,|lE, |x |W/D ]';
    const obf = obfuscateIrealProgression(sample);
    expect(obf.startsWith('1r34LbKcu7')).toBe(true);
    expect(deobfuscateIrealProgression(obf)).toBe(sample);

    expect(normalizeIrealChord('A^7')).toBe('AΔ7');
    expect(normalizeIrealChord('C#h')).toBe('C#ø');
    expect(normalizeIrealChord('Bh/F')).toBe('Bø/F');
    expect(normalizeIrealChord('G#o7')).toBe('G#°7');
    expect(normalizeIrealChord('W/D')).toBe('W/D');
  });

  it('imports single song and multi-song HTML playlist preserving setlist name, order, voltas, spacers, and mid-song meter changes', async () => {
    // Each visual row in iReal Pro is 16 cells wide (8 bars x 2 cells each)
    const prog1 =
      '[*iT24<*68 Intro>E, |B7, | r|  |E |x |E |x ]Y{*AS<*68     Refrão>B7, |x |E |x |F#-7, |B7<3x> |E, |x }Y[*BT44A, |x |E |x |N1F#-7 |B7 |F#-7 |B7 }            |N2E |x Z';
    const prog2 =
      '{*AT24<*68 Verso>D- |W/C |Eh |sEb7,D7,|lG- |A7 |N0<*64 1. 2. 3.>D- |n }            |N0<*64 4.>D- |A7<D.S. al Coda> Z';

    const body1 = ['Música Um', 'Autor A', '', 'Samba', 'E', '', obfuscateIrealProgression(prog1), '', '195', '3'].join('=');
    const body2 = ['Música Dois', 'Autor B', '', 'Samba', 'D-', '', obfuscateIrealProgression(prog2), '', '200', '0'].join('=');
    const url = 'irealb://' + encodeURIComponent(`${body1}===${body2}===Minha Setlist iReal`);
    const html = `<html><body><h3>Minha Setlist iReal (2 Songs)</h3><a href="${url}">Open</a></body></html>`;

    expect(isIrealInput(html)).toBe(true);
    const parsed = parseIrealInput(html);
    expect(parsed.playlistName).toBe('Minha Setlist iReal');
    expect(parsed.songs).toHaveLength(2);

    const bundle = parseIrealToCifraBundle(html);
    expect(bundle.kind).toBe('setlist');
    expect(bundle.setlists).toHaveLength(1);
    expect(bundle.setlists[0].name).toBe('Minha Setlist iReal');
    expect(bundle.songs).toHaveLength(2);

    const s1 = bundle.songs[0];
    expect(s1.meta.barsPerSystem).toBe(8);
    expect(s1.meta.timeSignature).toEqual({ beats: 2, beatType: 4 });
    expect(s1.meta.bpm).toBe(195);
    expect(s1.measures.some((m) => m.repeatSymbol === 'two-bar')).toBe(true);
    expect(s1.measures.some((m) => m.navMarkers?.includes('segno'))).toBe(true);
    expect(s1.measures.some((m) => m.timeSignature?.beats === 4)).toBe(true);
    // Invisible spacer bars before N2 align Casa 2 under Casa 1
    expect(s1.measures.some((m) => m.leftBarline === 'invisible' && m.rightBarline === 'invisible')).toBe(true);

    const s2 = bundle.songs[1];
    expect(s2.meta.key).toBe('Dm');
    expect(s2.measures.some((m) => m.voltaLabel === '1. 2. 3.')).toBe(true);
    expect(s2.measures.some((m) => m.voltaLabel === '4.')).toBe(true);
    expect(s2.measures.some((m) => m.navMarkers?.includes('ds-al-coda'))).toBe(true);

    // Ensure both songs render cleanly to RenderScene and Vector PDF without throwing
    for (const song of bundle.songs) {
      const scene = layoutSongScene(song);
      expect(scene.pages.length).toBeGreaterThanOrEqual(1);
    }
    const pdf = await exportSongsToPdfBytes(bundle.songs, loadFonts());
    expect(pdf.byteLength).toBeGreaterThan(2000);
  });

  it('imports and renders Samba Silvanei 10-song real playlist when QA fixture is present', async () => {
    const scratchDir =
      '/Users/danielzivko/.gemini/antigravity/brain/8956b9c2-b4bd-468d-999e-abbedda0f42a/scratch';
    const jsonPath = path.join(scratchDir, 'samba_silvanei_10.json');
    if (!fs.existsSync(jsonPath)) return;

    const rawSongs = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as Array<{
      title: string;
      composer: string;
      style: string;
      key: string;
      bpm: number;
      repeats: number;
      progression: string;
    }>;

    const bodies = rawSongs.map((s) =>
      [
        s.title,
        s.composer,
        '',
        s.style,
        s.key,
        '',
        obfuscateIrealProgression(s.progression),
        '',
        String(s.bpm || 0),
        String(s.repeats || 0),
      ].join('='),
    );
    const url = 'irealb://' + encodeURIComponent(`${bodies.join('===')}===Samba Silvanei (Top 10)`);
    const html = `<!doctype html><html><head><title>Samba Silvanei</title></head><body><a href="${url}">Open</a></body></html>`;

    const bundle = parseIrealToCifraBundle(html);
    expect(bundle.songs).toHaveLength(10);
    expect(bundle.setlists[0].name).toBe('Samba Silvanei (Top 10)');

    // Regression assertions verified against visual QA of all 10 Samba Silvanei songs:
    const verdade = bundle.songs[2];
    expect(verdade.meta.title).toBe('Verdade');
    // Row 7 trailing `|    ` closes `%` without creating an empty trailing bar
    expect(
      verdade.measures.some(
        (m) =>
          m.leftBarline === 'single' &&
          !m.repeatSymbol &&
          m.slots.every((s) => !s.rawText) &&
          (m.annotations?.length ?? 0) === 0,
      ),
    ).toBe(false);
    // Row 9 `F^7/A,Q` preserves To Coda
    expect(verdade.measures.some((m) => m.navMarkers?.includes('to-coda'))).toBe(true);
    // Row 10 barless coda row preserves Coda symbol before [B]
    const codaIdx = verdade.measures.findIndex((m) => m.navMarkers?.includes('coda'));
    const lastBIdx = verdade.measures.map((m) => m.section).lastIndexOf('B');
    expect(codaIdx).toBeGreaterThan(-1);
    expect(lastBIdx).toBeGreaterThan(codaIdx);

    const seuBalance = bundle.songs[3];
    expect(seuBalance.measures.some((m) => m.navMarkers?.includes('to-coda'))).toBe(true);
    expect(seuBalance.measures.some((m) => m.navJumpPosition === 'below')).toBe(true);

    const tristeza = bundle.songs[6];
    expect(tristeza.measures.some((m) => m.volta === 2 && m.navMarkers?.includes('to-coda'))).toBe(
      true,
    );

    // Every single song renders to a clean 1-page layout!
    for (const song of bundle.songs) {
      const scene = layoutSongScene(song);
      expect(scene.pages).toHaveLength(1);
    }

    if (process.env.DUMP_IREAL_QA === '1') {
      fs.writeFileSync(path.join(scratchDir, 'Samba_Silvanei_10.html'), html, 'utf8');
      fs.writeFileSync(path.join(scratchDir, 'Samba_Silvanei_10.cifra'), JSON.stringify(bundle, null, 2), 'utf8');
      const pdfBytes = await exportSongsToPdfBytes(bundle.songs, loadFonts());
      fs.writeFileSync(path.join(scratchDir, 'Samba_Silvanei_10.pdf'), pdfBytes);
    }
  });

  it('parses and lays out all 33 filtered Samba Silvanei songs and stages inbox when requested', () => {
    const scratchDir =
      '/Users/danielzivko/.gemini/antigravity/brain/8956b9c2-b4bd-468d-999e-abbedda0f42a/scratch';
    const jsonPath = path.join(scratchDir, 'samba_silvanei_33.json');
    if (!fs.existsSync(jsonPath)) return;

    const rawSongs = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as Array<{
      title: string;
      composer: string;
      style: string;
      key: string;
      bpm: number;
      repeats: number;
      progression: string;
    }>;
    expect(rawSongs).toHaveLength(33);

    const bodies = rawSongs.map((s) =>
      [
        s.title,
        s.composer,
        '',
        s.style,
        s.key,
        '',
        obfuscateIrealProgression(s.progression),
        '',
        String(s.bpm || 0),
        String(s.repeats || 0),
      ].join('='),
    );
    const url = 'irealb://' + encodeURIComponent(`${bodies.join('===')}===Samba Silvanei`);
    const html = `<!doctype html><html><head><title>Samba Silvanei</title></head><body><a href="${url}">Open</a></body></html>`;

    const bundle = parseIrealToCifraBundle(html);
    expect(bundle.songs).toHaveLength(33);
    expect(bundle.setlists[0].name).toBe('Samba Silvanei');

    for (const song of bundle.songs) {
      const scene = layoutSongScene(song);
      expect(scene.pages.length).toBeGreaterThanOrEqual(1);
    }

    if (process.env.STAGE_SAMBA_SILVANEI_INBOX === '1') {
      const appSupportDir = path.join(process.env.HOME || '', 'Library', 'Application Support', 'Cifra');
      fs.mkdirSync(appSupportDir, { recursive: true });
      const inboxPath = path.join(appSupportDir, 'import-inbox.json');
      const resultPath = path.join(appSupportDir, 'import-inbox-result.json');
      if (fs.existsSync(resultPath)) fs.unlinkSync(resultPath);
      fs.writeFileSync(
        inboxPath,
        JSON.stringify(
          {
            rawContent: html,
            targetSetlistName: 'Samba Silvanei',
            skipExistingTitles: true,
          },
          null,
          2,
        ),
        'utf8',
      );
    }
  });
});
