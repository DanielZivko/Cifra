import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { create } from 'zustand';
import {
  clearSyncMetadataForLogout,
  flushPendingDbWrites,
  loadSyncStateFromDb,
  replaceSyncedLibraryInDb,
  saveSyncStateToDb,
} from '../store/db';
import type { Setlist } from '../core/model/types';
import { useCifraStore } from '../store/useCifraStore';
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
  runDriveSyncCycle,
  type SyncConflictInfo,
  type SyncProgress,
} from './syncEngine';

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

  setSetupModalOpen: (open: boolean) => void;
  hydrateAuth: () => Promise<void>;
  login: () => Promise<void>;
  logout: () => Promise<void>;
  syncNow: (reason?: string) => Promise<void>;
  notifyLocalMutation: () => void;
  startAutoSyncListeners: () => () => void;
}

const DEBOUNCE_MS = 3000;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let isSyncRunning = false;
let syncQueued = false;
let applyingRemoteState = false;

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
      void get().syncNow('boot');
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

  notifyLocalMutation: () => {
    if (applyingRemoteState) return;
    const { session } = get();
    if (!session) return;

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

    isSyncRunning = true;
    set({ status: 'syncing', error: null, progress: { phase: 'checking', done: 0, total: 1 } });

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

      await flushPendingDbWrites();
      const driveClient = new GoogleDriveClient(getToken);
      const syncState = await loadSyncStateFromDb();
      const cifraState = useCifraStore.getState();

      const result = await runDriveSyncCycle({
        localSongs: cifraState.songs,
        localSetlists: cifraState.setlists,
        syncState,
        storage: driveClient,
        accountEmail: activeSession.user.email,
        onProgress: (progress) => set({ progress }),
      });

      await saveSyncStateToDb(result.nextSyncState);

      if (result.changedLocal) {
        await replaceSyncedLibraryInDb(
          result.setlists,
          result.songs,
          result.deletedSongIds,
          result.deletedSetlistIds,
        );
        applyingRemoteState = true;
        try {
          useCifraStore.getState().applySyncedLibrary(result.setlists, result.songs);
        } finally {
          applyingRemoteState = false;
        }
      }

      set({
        status: 'idle',
        lastSyncedAt: result.nextSyncState.lastSyncedAt ?? Date.now(),
        rootFolderId: result.nextSyncState.rootFolderId ?? null,
        pendingChanges: 0,
        error: null,
        progress: null,
        lastConflicts: result.conflicts,
      });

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
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao sincronizar com Google Drive.';
      set({
        status: isNavigatorOnline() ? 'error' : 'offline',
        error: msg,
        progress: null,
      });
    } finally {
      isSyncRunning = false;
      if (syncQueued) {
        syncQueued = false;
        if (isNavigatorOnline() && get().session) {
          void get().syncNow('queued');
        }
      }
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
