import { describe, expect, it, vi } from 'vitest';
import { createDemoLibrary, createNewSong } from '../src/core/model/defaults';
import type { Setlist, SongDocument } from '../src/core/model/types';
import {
  clearAudioLastPlayedForTests,
  createEmptySyncState,
  getLocalStorageUsage,
  loadAudioLastPlayedMap,
  recordAudioPlayedAt,
  selectAudioFilesToEvictForLimit,
  type PersistedSyncState,
} from '../src/store/db';
import {
  clampLocalAudioLimitMb,
  DEFAULT_LOCAL_AUDIO_LIMIT_MB,
  formatAudioLimitMb,
  LOCAL_AUDIO_LIMIT_MAX_MB,
  LOCAL_AUDIO_LIMIT_MIN_MB,
  localAudioLimitMbToStopIndex,
} from '../src/store/useSettingsStore';
import {
  DRIVE_MANIFEST_FILENAME,
  GoogleDriveClient,
  type DriveBinaryFileInfo,
  type DriveFolderLayout,
  type DriveSyncManifest,
  type DriveSyncStorage,
} from '../src/sync/googleDriveClient';
import {
  buildDriveAudioFileName,
  computeAudioBytesHash,
  downloadDriveAudioForSong,
  isCachedAudioValidForSong,
  isIncompleteAudioBuffer,
  isSuspiciousRemoteAudioSize,
  syncLocalAndYouTubeAudiosToDrive,
  trashAllDriveAudioFiles,
} from '../src/sync/audioDriveSync';
import {
  ensureYouTubeMp3Cached,
  resetYtCacheManagerForTests,
} from '../src/audio/ytCacheManager';
import {
  computeCanonicalHash,
  computeMusicalContentHashIgnoringVersion,
  computeSetlistSyncHash,
  computeSongSyncHash,
  parseSetlistFromDrive,
  parseSongFromDrive,
  preserveLocalAudioOnMerge,
  reconcileSyncResultWithLiveState,
  runDriveSyncCycle,
  serializeSetlistForDrive,
  stripLocalOnlyAudio,
} from '../src/sync/syncEngine';
import { getValidGoogleAccessToken, type GoogleAuthSession } from '../src/sync/googleAuth';

/**
 * Complete in-memory simulation of Google Drive (`Meu Drive/Cifra`) for deterministic multi-device tests.
 */
class MockGoogleDriveStorage implements DriveSyncStorage {
  private seq = 1;
  files = new Map<
    string,
    { id: string; parentId: string; name: string; content: string; trashed: boolean }
  >();
  layout: DriveFolderLayout | null = null;
  manifestFileId: string | undefined;

  writeManifestCalls = 0;
  upsertCalls = 0;
  downloadCalls = 0;
  trashCalls = 0;

  async ensureFolderLayout(): Promise<DriveFolderLayout> {
    if (!this.layout) {
      this.layout = {
        rootFolderId: 'folder_root_cifra',
        songsFolderId: 'folder_songs',
        setlistsFolderId: 'folder_setlists',
      };
    }
    return this.layout;
  }

  async readManifest(): Promise<{ fileId: string; manifest: DriveSyncManifest } | null> {
    if (!this.manifestFileId) return null;
    const f = this.files.get(this.manifestFileId);
    if (!f || f.trashed) return null;
    return {
      fileId: f.id,
      manifest: JSON.parse(f.content) as DriveSyncManifest,
    };
  }

  async writeManifest(
    rootFolderId: string,
    existingFileId: string | undefined,
    manifest: DriveSyncManifest,
  ): Promise<string> {
    this.writeManifestCalls += 1;
    const id = existingFileId || `file_manifest_${this.seq++}`;
    this.files.set(id, {
      id,
      parentId: rootFolderId,
      name: DRIVE_MANIFEST_FILENAME,
      content: JSON.stringify(manifest),
      trashed: false,
    });
    this.manifestFileId = id;
    return id;
  }

  async upsertJsonFile(
    parentFolderId: string,
    existingFileId: string | undefined,
    fileName: string,
    jsonContent: string,
  ): Promise<{ fileId: string; fileName: string }> {
    this.upsertCalls += 1;
    const id = existingFileId && this.files.has(existingFileId)
      ? existingFileId
      : `drive_file_${this.seq++}`;
    this.files.set(id, {
      id,
      parentId: parentFolderId,
      name: fileName,
      content: jsonContent,
      trashed: false,
    });
    return { fileId: id, fileName };
  }

  async downloadJsonFile(fileId: string): Promise<string> {
    this.downloadCalls += 1;
    const f = this.files.get(fileId);
    if (!f || f.trashed) {
      throw new Error(`Mock Drive 404: ${fileId}`);
    }
    return f.content;
  }

  async trashFile(fileId: string): Promise<void> {
    this.trashCalls += 1;
    const f = this.files.get(fileId);
    if (f) {
      f.trashed = true;
    }
  }
}

function makeSong(id: string, title: string, chord: string, updatedAt: number): SongDocument {
  const s = createNewSong('sl_1', 0, title, 'Samba');
  s.id = id;
  s.updatedAt = updatedAt;
  s.createdAt = updatedAt - 1000;
  s.measures[0].slots[0].rawText = chord;
  return s;
}

function makeSetlist(id: string, name: string, songIds: string[]): Setlist {
  return {
    id,
    name,
    order: 0,
    collapsed: false,
    entries: songIds.map((songId) => ({ songId })),
  };
}

describe('Google Drive Sync Engine (Meu Drive/Cifra)', () => {
  it('uploads initial library to empty Drive and performs zero writes on subsequent idle sync', async () => {
    const drive = new MockGoogleDriveStorage();
    const songA = makeSong('song_a', 'O Amanhã', 'A7M', 1_000);
    songA.audio = {
      sourceType: 'youtube',
      url: 'https://youtu.be/dQw4w9WgXcQ',
      videoId: 'dQw4w9WgXcQ',
    };
    const sl1 = makeSetlist('sl_1', 'Samba Silvanei', ['song_a']);

    const first = await runDriveSyncCycle({
      localSongs: [songA],
      localSetlists: [sl1],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 2_000,
    });

    expect(first.uploadedCount).toBe(2); // 1 song + 1 setlist
    expect(first.downloadedCount).toBe(0);
    expect(first.conflicts).toHaveLength(0);
    expect(drive.writeManifestCalls).toBe(1);

    // Verify uploaded .cifra keeps YouTube URL cleanly
    const uploadedEntry = Object.values(first.nextSyncState.syncedSongs)[0];
    expect(uploadedEntry.fileName).toBe('O_Amanha__song_a.cifra');
    const rawOnDrive = await drive.downloadJsonFile(uploadedEntry.driveFileId);
    const parsedFromDrive = parseSongFromDrive(rawOnDrive);
    expect(parsedFromDrive.audio?.sourceType).toBe('youtube');
    expect(parsedFromDrive.audio?.videoId).toBe('dQw4w9WgXcQ');

    // Second idle sync -> literally 0 uploads, 0 downloads, 0 manifest writes!
    const prevUpserts = drive.upsertCalls;
    const prevManifestWrites = drive.writeManifestCalls;
    const second = await runDriveSyncCycle({
      localSongs: first.songs,
      localSetlists: first.setlists,
      syncState: first.nextSyncState,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 3_000,
    });

    expect(second.uploadedCount).toBe(0);
    expect(second.downloadedCount).toBe(0);
    expect(second.changedLocal).toBe(false);
    expect(second.changedRemote).toBe(false);
    expect(drive.upsertCalls).toBe(prevUpserts);
    expect(drive.writeManifestCalls).toBe(prevManifestWrites);
  });

  it('replaces untouched factory demo library on a brand-new device with Drive library on first login', async () => {
    const drive = new MockGoogleDriveStorage();
    const realSong = makeSong('song_real', 'Trem das Onze', 'Am7', 5_000);
    const realSetlist = makeSetlist('sl_real', 'Show Sábado', ['song_real']);

    // Device 1 uploads real library
    await runDriveSyncCycle({
      localSongs: [realSong],
      localSetlists: [realSetlist],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 5_000,
    });

    // Device 2 starts pristine with factory demo library
    const demo = createDemoLibrary();
    const pristineSyncState: PersistedSyncState = {
      ...createEmptySyncState(),
      isPristineDemo: true,
    };

    const dev2 = await runDriveSyncCycle({
      localSongs: demo.songs,
      localSetlists: demo.setlists,
      syncState: pristineSyncState,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 6_000,
    });

    expect(dev2.songs.map((s) => s.id)).toEqual(['song_real']);
    expect(dev2.setlists.map((sl) => sl.id)).toEqual(['sl_real']);
    expect(dev2.deletedSongIds).toContain(demo.songs[0].id);
    expect(dev2.nextSyncState.isPristineDemo).toBe(false);
  });

  it('cleanly merges offline edits to DIFFERENT songs across two devices without conflicts', async () => {
    const drive = new MockGoogleDriveStorage();
    const s1 = makeSong('song_1', 'Música 1', 'C7M', 1_000);
    const s2 = makeSong('song_2', 'Música 2', 'G7M', 1_000);
    const sl = makeSetlist('sl_1', 'Repertório', ['song_1', 'song_2']);

    // Initial sync on Mac
    const mac1 = await runDriveSyncCycle({
      localSongs: [s1, s2],
      localSetlists: [sl],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 1_000,
    });

    // Initial sync on iPad
    const ipad1 = await runDriveSyncCycle({
      localSongs: [],
      localSetlists: [],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 1_100,
    });

    // Offline: Mac edits song_1, iPad edits song_2
    const macSongs = mac1.songs.map((s) =>
      s.id === 'song_1'
        ? { ...JSON.parse(JSON.stringify(s)), updatedAt: 2_000 }
        : s,
    );
    macSongs.find((s) => s.id === 'song_1')!.measures[0].slots[0].rawText = 'Dm7';

    const ipadSongs = ipad1.songs.map((s) =>
      s.id === 'song_2'
        ? { ...JSON.parse(JSON.stringify(s)), updatedAt: 2_500 }
        : s,
    );
    ipadSongs.find((s) => s.id === 'song_2')!.measures[0].slots[0].rawText = 'Em7';

    // Mac syncs first, then iPad syncs, then Mac pulls
    const mac2 = await runDriveSyncCycle({
      localSongs: macSongs,
      localSetlists: mac1.setlists,
      syncState: mac1.nextSyncState,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 3_000,
    });
    expect(mac2.conflicts).toHaveLength(0);

    const ipad2 = await runDriveSyncCycle({
      localSongs: ipadSongs,
      localSetlists: ipad1.setlists,
      syncState: ipad1.nextSyncState,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 3_500,
    });
    expect(ipad2.conflicts).toHaveLength(0);
    expect(ipad2.songs.find((s) => s.id === 'song_1')?.measures[0].slots[0].rawText).toBe('Dm7');
    expect(ipad2.songs.find((s) => s.id === 'song_2')?.measures[0].slots[0].rawText).toBe('Em7');
  });

  it('preserves BOTH offline edits to the SAME song by keeping newer as primary and creating a Conflito DD/MM version', async () => {
    const drive = new MockGoogleDriveStorage();
    const s1 = makeSong('song_1', 'Samba pras Moças', 'D7M', 1_000);
    const sl = makeSetlist('sl_1', 'Samba', ['song_1']);

    const mac1 = await runDriveSyncCycle({
      localSongs: [s1],
      localSetlists: [sl],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 1_000,
    });
    const ipad1 = await runDriveSyncCycle({
      localSongs: [],
      localSetlists: [],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 1_100,
    });

    // Mac edits offline at t=10_000 (older)
    const macEdited: SongDocument = JSON.parse(JSON.stringify(mac1.songs[0]));
    macEdited.measures[0].slots[0].rawText = 'F7M';
    macEdited.updatedAt = Date.UTC(2026, 11, 7, 10, 0, 0);

    await runDriveSyncCycle({
      localSongs: [macEdited],
      localSetlists: mac1.setlists,
      syncState: mac1.nextSyncState,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: Date.UTC(2026, 11, 7, 10, 1, 0),
    });

    // iPad ALSO edited offline at t=12_000 (newer!)
    const ipadEdited: SongDocument = JSON.parse(JSON.stringify(ipad1.songs[0]));
    ipadEdited.measures[0].slots[0].rawText = 'Bb7M';
    ipadEdited.updatedAt = Date.UTC(2026, 11, 7, 12, 0, 0);

    const ipadSync = await runDriveSyncCycle({
      localSongs: [ipadEdited],
      localSetlists: ipad1.setlists,
      syncState: ipad1.nextSyncState,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: Date.UTC(2026, 11, 7, 12, 5, 0),
    });

    // Zero data loss: newer iPad edit stays primary, Mac edit becomes independent conflict version!
    expect(ipadSync.conflicts).toHaveLength(1);
    expect(ipadSync.conflicts[0].conflictVersionLabel).toMatch(/^Conflito \d{2}\/\d{2}$/);
    expect(ipadSync.songs).toHaveLength(2);

    const primary = ipadSync.songs.find((s) => s.id === 'song_1')!;
    const conflictCopy = ipadSync.songs.find((s) => s.id !== 'song_1')!;
    expect(primary.measures[0].slots[0].rawText).toBe('Bb7M');
    expect(conflictCopy.measures[0].slots[0].rawText).toBe('F7M');
    expect(conflictCopy.meta.version).toBe(ipadSync.conflicts[0].conflictVersionLabel);
  });

  it('propagates deletions via tombstones and moves remote file to Google Drive Trash', async () => {
    const drive = new MockGoogleDriveStorage();
    const s1 = makeSong('song_del', 'Para Excluir', 'C7', 1_000);
    const s2 = makeSong('song_keep', 'Para Manter', 'G7', 1_000);
    const sl = makeSetlist('sl_1', 'Set', ['song_del', 'song_keep']);

    const mac1 = await runDriveSyncCycle({
      localSongs: [s1, s2],
      localSetlists: [sl],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 1_000,
    });
    const phone1 = await runDriveSyncCycle({
      localSongs: [],
      localSetlists: [],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 1_100,
    });

    // Mac deletes song_del -> records tombstone
    const delFileId = mac1.nextSyncState.syncedSongs['song_del'].driveFileId;
    const macStateWithTombstone: PersistedSyncState = {
      ...mac1.nextSyncState,
      tombstones: {
        song_del: {
          id: 'song_del',
          type: 'song',
          deletedAt: 5_000,
          driveFileId: delFileId,
        },
      },
    };

    const mac2 = await runDriveSyncCycle({
      localSongs: [s2],
      localSetlists: [makeSetlist('sl_1', 'Set', ['song_keep'])],
      syncState: macStateWithTombstone,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 5_100,
    });

    expect(mac2.trashedRemoteCount).toBe(1);
    expect(drive.files.get(delFileId)?.trashed).toBe(true);

    // Phone syncs -> automatically deletes song_del locally
    const phone2 = await runDriveSyncCycle({
      localSongs: phone1.songs,
      localSetlists: phone1.setlists,
      syncState: phone1.nextSyncState,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 5_500,
    });

    expect(phone2.deletedLocalCount).toBe(1);
    expect(phone2.songs.map((s) => s.id)).toEqual(['song_keep']);
    expect(phone2.deletedSongIds).toContain('song_del');
  });

  it('strips local MP3 blob metadata when uploading and preserves device-local audio on incoming updates', () => {
    const local = makeSong('song_audio', 'Com Áudio Local', 'Am7', 1_000);
    local.audio = {
      sourceType: 'local',
      url: '',
      localAudioId: 'blob_123',
      localFileName: 'ensaio.mp3',
    };

    const stripped = stripLocalOnlyAudio(local);
    expect(stripped.audio).toBeUndefined();

    // Hashing ignores localAudioId so local audio attachments don't trigger unnecessary cloud uploads
    const cleanCopy: SongDocument = JSON.parse(JSON.stringify(local));
    delete cleanCopy.audio;
    expect(computeSongSyncHash(local)).toBe(computeSongSyncHash(cleanCopy));

    // Remote chord update preserves the local MP3 attachment on this device
    const remote = makeSong('song_audio', 'Com Áudio Local', 'Dm7', 2_000);
    const merged = preserveLocalAudioOnMerge(remote, local);
    expect(merged.measures[0].slots[0].rawText).toBe('Dm7');
    expect(merged.audio?.sourceType).toBe('local');
    expect(merged.audio?.localAudioId).toBe('blob_123');
    expect(merged.audio?.localFileName).toBe('ensaio.mp3');
  });

  it('refreshes expiring OAuth tokens automatically and retries Drive API once on HTTP 401', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: 'fresh_token_abc',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const expiredSession: GoogleAuthSession = {
      accessToken: 'stale_token',
      refreshToken: 'refresh_xyz',
      expiresAt: Date.now() - 10_000,
      scope: 'openid email profile https://www.googleapis.com/auth/drive.file',
      platform: 'macos',
      clientId: 'test-client-id',
      user: { email: 'musico@gmail.com', name: 'Músico' },
    };

    const res = await getValidGoogleAccessToken(expiredSession, mockFetch);
    expect(res.accessToken).toBe('fresh_token_abc');
    expect(res.session.refreshToken).toBe('refresh_xyz');

    // Verify GoogleDriveClient retries once with forceRefresh=true on 401
    let forceRefreshCalled = false;
    const driveFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response('{"files":[]}', { status: 200 }));

    const client = new GoogleDriveClient(async (force) => {
      if (force) {
        forceRefreshCalled = true;
        return 'refreshed_tok';
      }
      return 'expired_tok';
    }, driveFetch);

    // Trigger a Drive query via readManifest -> expects 1 retry & clean null result
    const manifest = await client.readManifest('root_id');
    expect(forceRefreshCalled).toBe(true);
    expect(manifest).toBeNull();
    expect(driveFetch).toHaveBeenCalledTimes(2);
    expect(driveFetch.mock.calls[1]?.[1]?.cache).toBe('no-store');
  });

  it('adopts renamed playlists (e.g. Samba Silvanei) and full setlist metadata even on legacy Android devices where isPristineDemo was false', async () => {
    const drive = new MockGoogleDriveStorage();

    // Mac started from demo setlist_1, renamed it to "Samba Silvanei", reordered & set targetKey
    const macLib = createDemoLibrary();
    macLib.setlists[0] = {
      ...macLib.setlists[0],
      name: 'Samba Silvanei',
      updatedAt: 50_000,
      entries: [
        { songId: macLib.songs[1].id, targetKey: 'Eb' },
        { songId: macLib.songs[0].id },
      ],
    };
    macLib.songs[0].meta.version = 'Versão 1';

    await runDriveSyncCycle({
      localSongs: macLib.songs,
      localSetlists: macLib.setlists,
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 50_000,
    });

    // Android opened the app before (so isPristineDemo is false in syncMeta), still holding "Setlist 1" & "Setlist 2"
    const androidLegacyDemo = createDemoLibrary();
    const legacySyncState: PersistedSyncState = {
      ...createEmptySyncState(),
      isPristineDemo: false,
    };

    const androidSync = await runDriveSyncCycle({
      localSongs: androidLegacyDemo.songs,
      localSetlists: androidLegacyDemo.setlists,
      syncState: legacySyncState,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 90_000,
    });

    // Android MUST adopt "Samba Silvanei", never overwrite the Drive with "Setlist 1"!
    expect(androidSync.setlists[0].name).toBe('Samba Silvanei');
    expect(androidSync.setlists[0].entries).toEqual([
      { songId: macLib.songs[1].id, targetKey: 'Eb' },
      { songId: macLib.songs[0].id },
    ]);
    expect(androidSync.songs.find((s) => s.id === macLib.songs[0].id)?.meta.version).toBe('Versão 1');
    expect(androidSync.uploadedCount).toBe(0);
  });

  it('syncs subsequent playlist renames and order/key changes cleanly between Mac and Android using real Setlist updatedAt', async () => {
    const drive = new MockGoogleDriveStorage();
    const s1 = makeSong('song_1', 'O Amanhã', 'A7M', 1_000);
    const sl = makeSetlist('setlist_1', 'Ensaio Quinta', ['song_1']);
    sl.updatedAt = 1_000;

    // Initial sync on Mac & Android
    const mac1 = await runDriveSyncCycle({
      localSongs: [s1],
      localSetlists: [sl],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 1_000,
    });
    const android1 = await runDriveSyncCycle({
      localSongs: [],
      localSetlists: [],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 1_100,
    });
    expect(android1.setlists[0].name).toBe('Ensaio Quinta');

    // Mac renames playlist -> uploads
    const macRenamed: Setlist = {
      ...mac1.setlists[0],
      name: 'Samba Silvanei Ao Vivo',
      updatedAt: 8_000,
    };
    const mac2 = await runDriveSyncCycle({
      localSongs: mac1.songs,
      localSetlists: [macRenamed],
      syncState: mac1.nextSyncState,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 8_000,
    });
    expect(mac2.uploadedCount).toBe(1);

    // Android opens later -> downloads renamed playlist title!
    const android2 = await runDriveSyncCycle({
      localSongs: android1.songs,
      localSetlists: android1.setlists,
      syncState: android1.nextSyncState,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 12_000,
    });
    expect(android2.setlists[0].name).toBe('Samba Silvanei Ao Vivo');
    expect(android2.setlists[0].updatedAt).toBe(8_000);
  });

  it('aborts hung Google Drive requests via timeout so sync never gets stuck in syncing state', async () => {
    const hangingFetch = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    const client = new GoogleDriveClient(async () => 'tok_123', hangingFetch, {
      requestTimeoutMs: 40,
    });

    await expect(client.readManifest('root_1', 'man_1')).rejects.toThrow(
      /Tempo esgotado ao comunicar com o Google Drive/i,
    );
  });

  it('supports external AbortSignal cancellation on GoogleDriveClient', async () => {
    const controller = new AbortController();
    const hangingFetch = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    const client = new GoogleDriveClient(async () => 'tok_123', hangingFetch, {
      signal: controller.signal,
      requestTimeoutMs: 5_000,
    });

    const pending = client.readManifest('root_1', 'man_1');
    setTimeout(() => controller.abort(), 15);
    await expect(pending).rejects.toThrow(/cancelada/i);
  });

  it('opt-in Drive audio sync: preserves driveAudio refs only when enabled, deduplicates uploads, downloads on demand, and trashes on disable', async () => {
    const songLocal = makeSong('song_drive_aud', 'Samba Gravado', 'G7', 1_000);
    songLocal.audio = {
      sourceType: 'local',
      url: 'ensaio.mp3',
      localAudioId: 'aud_local_1',
      localFileName: 'ensaio.mp3',
      driveAudioFileId: 'drv_aud_1',
      driveAudioFileName: 'local__deadbeef.mp3',
      driveAudioMimeType: 'audio/mpeg',
      driveAudioSizeBytes: 2048,
    };

    // Default (audio sync OFF) strips both localAudioId and driveAudio* refs
    expect(stripLocalOnlyAudio(songLocal, false).audio).toBeUndefined();

    // Opt-in (audio sync ON) keeps driveAudio* refs while still stripping device-private localAudioId
    const kept = stripLocalOnlyAudio(songLocal, true);
    expect(kept.audio?.driveAudioFileId).toBe('drv_aud_1');
    expect(kept.audio?.localFileName).toBe('ensaio.mp3');
    expect(kept.audio?.localAudioId).toBeUndefined();

    // Deterministic naming & byte hashing
    const fakeMp3 = new Uint8Array(2048).fill(0x42).buffer;
    expect(computeAudioBytesHash(fakeMp3)).toBe(computeAudioBytesHash(fakeMp3));

    const ytSong = makeSong('song_yt_opt_a', 'YouTube Option A', 'Dm7', 2_000);
    ytSong.audio = {
      sourceType: 'youtube',
      url: 'https://youtu.be/dQw4w9WgXcQ',
      videoId: 'dQw4w9WgXcQ',
    };
    expect(buildDriveAudioFileName(ytSong, fakeMp3, 'audio/mpeg')).toBe('yt__dQw4w9WgXcQ.mp3');

    // Mock binary storage + fetch for cached YouTube MP3 upload + deduplication + download + trash
    const binFiles = new Map<string, { info: DriveBinaryFileInfo; bytes: ArrayBuffer; trashed: boolean }>();
    let binSeq = 1;
    const mockDrive = new MockGoogleDriveStorage() as MockGoogleDriveStorage & DriveSyncStorage;
    mockDrive.ensureAudioFolder = async () => 'folder_audio';
    mockDrive.listFilesInFolder = async () =>
      Array.from(binFiles.values())
        .filter((f) => !f.trashed)
        .map((f) => f.info);
    mockDrive.upsertBinaryFile = async (_parent, _existing, fileName, mimeType, bytes) => {
      const id = `bin_${binSeq++}`;
      const info: DriveBinaryFileInfo = { id, name: fileName, mimeType, sizeBytes: bytes.byteLength };
      binFiles.set(id, { info, bytes, trashed: false });
      return info;
    };
    mockDrive.downloadBinaryFile = async (fileId) => {
      const f = binFiles.get(fileId);
      if (!f || f.trashed) throw new Error('404');
      return f.bytes;
    };
    const origTrash = mockDrive.trashFile.bind(mockDrive);
    mockDrive.trashFile = async (fileId) => {
      const b = binFiles.get(fileId);
      if (b) {
        b.trashed = true;
        return;
      }
      return origTrash(fileId);
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => {
      return new Response(fakeMp3, {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    }) as typeof fetch;

    try {
      // First upload -> uploads yt__dQw4w9WgXcQ.mp3
      const res1 = await syncLocalAndYouTubeAudiosToDrive({
        storage: mockDrive,
        rootFolderId: 'folder_root',
        songs: [ytSong],
      });
      expect(res1.uploadedCount).toBe(1);
      expect(res1.updates[0].driveAudioFileName).toBe('yt__dQw4w9WgXcQ.mp3');
      expect(res1.usage.fileCount).toBe(1);
      expect(res1.usage.totalBytes).toBe(2048);

      // Second song with same YouTube videoId -> reuses existing Drive file without re-uploading!
      const ytSong2 = makeSong('song_yt_opt_a_2', 'Mesmo Vídeo', 'G7', 2_100);
      ytSong2.audio = { sourceType: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' };
      const res2 = await syncLocalAndYouTubeAudiosToDrive({
        storage: mockDrive,
        rootFolderId: 'folder_root',
        knownAudioFolderId: res1.audioFolderId,
        songs: [ytSong2],
      });
      expect(res2.uploadedCount).toBe(0);
      expect(res2.reusedCount).toBe(1);
      expect(res2.updates[0].driveAudioFileId).toBe(res1.updates[0].driveAudioFileId);

      // Another device downloads on demand
      const songOnAndroid: SongDocument = {
        ...ytSong,
        audio: {
          ...ytSong.audio!,
          driveAudioFileId: res1.updates[0].driveAudioFileId,
          driveAudioFileName: res1.updates[0].driveAudioFileName,
          driveAudioMimeType: 'audio/mpeg',
          driveAudioSizeBytes: 2048,
        },
      };
      const downloadedFile = await downloadDriveAudioForSong(mockDrive, songOnAndroid);
      expect(downloadedFile).toBeTruthy();
      expect(downloadedFile?.size).toBe(2048);

      // Trashing all remote audio files moves them to Trash
      const trashed = await trashAllDriveAudioFiles(mockDrive, 'folder_root', res1.audioFolderId);
      expect(trashed).toBe(1);
      expect(await mockDrive.listFilesInFolder('folder_audio')).toHaveLength(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('never creates false conflict copies when two devices have musically identical songs differing only in Drive/local audio refs, order, setlistId, or legacy manifest hash', async () => {
    const drive = new MockGoogleDriveStorage();
    const macSong = makeSong('song_dona', 'Dona Encrenca', 'F7M', 10_000);
    macSong.order = 0;
    macSong.setlistId = 'sl_a';
    macSong.audio = {
      sourceType: 'youtube',
      url: 'https://youtu.be/abc12345678',
      videoId: 'abc12345678',
      driveAudioFileId: 'drv_mp3_dona',
      driveAudioFileName: 'yt__abc12345678.mp3',
      driveAudioMimeType: 'audio/mpeg',
      driveAudioSizeBytes: 4096,
    };
    const sl = makeSetlist('sl_a', 'Samba', ['song_dona']);

    // Device A (Mac with audio sync ON) uploads to Drive
    const macSync = await runDriveSyncCycle({
      localSongs: [macSong],
      localSetlists: [sl],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      includeDriveAudioRefs: true,
      now: 10_000,
    });
    expect(macSync.conflicts).toHaveLength(0);

    // Device B (Android/Windows without prior sync base, different order/setlistId, no driveAudioFileId yet)
    const devBSong = makeSong('song_dona', 'Dona Encrenca', 'F7M', 9_000);
    devBSong.order = 12;
    devBSong.setlistId = 'sl_other';
    devBSong.audio = {
      sourceType: 'youtube',
      url: 'https://youtu.be/abc12345678',
      videoId: 'abc12345678',
    };

    const devBSync1 = await runDriveSyncCycle({
      localSongs: [devBSong],
      localSetlists: [sl],
      syncState: createEmptySyncState(), // simulates fresh login / upgraded device without base!
      storage: drive,
      accountEmail: 'musico@gmail.com',
      includeDriveAudioRefs: true,
      now: 11_000,
    });

    // ZERO false conflicts created, still only 1 song, and Drive MP3 ref cleanly merged onto Device B!
    expect(devBSync1.conflicts).toHaveLength(0);
    expect(devBSync1.songs).toHaveLength(1);
    expect(devBSync1.songs[0].id).toBe('song_dona');
    expect(devBSync1.songs[0].audio?.driveAudioFileId).toBe('drv_mp3_dona');

    // Subsequent sync on Device B is a pure noop (zero uploads, zero downloads, zero conflicts)
    const devBSync2 = await runDriveSyncCycle({
      localSongs: devBSync1.songs,
      localSetlists: devBSync1.setlists,
      syncState: devBSync1.nextSyncState,
      storage: drive,
      accountEmail: 'musico@gmail.com',
      includeDriveAudioRefs: true,
      now: 12_000,
    });
    expect(devBSync2.conflicts).toHaveLength(0);
    expect(devBSync2.uploadedCount).toBe(0);
    expect(devBSync2.downloadedCount).toBe(0);

    // Simulate legacy manifest hash mismatch from an older app version on an identical song
    const currentManifest = (await drive.readManifest())!;
    currentManifest.manifest.songs['song_dona'].contentHash = 'h64:legacy00000000';
    await drive.writeManifest('folder_root_cifra', currentManifest.fileId, currentManifest.manifest);
    const devCSong = makeSong('song_dona', 'Dona Encrenca', 'F7M', 13_000);
    devCSong.audio = {
      sourceType: 'youtube',
      url: 'https://youtu.be/abc12345678',
      videoId: 'abc12345678',
    };
    const devCSync = await runDriveSyncCycle({
      localSongs: [devCSong],
      localSetlists: [sl],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      includeDriveAudioRefs: true,
      now: 13_000,
    });
    expect(devCSync.conflicts).toHaveLength(0);
    expect(devCSync.songs).toHaveLength(1);
  });

  it('syncs Setlist pinned & archived flags without churning legacy hashes and compares musical content ignoring version', () => {
    const legacySl: Setlist = {
      id: 'sl_1',
      name: 'Show Sábado',
      order: 0,
      entries: [{ songId: 'song_a', targetKey: 'D' }],
      updatedAt: 1000,
    };
    const explicitFalseSl: Setlist = {
      ...legacySl,
      pinned: false,
      archived: false,
    };
    // Falsy defaults MUST produce the exact same hash as legacy setlists (zero false sync churn)
    expect(computeSetlistSyncHash(explicitFalseSl)).toBe(computeSetlistSyncHash(legacySl));

    // Pinned & archived round-trip cleanly through Drive JSON serialization
    const pinnedSl: Setlist = { ...legacySl, pinned: true };
    expect(computeSetlistSyncHash(pinnedSl)).not.toBe(computeSetlistSyncHash(legacySl));
    const parsedPinned = parseSetlistFromDrive(serializeSetlistForDrive(pinnedSl));
    expect(parsedPinned.pinned).toBe(true);
    expect(parsedPinned.archived).toBeUndefined();

    const archivedSl: Setlist = { ...legacySl, archived: true };
    const parsedArchived = parseSetlistFromDrive(serializeSetlistForDrive(archivedSl));
    expect(parsedArchived.archived).toBe(true);
    expect(parsedArchived.pinned).toBeUndefined();

    // Musical content hash ignoring meta.version detects identical vs different versions
    const v1 = makeSong('s1', 'Verdade', 'Cmaj7', 1000);
    v1.meta.version = 'Versão 1';
    const v2 = makeSong('s2', 'Verdade', 'Cmaj7', 2000);
    v2.meta.version = 'Conflito 10/12';
    const vDiff = makeSong('s3', 'Verdade', 'Dm7', 3000);
    vDiff.meta.version = 'Arranjo B';

    expect(computeMusicalContentHashIgnoringVersion(v1)).toBe(
      computeMusicalContentHashIgnoringVersion(v2),
    );
    expect(computeMusicalContentHashIgnoringVersion(v1)).not.toBe(
      computeMusicalContentHashIgnoringVersion(vDiff),
    );
  });

  it('never resurrects songs deleted rapidly during an in-flight sync cycle or when a tombstone is missing on an unchanged base', async () => {
    const drive = new MockGoogleDriveStorage();
    const songA = makeSong('song_a', 'Música A', 'Cmaj7', 1000);
    const songB = makeSong('song_b', 'Música B', 'Dm7', 1000);
    const songC = makeSong('song_c', 'Música C', 'G7', 1000);
    const songD = makeSong('song_d', 'Música D', 'Fmaj7', 1000);
    const sl: Setlist = {
      id: 'sl_1',
      name: 'Repertório',
      order: 0,
      entries: [
        { songId: 'song_a' },
        { songId: 'song_b' },
        { songId: 'song_c' },
        { songId: 'song_d' },
      ],
      updatedAt: 1000,
    };

    // Initial sync: A, B, C, D all synced to Drive
    const init = await runDriveSyncCycle({
      localSongs: [songA, songB, songC, songD],
      localSetlists: [sl],
      syncState: createEmptySyncState(),
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 2000,
    });
    expect(init.songs).toHaveLength(4);

    // Scenario 1: Cycle 1 starts after user deletes A (snapshot still has B, C, D).
    // WHILE Cycle 1 is in flight, user rapidly deletes B & C, edits D, and adds E!
    const snapshotSongs = [songB, songC, songD];
    const snapshotSetlists: Setlist[] = [
      { ...sl, entries: [{ songId: 'song_b' }, { songId: 'song_c' }, { songId: 'song_d' }], updatedAt: 3000 },
    ];
    const cycle1 = await runDriveSyncCycle({
      localSongs: snapshotSongs,
      localSetlists: snapshotSetlists,
      syncState: {
        ...init.nextSyncState,
        tombstones: {
          song_a: { id: 'song_a', type: 'song', deletedAt: 3000 },
        },
      },
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 3500,
    });
    expect(cycle1.trashedRemoteCount).toBe(1);

    // Simulate live UI state after rapid user actions during Cycle 1:
    // B & C deleted, D edited locally, E created locally, and tombstones for B & C preserved!
    const liveSongD = makeSong('song_d', 'Música D Editada', 'Am7', 3400);
    const liveSongE = makeSong('song_e', 'Música E Nova', 'E7', 3450);
    const liveSetlist: Setlist = {
      ...sl,
      entries: [{ songId: 'song_d' }, { songId: 'song_e' }],
      updatedAt: 3450,
    };
    const preservedTombstones = {
      song_b: { id: 'song_b', type: 'song' as const, deletedAt: 3200 },
      song_c: { id: 'song_c', type: 'song' as const, deletedAt: 3300 },
    };

    const reconciled = reconcileSyncResultWithLiveState({
      snapshotSongs,
      snapshotSetlists,
      liveSongs: [liveSongD, liveSongE],
      liveSetlists: [liveSetlist],
      syncResult: cycle1,
      preservedTombstones,
    });

    // B & C MUST NOT be resurrected; D's edit & E's creation MUST be preserved!
    expect(reconciled.hasInFlightLocalChanges).toBe(true);
    expect(reconciled.songs.map((s) => s.id)).toEqual(['song_d', 'song_e']);
    expect(reconciled.songs.find((s) => s.id === 'song_d')?.meta.title).toBe('Música D Editada');
    expect(reconciled.deletedSongIds).toContain('song_b');
    expect(reconciled.deletedSongIds).toContain('song_c');
    expect(reconciled.setlists[0].entries?.map((e) => e.songId)).toEqual(['song_d', 'song_e']);

    // Follow-up Cycle 2 runs with preserved tombstones -> trashes B & C on Drive cleanly!
    const cycle2 = await runDriveSyncCycle({
      localSongs: reconciled.songs,
      localSetlists: reconciled.setlists,
      syncState: {
        ...cycle1.nextSyncState,
        tombstones: preservedTombstones,
      },
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 4000,
    });
    expect(cycle2.songs.map((s) => s.id)).toEqual(['song_d', 'song_e']);
    expect(cycle2.trashedRemoteCount).toBe(2);

    // Scenario 2 (belt-and-suspenders): even if tombstone for D is somehow missing on next cycle,
    // because `base` exists & remote D has NOT changed since `base`, D is trashed remotely instead of resurrected!
    const cycle3WithoutTombstone = await runDriveSyncCycle({
      localSongs: [liveSongE],
      localSetlists: [{ ...liveSetlist, entries: [{ songId: 'song_e' }], updatedAt: 5000 }],
      syncState: {
        ...cycle2.nextSyncState,
        tombstones: {}, // deliberately empty tombstone!
      },
      storage: drive,
      accountEmail: 'musico@gmail.com',
      now: 5000,
    });
    expect(cycle3WithoutTombstone.songs.map((s) => s.id)).toEqual(['song_e']);
    expect(cycle3WithoutTombstone.trashedRemoteCount).toBe(1);
    expect(cycle3WithoutTombstone.downloadedCount).toBe(0);
  });
});

describe('large library sync resilience', () => {
  it('checkpoints the manifest and survives per-file failures without re-uploading from zero', async () => {
    const storage = new MockGoogleDriveStorage();
    const songs: SongDocument[] = Array.from({ length: 450 }, (_, i) => {
      const s = createNewSong("sl", i, `Música ${i}`);
      return { ...s, id: `bulk_${i}` };
    });
    const realUpsert = storage.upsertJsonFile.bind(storage);
    let failNext = new Set(['bulk_7', 'bulk_300']);
    storage.upsertJsonFile = async (parent, existing, fileName, json) => {
      for (const id of failNext) {
        if (fileName.includes(`__${id}.`)) throw new Error('Erro Google Drive (429)');
      }
      return realUpsert(parent, existing, fileName, json);
    };

    const r1 = await runDriveSyncCycle({
      localSongs: songs,
      localSetlists: [],
      syncState: createEmptySyncState(),
      storage,
      accountEmail: 'a@b.c',
    });
    expect(r1.failedCount).toBe(2);
    expect(r1.uploadedCount).toBe(448);
    // 450 actions -> 3 batches -> checkpoints + final manifest
    expect(storage.writeManifestCalls).toBeGreaterThanOrEqual(3);

    failNext = new Set();
    const before = storage.upsertCalls;
    const r2 = await runDriveSyncCycle({
      localSongs: songs,
      localSetlists: [],
      syncState: r1.nextSyncState,
      storage,
      accountEmail: 'a@b.c',
    });
    expect(r2.failedCount).toBe(0);
    expect(r2.uploadedCount).toBe(2);
    expect(storage.upsertCalls - before).toBe(2);
  });

  it('resumes from the manifest checkpoint when the cycle is aborted mid-way', async () => {
    const storage = new MockGoogleDriveStorage();
    const songs: SongDocument[] = Array.from({ length: 450 }, (_, i) => ({
      ...createNewSong("sl", i, `Faixa ${i}`),
      id: `res_${i}`,
    }));
    const realUpsert = storage.upsertJsonFile.bind(storage);
    let count = 0;
    storage.upsertJsonFile = async (...args) => {
      count += 1;
      if (count > 250) throw new Error('Sincronização cancelada.');
      return realUpsert(...args);
    };
    await expect(
      runDriveSyncCycle({
        localSongs: songs,
        localSetlists: [],
        syncState: createEmptySyncState(),
        storage,
        accountEmail: 'a@b.c',
      }),
    ).rejects.toThrow();

    storage.upsertJsonFile = realUpsert;
    const before = storage.upsertCalls;
    const r = await runDriveSyncCycle({
      localSongs: songs,
      localSetlists: [],
      syncState: createEmptySyncState(),
      storage,
      accountEmail: 'a@b.c',
    });
    // First batch (200) was checkpointed; only the rest is uploaded again.
    expect(r.uploadedCount).toBeLessThanOrEqual(250);
    expect(storage.upsertCalls - before).toBe(r.uploadedCount);
  });

  it('streaming computeCanonicalHash stays 100% bit-for-bit identical to canonical JSON hashing', () => {
    const refStringify = (value: unknown): string => {
      if (value === null || typeof value !== 'object') return JSON.stringify(value);
      if (Array.isArray(value)) return `[${value.map((item) => refStringify(item)).join(',')}]`;
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj)
        .filter((k) => obj[k] !== undefined)
        .sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${refStringify(obj[k])}`).join(',')}}`;
    };
    const refHash = (value: unknown): string => {
      const str = refStringify(value);
      let h1 = 0x811c9dc5;
      let h2 = 0x9e3779b9;
      for (let i = 0; i < str.length; i += 1) {
        const c = str.charCodeAt(i);
        h1 ^= c;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= c + (i & 0xff);
        h2 = Math.imul(h2, 0x85ebca6b);
      }
      return `h64:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
    };

    const song = createNewSong('sl_1', 0, 'Aquarela "do" Brasil \\ 🎵', 'Samba');
    const tricky = {
      song,
      nested: { z: true, a: false, m: null, skip: undefined, num: 42.5, nan: Number.NaN },
      arr: [1, 'a"b\\c\nd', null, undefined, { k: 'ãéç' }],
    };

    expect(computeCanonicalHash(song)).toBe(refHash(song));
    expect(computeCanonicalHash(tricky)).toBe(refHash(tricky));
  });

  it('detects unfinalized/truncated MP3 buffers, blocks premature uploads, self-heals truncated Drive MP3s in place, and invalidates stale mobile caches', async () => {
    /** Builds an MP3 buffer matching real ffmpeg Lavf/LAME header layout (`ID3v2.4` + MPEG frame + `Xing`/`Info`) */
    const buildMp3WithHeader = (
      totalBytes: number,
      tag: 'Xing' | 'Info',
      frames: number,
      declaredBytes: number,
    ): ArrayBuffer => {
      const buf = new Uint8Array(totalBytes);
      // ID3v2.4 header (10 bytes) + 35-byte body -> MPEG frame starts at offset 45
      buf.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x23], 0);
      // MPEG1 Layer3 192kbps 48kHz frame sync at offset 45
      buf.set([0xff, 0xfb, 0xb4, 0x00], 45);
      // Xing/Info header at offset 81 (45 + 36)
      const tagBytes = Array.from(tag).map((c) => c.charCodeAt(0));
      buf.set(tagBytes, 81);
      const dv = new DataView(buf.buffer);
      dv.setUint32(85, 0x0000000f, false); // flags: frames + bytes + toc + quality
      dv.setUint32(89, frames, false);
      dv.setUint32(93, declaredBytes, false);
      return buf.buffer;
    };

    const truncatedMidEncode = buildMp3WithHeader(262_144, 'Xing', 0, 0);
    const truncatedMidTransfer = buildMp3WithHeader(262_144, 'Info', 8905, 5_129_856);
    const completeMp3 = buildMp3WithHeader(600_000, 'Info', 1040, 599_955);

    // 1. Integrity detector catches both unfinalized ffmpeg Xing(0/0) and truncated transfers
    expect(isIncompleteAudioBuffer(truncatedMidEncode, 'audio/mpeg', 'yt__DeiYR0eST7U.mp3')).toBe(true);
    expect(isIncompleteAudioBuffer(truncatedMidTransfer, 'audio/mpeg', 'yt__DeiYR0eST7U.mp3')).toBe(true);
    expect(isIncompleteAudioBuffer(completeMp3, 'audio/mpeg', 'yt__DeiYR0eST7U.mp3')).toBe(false);

    // 2. Suspicious remote size flags both O Vento (262,144 B) and Eva (2,359,296 B = 9 * 256 KB)
    expect(isSuspiciousRemoteAudioSize(262_144, 'yt__DeiYR0eST7U.mp3')).toBe(true);
    expect(isSuspiciousRemoteAudioSize(2_359_296, 'yt__l86drhSgUEU.mp3')).toBe(true);
    expect(isSuspiciousRemoteAudioSize(5_129_901, 'yt__DeiYR0eST7U.mp3')).toBe(false);

    const complete96kMp3 = buildMp3WithHeader(300_000, 'Info', 1040, 299_955);

    // 3. Mobile cache validator rejects unfinalized/truncated MP3s and smaller unknown buffers,
    // while accepting a verified-complete re-compressed 96 kbps MP3 even if .cifra still has older larger size
    const songWithRepairedRef = makeSong('song_ovento', 'O Vento', 'C', 1000);
    songWithRepairedRef.audio = {
      sourceType: 'youtube',
      url: 'https://www.youtube.com/watch?v=DeiYR0eST7U',
      videoId: 'DeiYR0eST7U',
      driveAudioFileId: 'drv_ovento',
      driveAudioFileName: 'yt__DeiYR0eST7U.mp3',
      driveAudioMimeType: 'audio/mpeg',
      driveAudioSizeBytes: 600_000,
    };
    expect(isCachedAudioValidForSong(truncatedMidEncode, songWithRepairedRef, 'audio/mpeg', 'yt__DeiYR0eST7U.mp3')).toBe(false);
    expect(isCachedAudioValidForSong(truncatedMidTransfer, songWithRepairedRef, 'audio/mpeg', 'yt__DeiYR0eST7U.mp3')).toBe(false);
    expect(isCachedAudioValidForSong(new ArrayBuffer(262_144), songWithRepairedRef, 'audio/mp4', 'local.m4a')).toBe(false);
    expect(isCachedAudioValidForSong(complete96kMp3, songWithRepairedRef, 'audio/mpeg', 'yt__DeiYR0eST7U.mp3')).toBe(true);
    expect(isCachedAudioValidForSong(completeMp3, songWithRepairedRef, 'audio/mpeg', 'yt__DeiYR0eST7U.mp3')).toBe(true);

    // 4. Uploader refuses unfinalized MP3 and refuses while download is in progress, then self-heals truncated Drive file IN PLACE
    const binFiles = new Map<string, { info: DriveBinaryFileInfo; bytes: ArrayBuffer }>();
    const upsertCalls: Array<{ existingFileId?: string; size: number }> = [];
    const mockDrive: DriveSyncStorage = new MockGoogleDriveStorage();
    mockDrive.ensureAudioFolder = async () => 'folder_audio';
    mockDrive.listFilesInFolder = async () => Array.from(binFiles.values()).map((b) => b.info);
    mockDrive.upsertBinaryFile = async (_parentId, existingFileId, fileName, mimeType, bytes) => {
      const id = existingFileId ?? `drv_bin_${binFiles.size + 1}`;
      upsertCalls.push({ existingFileId, size: bytes.byteLength });
      const info: DriveBinaryFileInfo = { id, name: fileName, mimeType, sizeBytes: bytes.byteLength };
      binFiles.set(id, { info, bytes });
      return info;
    };
    mockDrive.downloadBinaryFile = async (fileId) => {
      const entry = binFiles.get(fileId);
      if (!entry) throw new Error('404');
      return entry.bytes;
    };

    // Pre-seed Drive with the broken 262,144-byte file (exact O Vento scenario!)
    binFiles.set('drv_ovento', {
      info: {
        id: 'drv_ovento',
        name: 'yt__DeiYR0eST7U.mp3',
        mimeType: 'audio/mpeg',
        sizeBytes: 262_144,
      },
      bytes: truncatedMidEncode,
    });

    const songBeforeRepair = makeSong('song_ovento', 'O Vento', 'C', 1000);
    songBeforeRepair.audio = {
      sourceType: 'youtube',
      url: 'https://www.youtube.com/watch?v=DeiYR0eST7U',
      videoId: 'DeiYR0eST7U',
      driveAudioFileId: 'drv_ovento',
      driveAudioFileName: 'yt__DeiYR0eST7U.mp3',
      driveAudioMimeType: 'audio/mpeg',
      driveAudioSizeBytes: 262_144,
    };

    const origFetch = globalThis.fetch;
    resetYtCacheManagerForTests();
    try {
      // 4a. If local server returns unfinalized Xing(0/0) bytes, uploader MUST NOT upload them
      globalThis.fetch = vi.fn(async () => new Response(truncatedMidEncode, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })) as typeof fetch;
      const freshSong = makeSong('song_fresh', 'Nova', 'C', 1000);
      freshSong.audio = { sourceType: 'youtube', url: 'https://youtu.be/Fresh123456', videoId: 'Fresh123456' };
      const blockedRes = await syncLocalAndYouTubeAudiosToDrive({
        storage: mockDrive,
        rootFolderId: 'folder_root',
        songs: [freshSong],
      });
      expect(blockedRes.uploadedCount).toBe(0);
      expect(upsertCalls).toHaveLength(0);

      // 4b. If ytCacheManager is actively downloading videoId, uploader MUST NOT fetch partial file
      let releaseDownload!: () => void;
      globalThis.fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/api/yt-cache/download')) {
          await new Promise<void>((resolve) => {
            releaseDownload = resolve;
          });
          return new Response(JSON.stringify({ ok: true, audioUrl: '/api/yt-cache/file/InFlight123.mp3' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(completeMp3, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
      }) as typeof fetch;
      const dlPromise = ensureYouTubeMp3Cached('InFlight123');
      const inFlightSong = makeSong('song_inflight', 'Baixando', 'G', 1000);
      inFlightSong.audio = { sourceType: 'youtube', url: 'https://youtu.be/InFlight123', videoId: 'InFlight123' };
      const skippedWhileDownloading = await syncLocalAndYouTubeAudiosToDrive({
        storage: mockDrive,
        rootFolderId: 'folder_root',
        songs: [inFlightSong],
      });
      expect(skippedWhileDownloading.uploadedCount).toBe(0);
      releaseDownload();
      await dlPromise;

      // 4c. When local Mac has the complete 600 KB MP3, sync repairs drv_ovento IN PLACE (PATCH existingFileId!)
      globalThis.fetch = vi.fn(async () => new Response(completeMp3, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })) as typeof fetch;
      const repairRes = await syncLocalAndYouTubeAudiosToDrive({
        storage: mockDrive,
        rootFolderId: 'folder_root',
        songs: [songBeforeRepair],
      });
      expect(repairRes.uploadedCount).toBe(1);
      expect(upsertCalls).toEqual([{ existingFileId: 'drv_ovento', size: 600_000 }]);
      expect(repairRes.updates).toHaveLength(1);
      expect(repairRes.updates[0].driveAudioFileId).toBe('drv_ovento');
      expect(repairRes.updates[0].driveAudioSizeBytes).toBe(600_000);

      // 5. downloadDriveAudioForSong rejects a truncated download, while accepting a verified-complete 96k re-encoded MP3
      mockDrive.downloadBinaryFile = async () => truncatedMidTransfer;
      await expect(downloadDriveAudioForSong(mockDrive, songWithRepairedRef)).rejects.toThrow(/incompleto/i);
      mockDrive.downloadBinaryFile = async () => complete96kMp3;
      const dl96k = await downloadDriveAudioForSong(mockDrive, songWithRepairedRef);
      expect(dl96k?.size).toBe(300_000);

      // 6. GoogleDriveClient.downloadBinaryFile detects Content-Length truncation and retries cleanly
      let dlAttempts = 0;
      const mockClientFetch = vi.fn(async () => {
        dlAttempts += 1;
        if (dlAttempts === 1) {
          return new Response(new Uint8Array(100), {
            status: 200,
            headers: { 'Content-Length': '600000', 'Content-Type': 'audio/mpeg' },
          });
        }
        return new Response(completeMp3, {
          status: 200,
          headers: { 'Content-Length': String(completeMp3.byteLength), 'Content-Type': 'audio/mpeg' },
        });
      }) as typeof fetch;
      const client = new GoogleDriveClient(async () => 'tok', mockClientFetch);
      const downloaded = await client.downloadBinaryFile('drv_ovento');
      expect(dlAttempts).toBe(2);
      expect(downloaded.byteLength).toBe(600_000);
    } finally {
      globalThis.fetch = origFetch;
      resetYtCacheManagerForTests();
    }
  });

  it('evicts least-recently-played Drive audios to enforce local cache limit while protecting unbacked-up local-only files', async () => {
    const MB = 1024 * 1024;
    const entries = [
      // Downloaded earliest, but played MOST RECENTLY -> MUST BE KEPT!
      { songId: 's_played_recent', sizeBytes: 15 * MB, updatedAt: 1000, origin: 'drive' as const },
      // Downloaded second, never played -> LEAST RECENTLY USED -> EVICTED 1st!
      { songId: 's_lru_1', sizeBytes: 12 * MB, updatedAt: 2000, origin: 'drive' as const },
      // Local-only file NEVER synced to Drive -> PROTECTED against data loss!
      { songId: 's_local_only', sizeBytes: 10 * MB, updatedAt: 500, origin: 'local' as const },
      // Downloaded third, played moderately old -> EVICTED 2nd!
      { songId: 's_lru_2', sizeBytes: 14 * MB, updatedAt: 3000, origin: 'drive' as const },
      // Local file that HAS a Drive backup -> eligible if needed
      { songId: 's_local_backed', sizeBytes: 8 * MB, updatedAt: 4000, origin: 'local' as const },
    ];

    // Total existing = 59 MB. Limit = 40 MB. Incoming = 10 MB -> need remaining <= 30 MB -> must free >= 29 MB.
    // LRU order among evictable: s_lru_1 (2000, 12MB) -> s_lru_2 (3500, 14MB) -> s_local_backed (4000, 8MB) -> s_played_recent (9000, 15MB)
    const plan = selectAudioFilesToEvictForLimit(entries, {
      maxBytes: 40 * MB,
      incomingBytes: 10 * MB,
      protectSongId: 's_incoming',
      lastPlayedBySongId: {
        s_played_recent: 9000,
        s_lru_2: 3500,
      },
      driveBackedSongIds: new Set(['s_played_recent', 's_lru_1', 's_lru_2', 's_local_backed']),
      existingSongIds: new Set(['s_played_recent', 's_lru_1', 's_local_only', 's_lru_2', 's_local_backed']),
    });

    // Freed 12 + 14 + 8 = 34 MB -> remaining = 25 MB (+ 10 MB incoming = 35 MB <= 40 MB)
    expect(plan.evictedSongIds).toEqual(['s_lru_1', 's_lru_2', 's_local_backed']);
    expect(plan.evictedSongIds).not.toContain('s_local_only');
    expect(plan.evictedSongIds).not.toContain('s_played_recent');
    expect(plan.remainingBytes + 10 * MB).toBeLessThanOrEqual(40 * MB);

    // Re-downloading an already-cached song replaces its own bytes and NEVER evicts itself
    const replacePlan = selectAudioFilesToEvictForLimit(entries, {
      maxBytes: 60 * MB,
      incomingBytes: 15 * MB,
      protectSongId: 's_played_recent',
      driveBackedSongIds: new Set(['s_played_recent', 's_lru_1', 's_lru_2', 's_local_backed']),
    });
    expect(replacePlan.evictedSongIds).toEqual([]);

    // Limit slider clamp & formatting (20 MB .. 2 GB, default 500 MB)
    expect(DEFAULT_LOCAL_AUDIO_LIMIT_MB).toBe(500);
    expect(clampLocalAudioLimitMb(5)).toBe(LOCAL_AUDIO_LIMIT_MIN_MB);
    expect(clampLocalAudioLimitMb(9999)).toBe(LOCAL_AUDIO_LIMIT_MAX_MB);
    expect(formatAudioLimitMb(20)).toBe('20 MB');
    expect(formatAudioLimitMb(500)).toBe('500 MB');
    expect(formatAudioLimitMb(1024)).toBe('1 GB');
    expect(formatAudioLimitMb(2048)).toBe('2 GB');
    expect(localAudioLimitMbToStopIndex(20)).toBe(0);
    expect(localAudioLimitMbToStopIndex(2048)).toBeGreaterThan(10);

    // Local playback timestamp helper + local storage usage fallback
    clearAudioLastPlayedForTests();
    recordAudioPlayedAt('song_x', 12345);
    expect(loadAudioLastPlayedMap().song_x).toBe(12345);
    clearAudioLastPlayedForTests();

    const demo = createDemoLibrary();
    const usage = await getLocalStorageUsage({ fallbackSongs: demo.songs });
    expect(usage.songCount).toBe(demo.songs.length);
    expect(usage.songsBytes).toBeGreaterThan(0);
  });
});
