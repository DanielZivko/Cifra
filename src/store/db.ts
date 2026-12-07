import Dexie, { type Table } from 'dexie';
import type { Setlist, SongDocument } from '../core/model/types';
import { createDemoLibrary, normalizeLibrarySetlists } from '../core/model/defaults';

export interface StoredAudioFile {
  songId: string;
  localAudioId: string;
  fileName: string;
  mimeType: string;
  bytes: ArrayBuffer;
  updatedAt: number;
}

class CifraDatabase extends Dexie {
  setlists!: Table<Setlist, string>;
  songs!: Table<SongDocument, string>;
  audioFiles!: Table<StoredAudioFile, string>;

  constructor() {
    super('CifraDB_v1');
    this.version(1).stores({
      setlists: 'id, order',
      songs: 'id, setlistId, order, updatedAt',
    });
    this.version(2).stores({
      setlists: 'id, order',
      songs: 'id, setlistId, order, updatedAt',
      audioFiles: 'songId, updatedAt',
    });
  }
}

export const cifraDb = new CifraDatabase();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

export async function loadOrSeedLibrary(): Promise<{
  setlists: Setlist[];
  songs: SongDocument[];
}> {
  if (!hasIndexedDb()) return createDemoLibrary();
  try {
    const existingSetlists = await cifraDb.setlists.orderBy('order').toArray();
    const existingSongs = await cifraDb.songs.orderBy('order').toArray();

    if (existingSetlists.length > 0 && existingSongs.length > 0) {
      return {
        setlists: normalizeLibrarySetlists(existingSetlists, existingSongs),
        songs: existingSongs,
      };
    }

    const demo = createDemoLibrary();
    await cifraDb.transaction('rw', cifraDb.setlists, cifraDb.songs, async () => {
      await cifraDb.setlists.bulkPut(demo.setlists);
      await cifraDb.songs.bulkPut(demo.songs);
    });
    return demo;
  } catch {
    return createDemoLibrary();
  }
}

export async function saveSongToDb(song: SongDocument): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await cifraDb.songs.put(song);
  } catch {
    // Graceful no-op when IndexedDB is unavailable
  }
}

export async function deleteSongFromDb(songId: string): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await cifraDb.transaction('rw', cifraDb.songs, cifraDb.audioFiles, async () => {
      await cifraDb.songs.delete(songId);
      await cifraDb.audioFiles.delete(songId);
    });
  } catch {
    // Graceful no-op
  }
}

export async function saveSetlistToDb(setlist: Setlist): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await cifraDb.setlists.put(setlist);
  } catch {
    // Graceful no-op
  }
}

export async function deleteSetlistFromDb(setlistId: string): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    // Deleting a playlist keeps all songs intact in "Todas as músicas" and other setlists
    await cifraDb.setlists.delete(setlistId);
  } catch {
    // Graceful no-op
  }
}

export async function saveAudioFileToDb(
  songId: string,
  localAudioId: string,
  fileName: string,
  mimeType: string,
  bytes: ArrayBuffer,
): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await cifraDb.audioFiles.put({
      songId,
      localAudioId,
      fileName,
      mimeType,
      bytes,
      updatedAt: Date.now(),
    });
  } catch {
    // Graceful no-op
  }
}

export async function loadAudioFileFromDb(songId: string): Promise<StoredAudioFile | null> {
  if (!hasIndexedDb()) return null;
  try {
    return (await cifraDb.audioFiles.get(songId)) ?? null;
  } catch {
    return null;
  }
}

export async function deleteAudioFileFromDb(songId: string): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await cifraDb.audioFiles.delete(songId);
  } catch {
    // Graceful no-op
  }
}

const ACTIVE_SONG_STORAGE_KEY = 'cifra_active_song_id';

export function saveLastActiveSongId(songId: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ACTIVE_SONG_STORAGE_KEY, songId);
    }
  } catch {
    // ignore storage errors
  }
}

export function loadLastActiveSongId(): string | null {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(ACTIVE_SONG_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return null;
}
