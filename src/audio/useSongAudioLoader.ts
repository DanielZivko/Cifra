import { useEffect, useMemo } from 'react';
import { useCifraStore } from '../store/useCifraStore';
import type { CifraAudioController } from './audioController';
import { deleteAudioFileFromDb, loadAudioFileFromDb } from '../store/db';
import { useSettingsStore } from '../store/useSettingsStore';
import { useGoogleSyncStore } from '../sync/useGoogleSyncStore';
import {
  isCachedAudioValidForSong,
  isSuspiciousRemoteAudioSize,
} from '../sync/audioDriveSync';
import {
  buildLocalAudioSourceKey,
  restoreLocalAudioFileForSong,
} from './localAudioPersistence';
import {
  ensureYouTubeMp3Cached,
  isYouTubeMp3DownloadSupported,
} from './ytCacheManager';

/** Deduplicate concurrent on-demand Drive downloads per song ID (e.g. double-tapping Play). */
const inFlightDriveAudioDownloads = new Map<string, Promise<File | null>>();

/**
 * Automatically loads the active song's locally cached audio (local file from IndexedDB/macOS
 * or cached YouTube MP3) in BOTH Visualization Mode and Editor Mode.
 *
 * Google Drive audio download policy:
 * - By default (`autoDownloadDriveAudio === false`), Drive-backed MP3/audio files are NEVER
 *   downloaded just by opening/browsing a chart — they are downloaded lazily ONLY when the user
 *   presses Play (saving mobile data and keeping navigation instant).
 * - If the user enables `autoDownloadDriveAudio` in Settings, Drive audios download automatically
 *   upon opening a song whenever not yet cached offline.
 */
export function useSongAudioLoader(audioController: CifraAudioController | null): void {
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const updateAudioRuntime = useCifraStore((s) => s.updateAudioRuntime);
  const autoDownloadDriveAudio = useSettingsStore((s) => s.autoDownloadDriveAudio);

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );

  useEffect(() => {
    if (!audioController || !song) return;
    let cancelled = false;
    let playRequestedWhileChecking = false;
    const songId = song.id;

    const ytId = song.audio?.videoId || song.audio?.resolvedYoutubeId;
    const localKey = buildLocalAudioSourceKey(song);

    const downloadFromDriveAndLoad = async (
      sourceKey: string,
      autoPlay: boolean,
      toastText: string,
    ): Promise<boolean> => {
      if (!song.audio?.driveAudioFileId) return false;
      const syncStore = useGoogleSyncStore.getState();
      if (!syncStore.session) {
        if (autoPlay) {
          const msg = 'Conecte sua conta Google para baixar este áudio do Drive.';
          useCifraStore.getState().showToast(msg);
          updateAudioRuntime({ error: msg });
        }
        return false;
      }

      let pending = inFlightDriveAudioDownloads.get(songId);
      if (!pending) {
        useCifraStore.getState().showToast(toastText);
        pending = syncStore.downloadDriveAudioOnDemand(song).finally(() => {
          inFlightDriveAudioDownloads.delete(songId);
        });
        inFlightDriveAudioDownloads.set(songId, pending);
      }

      const driveFile = await pending;
      if (cancelled || useCifraStore.getState().activeSongId !== songId) {
        return Boolean(driveFile);
      }
      if (driveFile) {
        audioController.setMediaNeededHandler(null);
        audioController.setLoadedSourceKey(sourceKey);
        audioController.loadLocalFile(driveFile, autoPlay);
        updateAudioRuntime({ error: null });
        return true;
      }

      if (autoPlay) {
        const msg = 'Não foi possível baixar o áudio do Google Drive (verifique sua conexão).';
        useCifraStore.getState().showToast(msg);
        updateAudioRuntime({ error: msg });
      }
      return false;
    };

    if (localKey) {
      if (audioController.getLoadedSourceKey() === localKey && audioController.hasMediaLoaded()) {
        return;
      }
      audioController.unload();
      updateAudioRuntime({
        isPlaying: false,
        currentTimeMs: 0,
        durationMs: 0,
        ready: false,
        error: null,
      });

      const localCheckPromise = restoreLocalAudioFileForSong(song);

      // Register Play handler SYNCHRONOUSLY so tapping Play immediately after opening a chart works!
      if (song.audio?.driveAudioFileId) {
        audioController.setMediaNeededHandler(() => {
          playRequestedWhileChecking = true;
          void localCheckPromise.then((restored) => {
            if (cancelled || useCifraStore.getState().activeSongId !== songId) return;
            if (restored) {
              if (!audioController.hasMediaLoaded()) {
                audioController.setMediaNeededHandler(null);
                audioController.setLoadedSourceKey(localKey);
                audioController.loadLocalFile(restored, true);
              }
              return;
            }
            void downloadFromDriveAndLoad(
              localKey,
              true,
              'Baixando áudio do Google Drive...',
            );
          });
        });
      } else {
        audioController.setMediaNeededHandler(null);
      }

      void localCheckPromise.then(async (restoredFile) => {
        if (cancelled || useCifraStore.getState().activeSongId !== songId) return;
        if (restoredFile) {
          audioController.setMediaNeededHandler(null);
          audioController.setLoadedSourceKey(localKey);
          audioController.loadLocalFile(restoredFile, playRequestedWhileChecking);
          return;
        }

        if (song.audio?.driveAudioFileId) {
          if (autoDownloadDriveAudio && useGoogleSyncStore.getState().session) {
            const loaded = await downloadFromDriveAndLoad(
              localKey,
              playRequestedWhileChecking,
              'Baixando áudio do Google Drive...',
            );
            if (loaded || cancelled || useCifraStore.getState().activeSongId !== songId) return;
          } else {
            // Lazy on-demand download: wait until the user presses Play!
            return;
          }
        }

        audioController.unload();
        audioController.setMediaNeededHandler(null);
        updateAudioRuntime({
          isPlaying: false,
          currentTimeMs: 0,
          durationMs: 0,
          ready: false,
          error: `Áudio local "${song.audio?.localFileName ?? ''}" precisa ser vinculado novamente (arraste o arquivo ou clique na pasta).`,
        });
      });
      return () => {
        cancelled = true;
        audioController.setMediaNeededHandler(null);
      };
    }

    if (ytId) {
      const ytKey = `yt:${songId}:${ytId}:${song.audio?.driveAudioFileId ?? ''}:${song.audio?.driveAudioSizeBytes ?? ''}`;
      if (audioController.getLoadedSourceKey() === ytKey && audioController.hasMediaLoaded()) {
        return;
      }

      // Stop previous song's audio immediately while checking offline cache
      audioController.unload();
      audioController.setMediaNeededHandler(null);
      updateAudioRuntime({
        isPlaying: false,
        currentTimeMs: 0,
        durationMs: 0,
        ready: false,
        error: null,
      });

      const tryLoadLocalOfflineCache = async (): Promise<boolean> => {
        const cachedDb = await loadAudioFileFromDb(songId);
        if (cachedDb && cachedDb.bytes && cachedDb.bytes.byteLength > 0) {
          if (
            !isCachedAudioValidForSong(
              cachedDb.bytes,
              song,
              cachedDb.mimeType || 'audio/mpeg',
              cachedDb.fileName || `yt__${ytId}.mp3`,
            )
          ) {
            // Evict truncated or stale offline cache so a repaired Drive MP3 is fetched cleanly
            await deleteAudioFileFromDb(songId);
            return false;
          }
          if (cancelled || useCifraStore.getState().activeSongId !== songId) return true;
          const file = new File([cachedDb.bytes], cachedDb.fileName || `yt__${ytId}.mp3`, {
            type: cachedDb.mimeType || 'audio/mpeg',
          });
          audioController.setMediaNeededHandler(null);
          audioController.setLoadedSourceKey(ytKey);
          audioController.loadLocalFile(file, playRequestedWhileChecking);
          updateAudioRuntime({ error: null });
          return true;
        }
        return false;
      };

      if (!isYouTubeMp3DownloadSupported()) {
        const localCachePromise = tryLoadLocalOfflineCache();

        // Register Play handler synchronously so tapping Play immediately works without waiting for DB read
        if (song.audio?.driveAudioFileId) {
          audioController.setMediaNeededHandler(() => {
            playRequestedWhileChecking = true;
            void localCachePromise.then((loadedLocal) => {
              if (loadedLocal || cancelled || useCifraStore.getState().activeSongId !== songId) {
                return;
              }
              void downloadFromDriveAndLoad(
                ytKey,
                true,
                'Baixando MP3 do Google Drive...',
              );
            });
          });
        }

        // Mobile (Android/iOS): play offline IndexedDB cache immediately, or download from Drive only on Play (unless auto-download is enabled)
        void localCachePromise.then(async (loadedLocal) => {
          if (loadedLocal || cancelled || useCifraStore.getState().activeSongId !== songId) return;

          if (song.audio?.driveAudioFileId) {
            if ((autoDownloadDriveAudio || playRequestedWhileChecking) && useGoogleSyncStore.getState().session) {
              const loadedDrive = await downloadFromDriveAndLoad(
                ytKey,
                playRequestedWhileChecking,
                'Baixando MP3 do Google Drive...',
              );
              if (loadedDrive || cancelled || useCifraStore.getState().activeSongId !== songId) {
                return;
              }
            } else {
              // Wait until user presses Play to download from Drive!
              return;
            }
          }

          updateAudioRuntime({
            error:
              'MP3 do YouTube ainda não sincronizado. Ative "Sincronizar áudios no Google Drive" nas Configurações no Mac para trazer o MP3 automaticamente, ou vincule um arquivo local.',
          });
        });
        return () => {
          cancelled = true;
          audioController.setMediaNeededHandler(null);
        };
      }

      // Desktop/Web: join or start background yt-dlp MP3 cache download, falling back to Drive on demand or if auto-download is enabled
      void ensureYouTubeMp3Cached(ytId).then(async (res) => {
        if (cancelled || useCifraStore.getState().activeSongId !== songId) return;
        if (res.ok && res.audioUrl) {
          audioController.setMediaNeededHandler(null);
          audioController.setLoadedSourceKey(ytKey);
          audioController.loadAudioUrl(res.audioUrl, playRequestedWhileChecking);
          updateAudioRuntime({ error: null });
          // If opt-in Drive audio sync is enabled and this YouTube MP3 isn't in Drive yet
          // (or its Drive copy has a suspicious/truncated size), back it up / repair it in background
          if (
            (!song.audio?.driveAudioFileId ||
              isSuspiciousRemoteAudioSize(
                song.audio.driveAudioSizeBytes,
                song.audio.driveAudioFileName,
              )) &&
            useSettingsStore.getState().syncAudioWithDrive &&
            useGoogleSyncStore.getState().session
          ) {
            void useGoogleSyncStore.getState().syncAudiosNow({ silent: true });
          }
        } else {
          const loadedLocal = await tryLoadLocalOfflineCache();
          if (loadedLocal || cancelled || useCifraStore.getState().activeSongId !== songId) return;
          if (song.audio?.driveAudioFileId) {
            if ((autoDownloadDriveAudio || playRequestedWhileChecking) && useGoogleSyncStore.getState().session) {
              const loadedDrive = await downloadFromDriveAndLoad(
                ytKey,
                playRequestedWhileChecking,
                'Baixando MP3 do Google Drive...',
              );
              if (loadedDrive || cancelled || useCifraStore.getState().activeSongId !== songId) {
                return;
              }
            } else {
              audioController.setMediaNeededHandler(() => {
                void downloadFromDriveAndLoad(
                  ytKey,
                  true,
                  'Baixando MP3 do Google Drive...',
                );
              });
              return;
            }
          }
          updateAudioRuntime({
            error: res.error ?? 'Não foi possível baixar o MP3 do YouTube.',
          });
        }
      });
      return () => {
        cancelled = true;
        audioController.setMediaNeededHandler(null);
      };
    }

    if (audioController.getLoadedSourceKey() !== null) {
      audioController.unload();
      audioController.setMediaNeededHandler(null);
      updateAudioRuntime({
        isPlaying: false,
        currentTimeMs: 0,
        durationMs: 0,
        ready: false,
        error: null,
      });
    } else {
      audioController.setMediaNeededHandler(null);
    }

    return () => {
      cancelled = true;
      audioController.setMediaNeededHandler(null);
    };
  }, [
    song,
    song?.id,
    song?.audio?.sourceType,
    song?.audio?.localAudioId,
    song?.audio?.localFileName,
    song?.audio?.driveAudioFileId,
    song?.audio?.driveAudioSizeBytes,
    song?.audio?.videoId,
    song?.audio?.resolvedYoutubeId,
    autoDownloadDriveAudio,
    audioController,
    updateAudioRuntime,
  ]);
}
