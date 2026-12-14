import { genId, getSetlistEntries, normalizeLibrarySetlists } from '../model/defaults';
import type { Setlist, SongDocument } from '../model/types';

export interface CifraBundleFile {
  format: 'cifra-bundle';
  version: 1;
  exportedAt: string;
  kind: 'song' | 'setlist' | 'library';
  setlists: Setlist[];
  songs: SongDocument[];
}

function sanitizeSongForExport(song: SongDocument): SongDocument {
  const cloned = JSON.parse(JSON.stringify(song)) as SongDocument;
  // Local disk/IndexedDB audio blobs aren't embedded inside portable .cifra JSON files;
  // keep syncMap & external YouTube/Spotify links intact!
  if (cloned.audio?.sourceType === 'local') {
    const { localAudioId: _omit, ...restAudio } = cloned.audio;
    cloned.audio = restAudio;
  }
  return cloned;
}

export function serializeSongBundle(song: SongDocument): string {
  const bundle: CifraBundleFile = {
    format: 'cifra-bundle',
    version: 1,
    exportedAt: new Date().toISOString(),
    kind: 'song',
    setlists: [],
    songs: [sanitizeSongForExport(song)],
  };
  return JSON.stringify(bundle, null, 2);
}

export function serializeMultiSongBundle(songs: SongDocument[], _bundleName?: string): string {
  const bundle: CifraBundleFile = {
    format: 'cifra-bundle',
    version: 1,
    exportedAt: new Date().toISOString(),
    kind: songs.length === 1 ? 'song' : 'library',
    setlists: [],
    songs: songs.map(sanitizeSongForExport),
  };
  return JSON.stringify(bundle, null, 2);
}

export function serializeSetlistBundle(setlist: Setlist, allSongs: SongDocument[]): string {
  const resolved = getSetlistEntries(setlist, allSongs);
  const exportedSongs = resolved.map(({ song }) => sanitizeSongForExport(song));
  const exportedSetlist: Setlist = {
    id: setlist.id,
    name: setlist.name,
    order: setlist.order,
    collapsed: false,
    entries: resolved.map(({ entry }) => ({ ...entry })),
  };
  const bundle: CifraBundleFile = {
    format: 'cifra-bundle',
    version: 1,
    exportedAt: new Date().toISOString(),
    kind: 'setlist',
    setlists: [exportedSetlist],
    songs: exportedSongs,
  };
  return JSON.stringify(bundle, null, 2);
}

export function serializeLibraryBundle(setlists: Setlist[], songs: SongDocument[]): string {
  const normalizedSetlists = normalizeLibrarySetlists(setlists, songs).map((sl) => ({
    ...sl,
    entries: sl.entries?.map((e) => ({ ...e })) ?? [],
  }));
  const bundle: CifraBundleFile = {
    format: 'cifra-bundle',
    version: 1,
    exportedAt: new Date().toISOString(),
    kind: 'library',
    setlists: normalizedSetlists,
    songs: songs.map(sanitizeSongForExport),
  };
  return JSON.stringify(bundle, null, 2);
}

export function parseCifraBundle(rawText: string): CifraBundleFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Arquivo .cifra inválido (JSON malformado).');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Arquivo .cifra inválido.');
  }

  const obj = parsed as Partial<CifraBundleFile>;
  if (obj.format !== 'cifra-bundle' || !Array.isArray(obj.songs)) {
    throw new Error('Formato não reconhecido como arquivo do Cifra (.cifra).');
  }

  const validSongs = obj.songs.filter(
    (s): s is SongDocument =>
      Boolean(s && typeof s === 'object' && s.meta && Array.isArray(s.measures)),
  );
  if (validSongs.length === 0) {
    throw new Error('Nenhuma cifra válida encontrada no arquivo.');
  }

  const rawSetlists = Array.isArray(obj.setlists) ? obj.setlists : [];
  return {
    format: 'cifra-bundle',
    version: 1,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
    kind: obj.kind === 'setlist' || obj.kind === 'library' ? obj.kind : 'song',
    setlists: rawSetlists,
    songs: validSongs,
  };
}

/**
 * Remaps all imported song IDs and setlist IDs so importing into another Cifra instance
 * never overwrites existing songs, while preserving setlist ordering and per-playlist keys.
 */
export function prepareCifraBundleForImport(
  bundle: CifraBundleFile,
  existingSetlistCount: number,
  fallbackSetlistId: string,
): { setlists: Setlist[]; songs: SongDocument[] } {
  const now = Date.now();
  const idMap = new Map<string, string>();

  const importedSongs: SongDocument[] = bundle.songs.map((s, idx) => {
    const newId = genId('song');
    if (s.id) idMap.set(s.id, newId);
    return {
      ...JSON.parse(JSON.stringify(s)),
      id: newId,
      setlistId: fallbackSetlistId,
      order: idx,
      createdAt: s.createdAt || now,
      updatedAt: now,
    } as SongDocument;
  });

  const normalizedSourceSetlists = normalizeLibrarySetlists(bundle.setlists, bundle.songs);
  const importedSetlists: Setlist[] = normalizedSourceSetlists.map((sl, idx) => {
    const newSlId = genId('sl');
    const remappedEntries = (sl.entries ?? [])
      .map((entry) => {
        const mappedSongId = idMap.get(entry.songId);
        if (!mappedSongId) return null;
        return {
          songId: mappedSongId,
          ...(entry.targetKey ? { targetKey: entry.targetKey } : {}),
        };
      })
      .filter((e): e is NonNullable<typeof e> => e !== null);

    for (const entry of remappedEntries) {
      const target = importedSongs.find((s) => s.id === entry.songId);
      if (target) target.setlistId = newSlId;
    }

    return {
      id: newSlId,
      name: sl.name || `Setlist Importada ${idx + 1}`,
      order: existingSetlistCount + idx,
      collapsed: false,
      entries: remappedEntries,
      updatedAt: now,
    };
  });

  return {
    setlists: importedSetlists,
    songs: importedSongs,
  };
}
