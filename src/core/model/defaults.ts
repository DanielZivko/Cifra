import type {
  BeatSlot,
  Measure,
  Setlist,
  SetlistEntry,
  SongDocument,
  TimeSignature,
} from './types';

let idCounter = 1;
export function genId(prefix = 'id'): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

export function createSlotsForTimeSignature(ts: TimeSignature): BeatSlot[] {
  const count = Math.max(1, Math.min(12, ts.beats));
  return Array.from({ length: count }, (_, idx) => ({
    id: genId('slot'),
    beat: idx + 1,
    rawText: '',
  }));
}

/**
 * Returns the harmonic subdivision factor unlocked by manually stretching a measure:
 * - widthScale < 1.45  -> 1 (standard 1 chord per beat: 2 chords in 2/4, 4 in 4/4)
 * - widthScale >= 1.45 -> 2 (eighth-note subdivisions: 4 chords in 2/4, 8 in 4/4)
 * - widthScale >= 2.35 -> 4 (sixteenth-note subdivisions: 8 chords in 2/4, 16 in 4/4)
 */
export function getSubdivisionFactorForWidthScale(widthScale = 1.0): 1 | 2 | 4 {
  if (widthScale >= 2.35) return 4;
  if (widthScale >= 1.45) return 2;
  return 1;
}

export function getAllowedSlotCountForMeasure(
  ts: TimeSignature,
  widthScale = 1.0,
): number {
  const baseBeats = Math.max(1, Math.min(12, ts.beats));
  return Math.min(16, baseBeats * getSubdivisionFactorForWidthScale(widthScale));
}

function slotHasAnyContent(slot: BeatSlot): boolean {
  return Boolean(
    slot.rawText.trim() ||
      slot.secondaryChord?.trim() ||
      slot.fermata ||
      slot.diamond ||
      slot.breakHit ||
      slot.small,
  );
}

/**
 * Expands or contracts a measure's BeatSlot list cleanly according to its stretched widthScale,
 * preserving all existing chords & cues at their beat positions.
 */
export function reconcileSlotsForSubdivision(
  existingSlots: BeatSlot[],
  ts: TimeSignature,
  widthScale = 1.0,
): BeatSlot[] {
  const baseBeats = Math.max(1, Math.min(12, ts.beats));
  const factor = getSubdivisionFactorForWidthScale(widthScale);
  const step = 1 / factor;
  const maxTotal = Math.min(16, baseBeats * factor);

  const targetBeats: number[] = [];
  for (let idx = 0; idx < maxTotal; idx++) {
    targetBeats.push(Number((1 + idx * step).toFixed(2)));
  }

  const usedExisting = new Set<number>();
  const result: BeatSlot[] = targetBeats.map((beat) => {
    const matchIdx = existingSlots.findIndex(
      (s, i) => !usedExisting.has(i) && Math.abs(s.beat - beat) < 0.04,
    );
    if (matchIdx !== -1) {
      usedExisting.add(matchIdx);
      return { ...existingSlots[matchIdx], beat };
    }
    return { id: genId('slot'), beat, rawText: '' };
  });

  // Never discard non-empty custom subdivisions when shrinking a bar back down
  existingSlots.forEach((oldSlot, i) => {
    if (!usedExisting.has(i) && slotHasAnyContent(oldSlot)) {
      result.push({ ...oldSlot });
    }
  });

  result.sort((a, b) => a.beat - b.beat);
  return result.slice(0, 16);
}

/**
 * Resolves the active TimeSignature at a given measure index, accounting for any
 * mid-song time signature changes on earlier measures.
 */
export function getEffectiveTimeSignature(
  measures: Measure[],
  defaultTs: TimeSignature,
  measureIndex: number,
): TimeSignature {
  const clamped = Math.min(measureIndex, measures.length - 1);
  for (let i = clamped; i >= 0; i--) {
    const ts = measures[i]?.timeSignature;
    if (ts) return ts;
  }
  return defaultTs;
}

export function createEmptyMeasure(
  ts: TimeSignature,
  overrides: Partial<Measure> = {},
): Measure {
  return {
    id: genId('m'),
    slots: createSlotsForTimeSignature(ts),
    annotations: [],
    ...overrides,
  };
}

export function makeMeasure(
  chords: string[],
  ts: TimeSignature,
  overrides: Partial<Measure> = {},
): Measure {
  const count = Math.max(ts.beats, chords.length);
  const slots: BeatSlot[] = Array.from({ length: count }, (_, idx) => ({
    id: genId('slot'),
    beat: idx + 1,
    rawText: chords[idx] ?? '',
  }));
  return {
    id: genId('m'),
    slots,
    annotations: [],
    ...overrides,
  };
}

export interface GenreTemplate {
  genre: string;
  timeSignature: TimeSignature;
  barsPerSystem: number;
}

export const GENRE_TEMPLATES: GenreTemplate[] = [
  { genre: 'Samba', timeSignature: { beats: 2, beatType: 4 }, barsPerSystem: 8 },
  { genre: 'Choro', timeSignature: { beats: 2, beatType: 4 }, barsPerSystem: 8 },
  { genre: 'Baião', timeSignature: { beats: 2, beatType: 4 }, barsPerSystem: 8 },
  { genre: 'Bossa Nova', timeSignature: { beats: 4, beatType: 4 }, barsPerSystem: 4 },
  { genre: 'MPB', timeSignature: { beats: 4, beatType: 4 }, barsPerSystem: 4 },
  { genre: 'Jazz', timeSignature: { beats: 4, beatType: 4 }, barsPerSystem: 4 },
  { genre: 'Pop / Rock', timeSignature: { beats: 4, beatType: 4 }, barsPerSystem: 4 },
  { genre: 'Valsa', timeSignature: { beats: 3, beatType: 4 }, barsPerSystem: 4 },
  { genre: '6/8 Balada', timeSignature: { beats: 6, beatType: 8 }, barsPerSystem: 4 },
];

export function getGenreTemplate(genre: string): GenreTemplate {
  const lower = genre.trim().toLowerCase();
  const match = GENRE_TEMPLATES.find((t) => lower.includes(t.genre.toLowerCase().split(' ')[0]));
  return match ?? { genre: genre || 'MPB', timeSignature: { beats: 4, beatType: 4 }, barsPerSystem: 4 };
}

export function createNewSong(
  setlistId: string,
  order: number,
  title = 'Nova Música',
  genre = 'Samba',
): SongDocument {
  const tpl = getGenreTemplate(genre);
  const now = Date.now();
  const initialCount = tpl.barsPerSystem * 2;
  return {
    id: genId('song'),
    setlistId,
    order,
    meta: {
      title,
      composer: '',
      arranger: '',
      genre: genre || tpl.genre,
      timeSignature: { ...tpl.timeSignature },
      barsPerSystem: tpl.barsPerSystem,
      chordStyle: 'ireal',
      autoCapitalize: true,
      breakOnSection: true,
    },
    measures: Array.from({ length: initialCount }, (_, i) =>
      createEmptyMeasure(tpl.timeSignature, {
        leftBarline: i === 0 ? 'double' : 'single',
        rightBarline: i === initialCount - 1 ? 'double' : 'single',
      }),
    ),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Ensures every Setlist has a normalized `entries` array (migrating legacy 1-to-many `song.setlistId`
 * memberships transparently without losing existing songs or playlist overrides).
 */
export function normalizeLibrarySetlists(setlists: Setlist[], songs: SongDocument[]): Setlist[] {
  const songMap = new Map(songs.map((s) => [s.id, s]));
  return setlists.map((sl) => {
    if (sl.entries !== undefined) {
      const seen = new Set<string>();
      const validEntries: SetlistEntry[] = [];
      for (const entry of sl.entries) {
        if (songMap.has(entry.songId) && !seen.has(entry.songId)) {
          seen.add(entry.songId);
          validEntries.push({ ...entry });
        }
      }
      return { ...sl, entries: validEntries };
    }
    const migratedEntries: SetlistEntry[] = songs
      .filter((s) => s.setlistId === sl.id)
      .sort((a, b) => a.order - b.order)
      .map((s) => ({ songId: s.id }));
    return { ...sl, entries: migratedEntries };
  });
}

/**
 * Resolves ordered SongDocuments paired with their SetlistEntry for a given Setlist.
 */
export function getSetlistEntries(
  setlist: Setlist | undefined,
  songs: SongDocument[],
): Array<{ entry: SetlistEntry; song: SongDocument }> {
  if (!setlist) return [];
  const songMap = new Map(songs.map((s) => [s.id, s]));
  if (setlist.entries !== undefined) {
    const out: Array<{ entry: SetlistEntry; song: SongDocument }> = [];
    for (const entry of setlist.entries) {
      const song = songMap.get(entry.songId);
      if (song) out.push({ entry, song });
    }
    return out;
  }
  return songs
    .filter((s) => s.setlistId === setlist.id)
    .sort((a, b) => a.order - b.order)
    .map((song) => ({ entry: { songId: song.id }, song }));
}

export function createDemoLibrary(): { setlists: Setlist[]; songs: SongDocument[] } {
  const setlist1Id = 'setlist_1';
  const setlist2Id = 'setlist_2';
  const now = Date.now();
  const ts24: TimeSignature = { beats: 2, beatType: 4 };
  const ts44: TimeSignature = { beats: 4, beatType: 4 };

  const setlists: Setlist[] = [
    { id: setlist1Id, name: 'Setlist 1', order: 0, collapsed: false },
    { id: setlist2Id, name: 'Setlist 2', order: 1, collapsed: false },
  ];

  // 1. O Mar Serenou — faithful to the user's sketch!
  const oMarSerenou: SongDocument = {
    id: 'song_o_mar_serenou',
    setlistId: setlist1Id,
    order: 0,
    meta: {
      title: 'O Mar Serenou',
      composer: 'Clara Nunes',
      arranger: 'Daniel Zivko',
      genre: 'Samba',
      timeSignature: ts24,
      barsPerSystem: 8,
      chordStyle: 'ireal',
      autoCapitalize: true,
      breakOnSection: true,
    },
    measures: [
      // Intro (4 bars)
      makeMeasure(['D'], ts24, { leftBarline: 'double' }),
      makeMeasure([], ts24, { repeatSymbol: 'one-bar' }),
      makeMeasure([], ts24, { repeatSymbol: 'one-bar' }),
      makeMeasure([], ts24, { repeatSymbol: 'one-bar', rightBarline: 'double', lineBreakAfter: true }),
      // Section A (8 bars with repeat)
      makeMeasure(['D'], ts24, { section: 'A', leftBarline: 'repeat-start' }),
      makeMeasure(['B7'], ts24),
      makeMeasure(['E-7'], ts24),
      makeMeasure([], ts24, { repeatSymbol: 'one-bar' }),
      makeMeasure(['A7sus'], ts24),
      makeMeasure(['A7'], ts24),
      makeMeasure(['D'], ts24),
      makeMeasure(['A7'], ts24, { rightBarline: 'repeat-end', lineBreakAfter: true }),
      // Section B (8 bars)
      makeMeasure(['D'], ts24, { section: 'B', leftBarline: 'double' }),
      makeMeasure(['B7'], ts24),
      makeMeasure(['E-7'], ts24),
      makeMeasure([], ts24, { repeatSymbol: 'one-bar' }),
      makeMeasure(['A7sus'], ts24),
      makeMeasure(['A7'], ts24),
      makeMeasure(['D'], ts24),
      makeMeasure(['A7'], ts24, { rightBarline: 'double' }),
    ],
    createdAt: now,
    updatedAt: now,
  };

  // 2. Demo Linear Draft (to test Pattern Compaction ✦ with %, Retornello & Casas 1-2!)
  const rascunhoLinear: SongDocument = {
    id: 'song_rascunho_linear',
    setlistId: setlist1Id,
    order: 1,
    meta: {
      title: 'Rascunho Linear (Enxugar)',
      composer: 'Exemplo Cifra',
      arranger: 'Daniel Zivko',
      genre: 'Bossa Nova',
      timeSignature: ts44,
      barsPerSystem: 4,
      chordStyle: 'ireal',
      autoCapitalize: true,
      breakOnSection: true,
    },
    measures: [
      // Intro (4 bars)
      makeMeasure(['FΔ7'], ts44, { section: 'In', leftBarline: 'double' }),
      makeMeasure(['FΔ7'], ts44),
      makeMeasure(['G-7', '', 'C7'], ts44),
      makeMeasure(['G-7', '', 'C7'], ts44, { rightBarline: 'double', lineBreakAfter: true }),
      // Section A - first pass (ending 1: G-7 | C7)
      makeMeasure(['FΔ7'], ts44, { section: 'A', leftBarline: 'double' }),
      makeMeasure(['D7'], ts44),
      makeMeasure(['G-7'], ts44),
      makeMeasure(['C7'], ts44),
      // Section A - second pass (same first 3 bars, ending 2: F6)
      makeMeasure(['FΔ7'], ts44),
      makeMeasure(['D7'], ts44),
      makeMeasure(['G-7'], ts44),
      makeMeasure(['F6'], ts44, { rightBarline: 'double', lineBreakAfter: true }),
      // Section B (4 bars)
      makeMeasure(['BbΔ7'], ts44, { section: 'B', leftBarline: 'double' }),
      makeMeasure(['Bø'], ts44),
      makeMeasure(['A-7'], ts44),
      makeMeasure(['D7'], ts44, { rightBarline: 'final' }),
    ],
    createdAt: now - 1000,
    updatedAt: now - 1000,
  };

  // 3. Demo in Setlist 2 showcasing slash bass (w/G), N.C., two-bar repeat (x)
  const estudoHarmonia: SongDocument = {
    id: 'song_estudo_harmonia',
    setlistId: setlist2Id,
    order: 0,
    meta: {
      title: 'Estudo de Baixo & Breques',
      composer: 'Demo Cifra',
      arranger: '',
      genre: 'MPB',
      timeSignature: ts44,
      barsPerSystem: 4,
      chordStyle: 'ireal',
      autoCapitalize: true,
      breakOnSection: true,
    },
    measures: [
      makeMeasure(['CΔ7', '', 'w/B'], ts44, { section: 'A', leftBarline: 'repeat-start' }),
      makeMeasure(['A-7', '', 'w/G'], ts44),
      makeMeasure(['FΔ7'], ts44),
      makeMeasure(['N.C.'], ts44, { rightBarline: 'repeat-end', annotations: [{ id: genId('ann'), text: 'breque', position: 'above' }] }),
    ],
    createdAt: now - 2000,
    updatedAt: now - 2000,
  };

  const demoSongs = [oMarSerenou, rascunhoLinear, estudoHarmonia];
  return {
    setlists: normalizeLibrarySetlists(setlists, demoSongs),
    songs: demoSongs,
  };
}
