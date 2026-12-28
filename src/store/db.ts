import Dexie, { type Table } from 'dexie';
import type { Setlist, SongDocument } from '../core/model/types';
import { createDemoLibrary, normalizeLibrarySetlists } from '../core/model/defaults';

export interface StoredAudioFile {
  songId: string;
  localAudioId: string;
  fileName: string;
  mimeType: string;
  bytes: ArrayBuffer;
  /** Cached byte length so storage inspection never requires loading multiple ArrayBuffers at once */
  sizeBytes?: number;
  /** 'drive' when downloaded from Google Drive cache; 'local' when attached locally on this device */
  origin?: 'drive' | 'local';
  updatedAt: number;
}

export interface LocalStorageUsageStats {
  songCount: number;
  songsBytes: number;
  audioCount: number;
  audioBytes: number;
  evictableAudioCount: number;
  evictableAudioBytes: number;
}

export interface StoredAudioEvictionCandidate {
  songId: string;
  sizeBytes: number;
  updatedAt: number;
  origin?: 'drive' | 'local';
}

export interface AudioCacheEvictionResult {
  evictedSongIds: string[];
  evictedBytes: number;
  remainingBytes: number;
  remainingCount: number;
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

const localAudioStorageListeners = new Set<() => void>();

export function subscribeLocalAudioStorageChange(listener: () => void): () => void {
  localAudioStorageListeners.add(listener);
  return () => {
    localAudioStorageListeners.delete(listener);
  };
}

function notifyLocalAudioStorageChange(): void {
  localAudioStorageListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore listener error
    }
  });
}

const AUDIO_LAST_PLAYED_STORAGE_KEY = 'cifra_audio_last_played_v1';

export function loadAudioLastPlayedMap(): Record<string, number> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(AUDIO_LAST_PLAYED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function recordAudioPlayedAt(songId: string, now = Date.now()): void {
  if (!songId) return;
  try {
    if (typeof localStorage === 'undefined') return;
    const map = loadAudioLastPlayedMap();
    map[songId] = now;
    localStorage.setItem(AUDIO_LAST_PLAYED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export function clearAudioLastPlayedForTests(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(AUDIO_LAST_PLAYED_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length * 2;
}

/**
 * Pure deterministic LRU eviction planner:
 * - Protects `protectSongId` (the file currently being downloaded/played).
 * - Protects local-only files with no Google Drive backup against permanent data loss
 *   (only evicts `origin === 'drive'`, songs present in `driveBackedSongIds`, or orphaned
 *   cache records whose song no longer exists in `existingSongIds`).
 * - Evicts the least-recently-played files first (`max(updatedAt, lastPlayedBySongId[songId])`),
 *   freeing just enough space so `remainingBytes + incomingBytes <= maxBytes`.
 */
export function selectAudioFilesToEvictForLimit(
  entries: StoredAudioEvictionCandidate[],
  options: {
    maxBytes: number;
    incomingBytes: number;
    protectSongId?: string;
    lastPlayedBySongId?: Record<string, number>;
    driveBackedSongIds?: Set<string>;
    existingSongIds?: Set<string>;
  },
): AudioCacheEvictionResult {
  const {
    maxBytes,
    incomingBytes,
    protectSongId,
    lastPlayedBySongId = {},
    driveBackedSongIds,
    existingSongIds,
  } = options;

  const safeMaxBytes = Math.max(0, maxBytes);
  const safeIncoming = Math.max(0, incomingBytes);

  // Exclude protectSongId from current total because it is about to be replaced/written with incomingBytes
  const others = entries.filter((e) => e.songId !== protectSongId);
  let totalBytes = others.reduce((acc, e) => acc + Math.max(0, e.sizeBytes), 0);
  let remainingCount = others.length;

  if (totalBytes + safeIncoming <= safeMaxBytes) {
    return {
      evictedSongIds: [],
      evictedBytes: 0,
      remainingBytes: totalBytes,
      remainingCount,
    };
  }

  const isEvictable = (entry: StoredAudioEvictionCandidate): boolean => {
    if (entry.origin === 'drive') return true;
    if (driveBackedSongIds?.has(entry.songId)) return true;
    if (existingSongIds && !existingSongIds.has(entry.songId)) return true;
    return false;
  };

  const candidates = others
    .filter(isEvictable)
    .map((entry) => ({
      entry,
      lastUsedAt: Math.max(entry.updatedAt || 0, lastPlayedBySongId[entry.songId] || 0),
    }))
    .sort((a, b) => {
      if (a.lastUsedAt !== b.lastUsedAt) return a.lastUsedAt - b.lastUsedAt;
      if (a.entry.updatedAt !== b.entry.updatedAt) return a.entry.updatedAt - b.entry.updatedAt;
      return a.entry.songId.localeCompare(b.entry.songId);
    });

  const evictedSongIds: string[] = [];
  let evictedBytes = 0;

  for (const { entry } of candidates) {
    if (totalBytes + safeIncoming <= safeMaxBytes) break;
    const sz = Math.max(0, entry.sizeBytes);
    evictedSongIds.push(entry.songId);
    evictedBytes += sz;
    totalBytes = Math.max(0, totalBytes - sz);
    remainingCount = Math.max(0, remainingCount - 1);
  }

  return {
    evictedSongIds,
    evictedBytes,
    remainingBytes: totalBytes,
    remainingCount,
  };
}

/**
 * Inspects local device storage usage for charts (`cifraDb.songs`) and local audio files (`cifraDb.audioFiles`).
 * Uses sequential IndexedDB cursors (`.each()`) so even gigabytes of cached audio never spike RAM.
 */
export async function getLocalStorageUsage(options?: {
  fallbackSongs?: SongDocument[];
  driveBackedSongIds?: Set<string>;
  existingSongIds?: Set<string>;
}): Promise<LocalStorageUsageStats> {
  const fallbackSongs = options?.fallbackSongs ?? [];
  const driveBackedSongIds = options?.driveBackedSongIds;
  const existingSongIds = options?.existingSongIds;

  let songCount = 0;
  let songsBytes = 0;
  let audioCount = 0;
  let audioBytes = 0;
  let evictableAudioCount = 0;
  let evictableAudioBytes = 0;

  if (!hasIndexedDb()) {
    for (const song of fallbackSongs) {
      songCount += 1;
      songsBytes += utf8ByteLength(JSON.stringify(song));
    }
    return {
      songCount,
      songsBytes,
      audioCount,
      audioBytes,
      evictableAudioCount,
      evictableAudioBytes,
    };
  }

  try {
    await cifraDb.songs.each((song) => {
      songCount += 1;
      songsBytes += utf8ByteLength(JSON.stringify(song));
    });
    if (songCount === 0 && fallbackSongs.length > 0) {
      for (const song of fallbackSongs) {
        songCount += 1;
        songsBytes += utf8ByteLength(JSON.stringify(song));
      }
    }
    await cifraDb.audioFiles.each((rec) => {
      const sz =
        typeof rec.sizeBytes === 'number' && Number.isFinite(rec.sizeBytes) && rec.sizeBytes >= 0
          ? rec.sizeBytes
          : rec.bytes?.byteLength ?? 0;
      audioCount += 1;
      audioBytes += sz;
      const canEvict =
        rec.origin === 'drive' ||
        Boolean(driveBackedSongIds?.has(rec.songId)) ||
        Boolean(existingSongIds && !existingSongIds.has(rec.songId));
      if (canEvict) {
        evictableAudioCount += 1;
        evictableAudioBytes += sz;
      }
    });
  } catch {
    if (songCount === 0 && fallbackSongs.length > 0) {
      for (const song of fallbackSongs) {
        songCount += 1;
        songsBytes += utf8ByteLength(JSON.stringify(song));
      }
    }
  }

  return {
    songCount,
    songsBytes,
    audioCount,
    audioBytes,
    evictableAudioCount,
    evictableAudioBytes,
  };
}

/**
 * Enforces the user's local audio cache limit before persisting a newly downloaded Drive audio,
 * evicting the least-recently-played Drive-backed audio files from IndexedDB.
 */
export async function evictOldestLocalAudiosForLimit(options: {
  maxBytes: number;
  incomingBytes: number;
  protectSongId?: string;
  driveBackedSongIds?: Set<string>;
  existingSongIds?: Set<string>;
  lastPlayedBySongId?: Record<string, number>;
}): Promise<AudioCacheEvictionResult> {
  if (!hasIndexedDb()) {
    return {
      evictedSongIds: [],
      evictedBytes: 0,
      remainingBytes: 0,
      remainingCount: 0,
    };
  }

  const entries: StoredAudioEvictionCandidate[] = [];
  try {
    await cifraDb.audioFiles.each((rec) => {
      entries.push({
        songId: rec.songId,
        sizeBytes:
          typeof rec.sizeBytes === 'number' && Number.isFinite(rec.sizeBytes) && rec.sizeBytes >= 0
            ? rec.sizeBytes
            : rec.bytes?.byteLength ?? 0,
        updatedAt: rec.updatedAt ?? 0,
        origin: rec.origin,
      });
    });
  } catch {
    return {
      evictedSongIds: [],
      evictedBytes: 0,
      remainingBytes: 0,
      remainingCount: 0,
    };
  }

  const plan = selectAudioFilesToEvictForLimit(entries, {
    maxBytes: options.maxBytes,
    incomingBytes: options.incomingBytes,
    protectSongId: options.protectSongId,
    lastPlayedBySongId: options.lastPlayedBySongId ?? loadAudioLastPlayedMap(),
    driveBackedSongIds: options.driveBackedSongIds,
    existingSongIds: options.existingSongIds,
  });

  if (plan.evictedSongIds.length > 0) {
    try {
      await cifraDb.audioFiles.bulkDelete(plan.evictedSongIds);
      notifyLocalAudioStorageChange();
    } catch {
      // Graceful no-op
    }
  }

  return plan;
}

export async function saveAudioFileToDb(
  songId: string,
  localAudioId: string,
  fileName: string,
  mimeType: string,
  bytes: ArrayBuffer,
  options: { origin?: 'drive' | 'local'; updatedAt?: number } = {},
): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await cifraDb.audioFiles.put({
      songId,
      localAudioId,
      fileName,
      mimeType,
      bytes,
      sizeBytes: bytes.byteLength,
      origin: options.origin ?? 'local',
      updatedAt: options.updatedAt ?? Date.now(),
    });
    notifyLocalAudioStorageChange();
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
    notifyLocalAudioStorageChange();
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
