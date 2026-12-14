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

export interface SyncedEntityMeta {
  contentHash: string;
  updatedAt: number;
  driveFileId: string;
  fileName: string;
}

export interface SyncTombstone {
  id: string;
  type: 'song' | 'setlist';
  deletedAt: number;
  driveFileId?: string;
}

export interface PersistedSyncState {
  key: 'google_drive_sync';
  accountEmail?: string;
  rootFolderId?: string;
  songsFolderId?: string;
  setlistsFolderId?: string;
  audioFolderId?: string;
  manifestFileId?: string;
  lastSyncedAt?: number;
  syncedSongs: Record<string, SyncedEntityMeta>;
  syncedSetlists: Record<string, SyncedEntityMeta>;
  tombstones: Record<string, SyncTombstone>;
  /** True only when the device was freshly seeded with factory demos and never edited by user */
  isPristineDemo?: boolean;
}

export function createEmptySyncState(): PersistedSyncState {
  return {
    key: 'google_drive_sync',
    syncedSongs: {},
    syncedSetlists: {},
    tombstones: {},
    isPristineDemo: false,
  };
}

class CifraDatabase extends Dexie {
  setlists!: Table<Setlist, string>;
  songs!: Table<SongDocument, string>;
  audioFiles!: Table<StoredAudioFile, string>;
  syncMeta!: Table<PersistedSyncState, string>;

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
    this.version(3).stores({
      setlists: 'id, order',
      songs: 'id, setlistId, order, updatedAt',
      audioFiles: 'songId, updatedAt',
      syncMeta: 'key',
    });
  }
}

export const cifraDb = new CifraDatabase();

let pendingDbChain: Promise<void> = Promise.resolve();

function enqueueDbOp<T>(fn: () => Promise<T>): Promise<T> {
  const run = pendingDbChain.then(fn, fn);
  pendingDbChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function flushPendingDbWrites(): Promise<void> {
  await pendingDbChain;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

export async function loadOrSeedLibrary(): Promise<{
  setlists: Setlist[];
  songs: SongDocument[];
}> {
  if (!hasIndexedDb()) return createDemoLibrary();
  try {
    // Use native bulk getAll() instead of secondary-index cursor (.orderBy('order')) which is
    // 10-30x slower in WebKit/WKWebView SQLite IndexedDB for thousands of songs.
    const [existingSetlists, existingSongs] = await Promise.all([
      cifraDb.setlists.toArray(),
      cifraDb.songs.toArray(),
    ]);
    existingSetlists.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    existingSongs.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    if (existingSetlists.length > 0 && existingSongs.length > 0) {
      return {
        setlists: normalizeLibrarySetlists(existingSetlists, existingSongs),
        songs: existingSongs,
      };
    }

    const demo = createDemoLibrary();
    await cifraDb.transaction('rw', cifraDb.setlists, cifraDb.songs, cifraDb.syncMeta, async () => {
      await cifraDb.setlists.bulkPut(demo.setlists);
      await cifraDb.songs.bulkPut(demo.songs);
      const existingMeta = await cifraDb.syncMeta.get('google_drive_sync');
      if (!existingMeta) {
        await cifraDb.syncMeta.put({
          ...createEmptySyncState(),
          isPristineDemo: true,
        });
      }
    });
    return demo;
  } catch {
    return createDemoLibrary();
  }
}

export async function loadSyncStateFromDb(): Promise<PersistedSyncState> {
  if (!hasIndexedDb()) return createEmptySyncState();
  try {
    const existing = await cifraDb.syncMeta.get('google_drive_sync');
    if (existing) {
      return {
        ...createEmptySyncState(),
        ...existing,
        syncedSongs: existing.syncedSongs ?? {},
        syncedSetlists: existing.syncedSetlists ?? {},
        tombstones: existing.tombstones ?? {},
      };
    }
    return createEmptySyncState();
  } catch {
    return createEmptySyncState();
  }
}

export async function saveSyncStateToDb(state: PersistedSyncState): Promise<void> {
  if (!hasIndexedDb()) return;
  return enqueueDbOp(async () => {
    try {
      await cifraDb.syncMeta.put({
        ...state,
        key: 'google_drive_sync',
      });
    } catch {
      // Graceful no-op
    }
  });
}

/**
 * Atomically commits the result of a sync cycle into `syncMeta` while preserving
 * any new tombstones (or newer re-deletions) recorded locally WHILE the sync cycle
 * was in flight over the network.
 */
export async function commitSyncCycleStateToDb(
  nextState: PersistedSyncState,
  processedTombstones: Record<string, SyncTombstone>,
): Promise<PersistedSyncState> {
  if (!hasIndexedDb()) {
    return { ...nextState, key: 'google_drive_sync' };
  }
  return enqueueDbOp(async () => {
    const latest = await loadSyncStateFromDb();
    const preservedTombstones: Record<string, SyncTombstone> = {
      ...(nextState.tombstones ?? {}),
    };
    for (const [id, latestTomb] of Object.entries(latest.tombstones ?? {})) {
      const processed = processedTombstones[id];
      if (!processed || latestTomb.deletedAt > processed.deletedAt) {
        preservedTombstones[id] = latestTomb;
      }
    }
    const merged: PersistedSyncState = {
      ...nextState,
      key: 'google_drive_sync',
      audioFolderId: nextState.audioFolderId ?? latest.audioFolderId,
      tombstones: preservedTombstones,
    };
    try {
      await cifraDb.syncMeta.put(merged);
    } catch {
      // Graceful no-op
    }
    return merged;
  });
}

/**
 * Updates only Drive folder pointers on the latest `syncMeta` record without
 * overwriting `syncedSongs`, `syncedSetlists`, or `tombstones` created concurrently.
 */
export async function patchSyncFolderIdsInDb(
  patch: Partial<
    Pick<PersistedSyncState, 'rootFolderId' | 'songsFolderId' | 'setlistsFolderId' | 'audioFolderId'>
  >,
): Promise<void> {
  if (!hasIndexedDb()) return;
  return enqueueDbOp(async () => {
    try {
      const latest = await loadSyncStateFromDb();
      const updated: PersistedSyncState = {
        ...latest,
        key: 'google_drive_sync',
        ...(patch.rootFolderId !== undefined ? { rootFolderId: patch.rootFolderId } : {}),
        ...(patch.songsFolderId !== undefined ? { songsFolderId: patch.songsFolderId } : {}),
        ...(patch.setlistsFolderId !== undefined ? { setlistsFolderId: patch.setlistsFolderId } : {}),
        ...(patch.audioFolderId !== undefined ? { audioFolderId: patch.audioFolderId } : {}),
      };
      await cifraDb.syncMeta.put(updated);
    } catch {
      // Graceful no-op
    }
  });
}

export async function clearSyncMetadataForLogout(): Promise<void> {
  if (!hasIndexedDb()) return;
  return enqueueDbOp(async () => {
    try {
      // Keeps local songs, setlists, and audio files 100% intact!
      await cifraDb.syncMeta.put({
        ...createEmptySyncState(),
        isPristineDemo: false,
      });
    } catch {
      // Graceful no-op
    }
  });
}

async function markLibraryModifiedAndClearTombstone(entityId: string): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    const current = await loadSyncStateFromDb();
    let changed = false;
    if (current.isPristineDemo) {
      current.isPristineDemo = false;
      changed = true;
    }
    if (current.tombstones[entityId]) {
      delete current.tombstones[entityId];
      changed = true;
    }
    if (changed) {
      await cifraDb.syncMeta.put(current);
    }
  } catch {
    // Graceful no-op
  }
}

async function recordSyncTombstone(id: string, type: 'song' | 'setlist'): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    const current = await loadSyncStateFromDb();
    const prevMeta =
      type === 'song' ? current.syncedSongs[id] : current.syncedSetlists[id];
    current.isPristineDemo = false;
    current.tombstones[id] = {
      id,
      type,
      deletedAt: Date.now(),
      driveFileId: prevMeta?.driveFileId,
    };
    await cifraDb.syncMeta.put(current);
  } catch {
    // Graceful no-op
  }
}

export async function saveSongToDb(song: SongDocument): Promise<void> {
  if (!hasIndexedDb()) return;
  return enqueueDbOp(async () => {
    try {
      await cifraDb.songs.put(song);
      await markLibraryModifiedAndClearTombstone(song.id);
    } catch {
      // Graceful no-op when IndexedDB is unavailable
    }
  });
}

export async function saveSongsToDb(songs: SongDocument[]): Promise<void> {
  if (!hasIndexedDb() || songs.length === 0) return;
  return enqueueDbOp(async () => {
    try {
      // Chunked bulk writes: one transaction per 250 songs instead of one per song
      for (let i = 0; i < songs.length; i += 250) {
        await cifraDb.songs.bulkPut(songs.slice(i, i + 250));
      }
      const existing = await loadSyncStateFromDb();
      let changed = Boolean(existing.isPristineDemo);
      const nextTombstones = { ...(existing.tombstones ?? {}) };
      for (const s of songs) {
        if (nextTombstones[s.id]) {
          delete nextTombstones[s.id];
          changed = true;
        }
      }
      if (changed) {
        await cifraDb.syncMeta.put({
          ...existing,
          key: 'google_drive_sync',
          isPristineDemo: false,
          tombstones: nextTombstones,
        });
      }
    } catch {
      // Graceful no-op
    }
  });
}

export async function deleteSongFromDb(songId: string): Promise<void> {
  if (!hasIndexedDb()) return;
  return enqueueDbOp(async () => {
    try {
      await cifraDb.transaction('rw', cifraDb.songs, cifraDb.audioFiles, async () => {
        await cifraDb.songs.delete(songId);
        await cifraDb.audioFiles.delete(songId);
      });
      await recordSyncTombstone(songId, 'song');
    } catch {
      // Graceful no-op
    }
  });
}

export async function saveSetlistToDb(
  setlist: Setlist,
  options: { uiOnly?: boolean } = {},
): Promise<void> {
  if (!hasIndexedDb()) return;
  return enqueueDbOp(async () => {
    try {
      await cifraDb.setlists.put(setlist);
      if (!options.uiOnly) {
        await markLibraryModifiedAndClearTombstone(setlist.id);
      }
    } catch {
      // Graceful no-op
    }
  });
}

export async function deleteSetlistFromDb(setlistId: string): Promise<void> {
  if (!hasIndexedDb()) return;
  return enqueueDbOp(async () => {
    try {
      // Deleting a playlist keeps all songs intact in "Todas as músicas" and other setlists
      await cifraDb.setlists.delete(setlistId);
      await recordSyncTombstone(setlistId, 'setlist');
    } catch {
      // Graceful no-op
    }
  });
}

export async function replaceSyncedLibraryInDb(
  setlists: Setlist[],
  songs: SongDocument[],
  deletedSongIds: string[],
  deletedSetlistIds: string[],
): Promise<void> {
  if (!hasIndexedDb()) return;
  return enqueueDbOp(async () => {
    try {
      if (deletedSongIds.length > 0 || deletedSetlistIds.length > 0 || setlists.length > 0) {
        await cifraDb.transaction('rw', cifraDb.setlists, cifraDb.songs, cifraDb.audioFiles, async () => {
          if (deletedSongIds.length > 0) {
            await cifraDb.songs.bulkDelete(deletedSongIds);
            await cifraDb.audioFiles.bulkDelete(deletedSongIds);
          }
          if (deletedSetlistIds.length > 0) {
            await cifraDb.setlists.bulkDelete(deletedSetlistIds);
          }
          if (setlists.length > 0) {
            await cifraDb.setlists.bulkPut(setlists);
          }
        });
      }
      // Write changed songs in bounded chunks so large initial downloads never lock IndexedDB
      for (let i = 0; i < songs.length; i += 250) {
        await cifraDb.songs.bulkPut(songs.slice(i, i + 250));
      }
    } catch {
      // Graceful no-op
    }
  });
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
