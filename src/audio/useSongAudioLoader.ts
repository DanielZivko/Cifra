import { useEffect, useMemo } from 'react';
import { useCifraStore } from '../store/useCifraStore';
import type { CifraAudioController } from './audioController';
import { deleteAudioFileFromDb, loadAudioFileFromDb } from '../store/db';
import { useSettingsStore } from '../store/useSettingsStore';
import { useGoogleSyncStore } from '../sync/useGoogleSyncStore';
import { isCachedAudioValidForSong } from '../sync/audioDriveSync';
import {
  buildLocalAudioSourceKey,
  restoreLocalAudioFileForSong,
} from './localAudioPersistence';

/** Deduplicate concurrent on-demand Drive downloads per song ID (e.g. double-tapping Play). */
const inFlightDriveAudioDownloads = new Map<string, Promise<File | null>>();

/**
 * Automatically loads the active song's audio in BOTH Visualization Mode and Editor Mode:
 * - Local files (`sourceType === 'local'`): IndexedDB / macOS backup / Google Drive lazy download (Web Audio + WSOLA pitch).
 * - YouTube links with existing offline IndexedDB or Google Drive MP3: uses that MP3 (offline + WSOLA pitch).
 * - All other YouTube links (new or without local/Drive MP3): loads directly via subtle YouTube IFrame Player API
 *   (fast low-quality startup, full beat/measure sync, original pitch in Visualization Mode, works on all platforms).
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

      // Stop previous song's audio immediately while preserving a warm YouTube iframe across YT->YT switches
      audioController.pauseForTrackSwitchPreserveYouTube();
      audioController.setMediaNeededHandler(null);
      updateAudioRuntime({
        isPlaying: false,
        currentTimeMs: 0,
        durationMs: 0,
        ready: false,
        error: null,
      });

      const loadViaYouTubeIframe = (autoPlay: boolean): void => {
        if (cancelled || useCifraStore.getState().activeSongId !== songId) return;
        audioController.setMediaNeededHandler(null);
        audioController.setLoadedSourceKey(ytKey);
        updateAudioRuntime({ error: null });
        void audioController.loadYouTube(ytId, autoPlay);
      };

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
            // Evict truncated or stale offline cache so a repaired Drive MP3 or IFrame loads cleanly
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

      const localCachePromise = tryLoadLocalOfflineCache();

      // Register synchronous Play handler so tapping Play right after opening a song is never lost
      const hasDriveMp3 = Boolean(song.audio?.driveAudioFileId);
      audioController.setMediaNeededHandler(() => {
        playRequestedWhileChecking = true;
        if (!hasDriveMp3) return;
        void localCachePromise.then(async (loadedLocal) => {
          if (loadedLocal || cancelled || useCifraStore.getState().activeSongId !== songId) {
            return;
          }
          if (useGoogleSyncStore.getState().session) {
            const loadedDrive = await downloadFromDriveAndLoad(
              ytKey,
              true,
              'Baixando MP3 do Google Drive...',
            );
            if (loadedDrive || cancelled || useCifraStore.getState().activeSongId !== songId) {
              return;
            }
          }
          // If Drive isn't connected or download fails, play seamlessly via YouTube IFrame API
          loadViaYouTubeIframe(true);
        });
      });

      void localCachePromise.then(async (loadedLocal) => {
        if (loadedLocal || cancelled || useCifraStore.getState().activeSongId !== songId) return;

        // If this YouTube song already has a backed-up MP3 in Google Drive and user is signed in,
        // preserve lazy/auto Drive MP3 support (with offline cache & WSOLA pitch shift).
        if (hasDriveMp3 && useGoogleSyncStore.getState().session) {
          if (autoDownloadDriveAudio || playRequestedWhileChecking) {
            const loadedDrive = await downloadFromDriveAndLoad(
              ytKey,
              playRequestedWhileChecking,
              'Baixando MP3 do Google Drive...',
            );
            if (loadedDrive || cancelled || useCifraStore.getState().activeSongId !== songId) {
              return;
            }
            // Drive download failed -> fall back cleanly to YouTube IFrame API
            loadViaYouTubeIframe(playRequestedWhileChecking);
            return;
          }
          // Lazy Drive download enabled: wait until user presses Play!
          return;
        }

        // Default for all YouTube links without local/Drive MP3: subtle YouTube IFrame Player API
        loadViaYouTubeIframe(playRequestedWhileChecking);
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
