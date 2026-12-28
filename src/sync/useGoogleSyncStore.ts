import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { create } from 'zustand';
import {
  clearSyncMetadataForLogout,
  commitSyncCycleStateToDb,
  flushPendingDbWrites,
  loadSyncStateFromDb,
  patchSyncFolderIdsInDb,
  replaceSyncedLibraryInDb,
} from '../store/db';
import type { Setlist, SongDocument } from '../core/model/types';
import { useCifraStore } from '../store/useCifraStore';
import { useSettingsStore } from '../store/useSettingsStore';
import {
  getValidGoogleAccessToken,
  hydrateStoredGoogleSession,
  refreshGoogleAccessToken,
  signInWithGoogle,
  signOutFromGoogle,
  type GoogleAuthSession,
} from './googleAuth';
import { GoogleDriveClient } from './googleDriveClient';
import {
  reconcileSyncResultWithLiveState,
  runDriveSyncCycle,
  type SyncConflictInfo,
  type SyncProgress,
} from './syncEngine';
import {
  downloadAllDriveAudiosOffline,
  downloadDriveAudioForSong,
  fetchDriveAudioUsage,
  syncLocalAndYouTubeAudiosToDrive,
  trashAllDriveAudioFiles,
  type AudioDriveUsage,
  type AudioSyncProgress,
} from './audioDriveSync';

export type GoogleSyncStatus =
  | 'disconnected'
  | 'idle'
  | 'syncing'
  | 'offline'
  | 'error';

interface GoogleSyncStoreState {
  session: GoogleAuthSession | null;
  status: GoogleSyncStatus;
  lastSyncedAt: number | null;
  rootFolderId: string | null;
  pendingChanges: number;
  error: string | null;
  progress: SyncProgress | null;
  lastConflicts: SyncConflictInfo[];
  setupModalOpen: boolean;
  audioSyncProgress: AudioSyncProgress | null;
  audioUsage: AudioDriveUsage | null;
  audioSyncError: string | null;

  setSetupModalOpen: (open: boolean) => void;
  hydrateAuth: () => Promise<void>;
  login: () => Promise<void>;
  logout: () => Promise<void>;
  syncNow: (reason?: string) => Promise<void>;
  cancelSync: () => void;
  notifyLocalMutation: () => void;
  startAutoSyncListeners: () => () => void;
  syncAudiosNow: (options?: { silent?: boolean }) => Promise<void>;
  downloadDriveAudioOnDemand: (song: SongDocument) => Promise<File | null>;
  downloadAllDriveAudios: () => Promise<void>;
  refreshDriveAudioUsage: () => Promise<void>;
  deleteDriveAudiosAndDisable: () => Promise<void>;
}

const DEBOUNCE_MS = 3000;
// Inactivity limit: the timer restarts on every progress tick/checkpoint, so big libraries
// (thousands of songs) can take as long as needed as long as they keep advancing.
const SYNC_CYCLE_TIMEOUT_MS = 90_000;
const DB_FLUSH_TIMEOUT_MS = 5_000;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let isSyncRunning = false;
let isAudioSyncRunning = false;
let syncQueued = false;
let applyingRemoteState = false;
let activeSyncAbortController: AbortController | null = null;
let activeSyncGeneration = 0;
let localMutationSeq = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function isNavigatorOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

export const useGoogleSyncStore = create<GoogleSyncStoreState>((set, get) => ({
  session: null,
  status: 'disconnected',
  lastSyncedAt: null,
  rootFolderId: null,
  pendingChanges: 0,
  error: null,
  progress: null,
  lastConflicts: [],
  setupModalOpen: false,
  audioSyncProgress: null,
  audioUsage: null,
  audioSyncError: null,

  setSetupModalOpen: (open) => set({ setupModalOpen: open }),

  hydrateAuth: async () => {
    const [session, syncMeta] = await Promise.all([
      hydrateStoredGoogleSession(),
      loadSyncStateFromDb(),
    ]);

    if (!session) {
      set({
        session: null,
        status: 'disconnected',
        lastSyncedAt: null,
        rootFolderId: null,
        pendingChanges: 0,
        error: null,
      });
      return;
    }

    set({
      session,
      status: isNavigatorOnline() ? 'idle' : 'offline',
      lastSyncedAt: syncMeta.lastSyncedAt ?? null,
      rootFolderId: syncMeta.rootFolderId ?? null,
      error: null,
    });

    if (isNavigatorOnline()) {
      // Defer initial boot sync briefly so startup UI renders and responds immediately
      setTimeout(() => {
        if (get().session && isNavigatorOnline()) {
          void get().syncNow('boot');
        }
      }, 1500);
    }
  },

  login: async () => {
    set({ error: null });
    try {
      const session = await signInWithGoogle();
      set({
        session,
        status: 'idle',
        error: null,
      });
      useCifraStore.getState().showToast(`Conectado como ${session.user.email}!`);
      await get().syncNow('login');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao conectar conta Google.';
      set({ error: msg });
      if (msg.includes('Configurar Google OAuth')) {
        set({ setupModalOpen: true });
      }
      useCifraStore.getState().showToast(msg);
    }
  },

  logout: async () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    get().cancelSync();
    const prevSession = get().session;
    await signOutFromGoogle(prevSession);
    await clearSyncMetadataForLogout();
    set({
      session: null,
      status: 'disconnected',
      lastSyncedAt: null,
      rootFolderId: null,
      pendingChanges: 0,
      error: null,
      progress: null,
      lastConflicts: [],
    });
    useCifraStore
      .getState()
      .showToast('Conta Google desconectada. Suas cifras locais foram mantidas intactas.');
  },

  cancelSync: () => {
    activeSyncGeneration += 1;
    syncQueued = false;
    if (activeSyncAbortController) {
      activeSyncAbortController.abort();
      activeSyncAbortController = null;
    }
    isSyncRunning = false;
    const { session, status } = get();
    if (status === 'syncing') {
      set({
        status: !session ? 'disconnected' : isNavigatorOnline() ? 'idle' : 'offline',
        progress: null,
      });
    }
  },

  notifyLocalMutation: () => {
    if (applyingRemoteState) return;
    const { session } = get();
    if (!session) return;

    localMutationSeq += 1;
    set((s) => ({
      pendingChanges: s.pendingChanges + 1,
      status: isNavigatorOnline() ? s.status : 'offline',
    }));

    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (isNavigatorOnline()) {
        void get().syncNow('debounce');
      }
    }, DEBOUNCE_MS);
  },

  syncNow: async () => {
    const currentSession = get().session;
    if (!currentSession) return;

    if (!isNavigatorOnline()) {
      set({ status: 'offline' });
      return;
    }

    if (isSyncRunning) {
      syncQueued = true;
      return;
    }

    const gen = ++activeSyncGeneration;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeSyncAbortController = controller;
    isSyncRunning = true;
    set({ status: 'syncing', error: null, progress: { phase: 'checking', done: 0, total: 1 } });

    let stalled = false;
    let watchdog: ReturnType<typeof setTimeout> = setTimeout(() => undefined, 0);
    const armWatchdog = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        if (activeSyncGeneration !== gen) return;
        stalled = true;
        controller?.abort();
      }, SYNC_CYCLE_TIMEOUT_MS);
    };
    armWatchdog();

    try {
      let activeSession = currentSession;
      const getToken = async (forceRefresh = false): Promise<string> => {
        if (controller?.signal.aborted) {
          throw new Error('Sincronização cancelada.');
        }
        if (forceRefresh) {
          activeSession = await refreshGoogleAccessToken(activeSession);
          if (activeSyncGeneration === gen) set({ session: activeSession });
          return activeSession.accessToken;
        }
        const res = await getValidGoogleAccessToken(activeSession);
        if (res.session !== activeSession) {
          activeSession = res.session;
          if (activeSyncGeneration === gen) set({ session: activeSession });
        }
        return res.accessToken;
      };

      await withTimeout(
        flushPendingDbWrites(),
        DB_FLUSH_TIMEOUT_MS,
        'Tempo esgotado aguardando gravação local.',
      ).catch(() => {
        // Proceed even if an older IndexedDB op was slow — never freeze sync
      });

      if (activeSyncGeneration !== gen || controller?.signal.aborted) return;

      const driveClient = new GoogleDriveClient(getToken, undefined, {
        signal: controller?.signal,
      });
      const startMutationSeq = localMutationSeq;
      const syncState = await loadSyncStateFromDb();
      const processedTombstones = { ...(syncState.tombstones ?? {}) };
      const cifraSnapshot = useCifraStore.getState();
      const snapshotSongs = cifraSnapshot.songs;
      const snapshotSetlists = cifraSnapshot.setlists;

      const result = await (
        runDriveSyncCycle({
          localSongs: snapshotSongs,
          localSetlists: snapshotSetlists,
          syncState,
          storage: driveClient,
          accountEmail: activeSession.user.email,
          // Always preserve existing Drive audio refs on .cifra sync so devices with audio upload
          // disabled (Android/Windows) compute the exact same song hash as devices with it enabled!
          includeDriveAudioRefs: true,
          onProgress: (progress) => {
            armWatchdog();
            if (activeSyncGeneration === gen) set({ progress });
          },
        })
      );

      if (activeSyncGeneration !== gen || controller?.signal.aborted) return;

      // Flush any IndexedDB deletes/saves triggered while Drive requests were in flight
      // BEFORE merging tombstones and reconciling against live UI state!
      await withTimeout(
        flushPendingDbWrites(),
        DB_FLUSH_TIMEOUT_MS,
        'Tempo esgotado aguardando gravação local.',
      ).catch(() => {});

      if (activeSyncGeneration !== gen || controller?.signal.aborted) return;

      const committedSyncState = await commitSyncCycleStateToDb(
        {
          ...result.nextSyncState,
          audioFolderId: syncState.audioFolderId,
        },
        processedTombstones,
      );

      const liveState = useCifraStore.getState();
      const reconciled = reconcileSyncResultWithLiveState({
        snapshotSongs,
        snapshotSetlists,
        liveSongs: liveState.songs,
        liveSetlists: liveState.setlists,
        syncResult: result,
        preservedTombstones: committedSyncState.tombstones,
      });

      if (result.changedLocal) {
        // Only write songs that were actually added/updated by remote sync instead of
        // rewriting all 4,000+ unchanged songs into IndexedDB on every single sync!
        const liveSongById = new Map(liveState.songs.map((s) => [s.id, s]));
        const changedSongsToPersist = reconciled.songs.filter(
          (s) => liveSongById.get(s.id) !== s,
        );
        await replaceSyncedLibraryInDb(
          reconciled.setlists,
          changedSongsToPersist,
          reconciled.deletedSongIds,
          reconciled.deletedSetlistIds,
        );
        applyingRemoteState = true;
        try {
          useCifraStore.getState().applySyncedLibrary(reconciled.setlists, reconciled.songs);
        } finally {
          applyingRemoteState = false;
        }
      }

      if (activeSyncGeneration !== gen) return;

      const hasRemainingLocalMutations =
        localMutationSeq !== startMutationSeq ||
        reconciled.hasInFlightLocalChanges ||
        Object.keys(committedSyncState.tombstones).length > 0;

      // If more deletes/edits happened while this sync cycle was in flight, keep pendingChanges > 0
      // and ensure a follow-up sync runs cleanly (respecting any active debounce timer for rapid bursts).
      const failedCount = result.failedCount ?? 0;
      if (failedCount > 0) {
        // Partial success: progress is saved. Retry the leftovers later (no tight loop).
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (get().session && isNavigatorOnline()) void get().syncNow('retry-failed');
        }, 30_000);
      } else if (hasRemainingLocalMutations && !debounceTimer) {
        syncQueued = true;
      }

      set((s) => ({
        status: failedCount > 0 ? 'error' : 'idle',
        lastSyncedAt: committedSyncState.lastSyncedAt ?? Date.now(),
        rootFolderId: committedSyncState.rootFolderId ?? null,
        pendingChanges: hasRemainingLocalMutations ? Math.max(1, s.pendingChanges) : 0,
        error:
          failedCount > 0
            ? `${failedCount} música(s) não sincronizaram (${result.firstError ?? 'erro de rede'}). O restante foi salvo; nova tentativa automática em 30 s.`
            : null,
        progress: null,
        lastConflicts: result.conflicts,
      }));

      if (result.conflicts.length > 0) {
        const msg =
          result.conflicts.length === 1
            ? `Conflito offline em "${result.conflicts[0].title}": versão extra "${result.conflicts[0].conflictVersionLabel}" salva sem perda.`
            : `${result.conflicts.length} conflitos offline salvos automaticamente como versões extras sem perda.`;
        useCifraStore.getState().showToast(msg);
      } else if (result.downloadedCount > 0 || result.deletedLocalCount > 0) {
        const parts: string[] = [];
        if (result.downloadedCount > 0) parts.push(`${result.downloadedCount} atualizada(s)`);
        if (result.deletedLocalCount > 0) parts.push(`${result.deletedLocalCount} removida(s)`);
        useCifraStore.getState().showToast(`Google Drive sincronizado (${parts.join(', ')}).`);
      }

      // Detached, non-blocking background audio sync when user explicitly opted in
      if (useSettingsStore.getState().syncAudioWithDrive && !isAudioSyncRunning) {
        setTimeout(() => {
          if (useSettingsStore.getState().syncAudioWithDrive && get().session && isNavigatorOnline()) {
            void get().syncAudiosNow({ silent: true });
          }
        }, 400);
      }
    } catch (err) {
      if (activeSyncGeneration !== gen) return;
      const msg = stalled
        ? 'Sincronização sem resposta por muito tempo e foi interrompida. O progresso já enviado foi salvo; tente novamente.'
        : err instanceof Error
          ? err.message
          : 'Erro ao sincronizar com Google Drive.';
      set({
        status: isNavigatorOnline() ? 'error' : 'offline',
        error: msg,
        progress: null,
      });
    } finally {
      clearTimeout(watchdog);
      if (activeSyncGeneration === gen) {
        if (activeSyncAbortController === controller) {
          activeSyncAbortController = null;
        }
        isSyncRunning = false;
        if (syncQueued) {
          syncQueued = false;
          if (isNavigatorOnline() && get().session) {
            void get().syncNow('queued');
          }
        }
      }
    }
  },

  syncAudiosNow: async (options = {}) => {
    const currentSession = get().session;
    if (!currentSession || !isNavigatorOnline()) return;
    if (!useSettingsStore.getState().syncAudioWithDrive) return;
    if (isAudioSyncRunning) return;

    isAudioSyncRunning = true;
    set({ audioSyncError: null, audioSyncProgress: { mode: 'upload', done: 0, total: 1 } });

    try {
      let activeSession = currentSession;
      const getToken = async (forceRefresh = false): Promise<string> => {
        if (forceRefresh) {
          activeSession = await refreshGoogleAccessToken(activeSession);
          set({ session: activeSession });
          return activeSession.accessToken;
        }
        const res = await getValidGoogleAccessToken(activeSession);
        if (res.session !== activeSession) {
          activeSession = res.session;
          set({ session: activeSession });
        }
        return res.accessToken;
      };

      const driveClient = new GoogleDriveClient(getToken);
      const syncState = await loadSyncStateFromDb();
      const layout = await driveClient.ensureFolderLayout({
        rootFolderId: syncState.rootFolderId,
        songsFolderId: syncState.songsFolderId,
        setlistsFolderId: syncState.setlistsFolderId,
      });

      const res = await syncLocalAndYouTubeAudiosToDrive({
        storage: driveClient,
        rootFolderId: layout.rootFolderId,
        knownAudioFolderId: syncState.audioFolderId,
        songs: useCifraStore.getState().songs,
        onProgress: (p) => set({ audioSyncProgress: p }),
      });

      await patchSyncFolderIdsInDb({
        rootFolderId: layout.rootFolderId,
        songsFolderId: layout.songsFolderId,
        setlistsFolderId: layout.setlistsFolderId,
        audioFolderId: res.audioFolderId,
      });

      if (res.updates.length > 0) {
        const cifra = useCifraStore.getState();
        for (const upd of res.updates) {
          const song = cifra.songs.find((s) => s.id === upd.songId);
          if (!song?.audio) continue;
          cifra.setAudioConfig(
            {
              ...song.audio,
              driveAudioFileId: upd.driveAudioFileId,
              driveAudioFileName: upd.driveAudioFileName,
              driveAudioMimeType: upd.driveAudioMimeType,
              driveAudioSizeBytes: upd.driveAudioSizeBytes,
            },
            undefined,
            song.id,
          );
        }
      }

      set({
        audioUsage: res.usage,
        audioSyncProgress: null,
        audioSyncError: null,
        rootFolderId: layout.rootFolderId,
      });

      if (!options.silent) {
        if (res.uploadedCount > 0) {
          useCifraStore
            .getState()
            .showToast(`${res.uploadedCount} áudio(s) sincronizado(s) com o Google Drive.`);
        } else {
          useCifraStore.getState().showToast('Todos os áudios já estão sincronizados no Google Drive.');
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao sincronizar áudios com o Google Drive.';
      set({ audioSyncError: msg, audioSyncProgress: null });
      if (!options.silent) {
        useCifraStore.getState().showToast(msg);
      }
    } finally {
      isAudioSyncRunning = false;
    }
  },

  downloadDriveAudioOnDemand: async (song) => {
    const currentSession = get().session;
    if (!currentSession || !isNavigatorOnline() || !song.audio?.driveAudioFileId) return null;
    try {
      let activeSession = currentSession;
      const getToken = async (forceRefresh = false): Promise<string> => {
        if (forceRefresh) {
          activeSession = await refreshGoogleAccessToken(activeSession);
          set({ session: activeSession });
          return activeSession.accessToken;
        }
        const res = await getValidGoogleAccessToken(activeSession);
        if (res.session !== activeSession) {
          activeSession = res.session;
          set({ session: activeSession });
        }
        return res.accessToken;
      };

      const driveClient = new GoogleDriveClient(getToken);
      const allSongs = useCifraStore.getState().songs;
      const limitMb = useSettingsStore.getState().localAudioLimitMb;
      return await downloadDriveAudioForSong(driveClient, song, {
        maxLocalAudioBytes: limitMb * 1024 * 1024,
        driveBackedSongIds: new Set(
          allSongs.filter((s) => Boolean(s.audio?.driveAudioFileId)).map((s) => s.id),
        ),
        existingSongIds: new Set(allSongs.map((s) => s.id)),
      });
    } catch {
      return null;
    }
  },

  downloadAllDriveAudios: async () => {
    const currentSession = get().session;
    if (!currentSession || !isNavigatorOnline() || isAudioSyncRunning) return;
    isAudioSyncRunning = true;
    set({ audioSyncError: null, audioSyncProgress: { mode: 'download', done: 0, total: 1 } });

    try {
      let activeSession = currentSession;
      const getToken = async (forceRefresh = false): Promise<string> => {
        if (forceRefresh) {
          activeSession = await refreshGoogleAccessToken(activeSession);
          set({ session: activeSession });
          return activeSession.accessToken;
        }
        const res = await getValidGoogleAccessToken(activeSession);
        if (res.session !== activeSession) {
          activeSession = res.session;
          set({ session: activeSession });
        }
        return res.accessToken;
      };

      const driveClient = new GoogleDriveClient(getToken);
      const allSongs = useCifraStore.getState().songs;
      const limitMb = useSettingsStore.getState().localAudioLimitMb;
      const { downloadedCount, stoppedByLimit } = await downloadAllDriveAudiosOffline(
        driveClient,
        allSongs,
        (p) => set({ audioSyncProgress: p }),
        {
          maxLocalAudioBytes: limitMb * 1024 * 1024,
          driveBackedSongIds: new Set(
            allSongs.filter((s) => Boolean(s.audio?.driveAudioFileId)).map((s) => s.id),
          ),
          existingSongIds: new Set(allSongs.map((s) => s.id)),
        },
      );
      set({ audioSyncProgress: null, audioSyncError: null });
      useCifraStore
        .getState()
        .showToast(
          stoppedByLimit
            ? `Limite local de áudio atingido (${downloadedCount} baixado(s)). Aumente o limite nas Configurações para baixar mais.`
            : downloadedCount > 0
              ? `${downloadedCount} áudio(s) baixado(s) para uso offline.`
              : 'Todos os áudios do Drive já estão disponíveis offline.',
        );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao baixar áudios do Google Drive.';
      set({ audioSyncError: msg, audioSyncProgress: null });
      useCifraStore.getState().showToast(msg);
    } finally {
      isAudioSyncRunning = false;
    }
  },

  refreshDriveAudioUsage: async () => {
    const currentSession = get().session;
    if (!currentSession || !isNavigatorOnline()) return;
    try {
      let activeSession = currentSession;
      const getToken = async (forceRefresh = false): Promise<string> => {
        if (forceRefresh) {
          activeSession = await refreshGoogleAccessToken(activeSession);
          set({ session: activeSession });
          return activeSession.accessToken;
        }
        const res = await getValidGoogleAccessToken(activeSession);
        if (res.session !== activeSession) {
          activeSession = res.session;
          set({ session: activeSession });
        }
        return res.accessToken;
      };
      const driveClient = new GoogleDriveClient(getToken);
      const syncState = await loadSyncStateFromDb();
      const rootFolderId =
        syncState.rootFolderId || (await driveClient.ensureFolderLayout()).rootFolderId;
      const { audioFolderId, usage } = await fetchDriveAudioUsage(
        driveClient,
        rootFolderId,
        syncState.audioFolderId,
      );
      if (audioFolderId && audioFolderId !== syncState.audioFolderId) {
        await patchSyncFolderIdsInDb({ rootFolderId, audioFolderId });
      }
      set({ audioUsage: usage });
    } catch {
      // Non-fatal usage inspection error
    }
  },

  deleteDriveAudiosAndDisable: async () => {
    useSettingsStore.getState().setSyncAudioWithDrive(false);
    const currentSession = get().session;
    if (!currentSession || !isNavigatorOnline()) {
      set({ audioUsage: { fileCount: 0, totalBytes: 0 } });
      return;
    }
    if (isAudioSyncRunning) return;
    isAudioSyncRunning = true;
    set({ audioSyncError: null, audioSyncProgress: { mode: 'delete', done: 0, total: 1 } });

    try {
      let activeSession = currentSession;
      const getToken = async (forceRefresh = false): Promise<string> => {
        if (forceRefresh) {
          activeSession = await refreshGoogleAccessToken(activeSession);
          set({ session: activeSession });
          return activeSession.accessToken;
        }
        const res = await getValidGoogleAccessToken(activeSession);
        if (res.session !== activeSession) {
          activeSession = res.session;
          set({ session: activeSession });
        }
        return res.accessToken;
      };
      const driveClient = new GoogleDriveClient(getToken);
      const syncState = await loadSyncStateFromDb();
      const rootFolderId =
        syncState.rootFolderId || (await driveClient.ensureFolderLayout()).rootFolderId;

      const trashedCount = await trashAllDriveAudioFiles(
        driveClient,
        rootFolderId,
        syncState.audioFolderId,
        (p) => set({ audioSyncProgress: p }),
      );

      // Clear Drive audio refs from songs locally while keeping local audio intact
      const cifra = useCifraStore.getState();
      for (const song of cifra.songs) {
        if (song.audio?.driveAudioFileId) {
          const {
            driveAudioFileId: _id,
            driveAudioFileName: _fn,
            driveAudioMimeType: _mt,
            driveAudioSizeBytes: _sz,
            ...rest
          } = song.audio;
          cifra.setAudioConfig(rest, undefined, song.id);
        }
      }

      set({
        audioUsage: { fileCount: 0, totalBytes: 0 },
        audioSyncProgress: null,
        audioSyncError: null,
      });
      useCifraStore
        .getState()
        .showToast(
          trashedCount > 0
            ? `${trashedCount} áudio(s) movido(s) para a Lixeira do Google Drive. Áudios locais preservados.`
            : 'Sincronização de áudios desligada.',
        );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao apagar áudios do Google Drive.';
      set({ audioSyncError: msg, audioSyncProgress: null });
      useCifraStore.getState().showToast(msg);
    } finally {
      isAudioSyncRunning = false;
    }
  },

  startAutoSyncListeners: () => {
    const isSetlistUiOnlyChange = (prevList: Setlist[], nextList: Setlist[]): boolean => {
      if (prevList.length !== nextList.length) return false;
      for (let i = 0; i < prevList.length; i += 1) {
        const a = prevList[i];
        const b = nextList[i];
        if (
          a.id !== b.id ||
          a.name !== b.name ||
          a.order !== b.order ||
          Boolean(a.pinned) !== Boolean(b.pinned) ||
          Boolean(a.archived) !== Boolean(b.archived) ||
          a.updatedAt !== b.updatedAt ||
          a.entries !== b.entries
        ) {
          return false;
        }
      }
      return true;
    };

    const unsubStore = useCifraStore.subscribe((state, prevState) => {
      if (!state.initialized) return;
      const songsChanged = state.songs !== prevState.songs;
      const setlistsStructurallyChanged =
        state.setlists !== prevState.setlists &&
        !isSetlistUiOnlyChange(prevState.setlists, state.setlists);
      if (songsChanged || setlistsStructurallyChanged) {
        get().notifyLocalMutation();
      }
    });

    const onOnline = () => {
      if (!get().session) return;
      set({ status: 'idle' });
      void get().syncNow('online');
    };
    const onOffline = () => {
      if (!get().session) return;
      set({ status: 'offline' });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && get().session && isNavigatorOnline()) {
        void get().syncNow('visibility');
      }
    };
    const onFocus = () => {
      if (get().session && isNavigatorOnline()) {
        // Throttle focus sync to at most once every 20 seconds when idle
        const last = get().lastSyncedAt ?? 0;
        if (Date.now() - last > 20_000) {
          void get().syncNow('focus');
        }
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);

    let capAppHandle: { remove: () => Promise<void> } | null = null;
    try {
      if (Capacitor.isNativePlatform()) {
        void CapApp.addListener('appStateChange', ({ isActive }) => {
          if (isActive && get().session && isNavigatorOnline()) {
            void get().syncNow('resume');
          }
        }).then((h) => {
          capAppHandle = h;
        });
      }
    } catch {
      // Ignore in non-Capacitor test environments
    }

    return () => {
      unsubStore();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      void capAppHandle?.remove().catch(() => {});
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    };
  },
}));
