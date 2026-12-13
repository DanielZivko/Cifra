import { useEffect, useMemo } from 'react';
import { useCifraStore } from '../store/useCifraStore';
import type { CifraAudioController } from './audioController';
import { loadAudioFileFromDb } from '../store/db';
import { useSettingsStore } from '../store/useSettingsStore';
import { useGoogleSyncStore } from '../sync/useGoogleSyncStore';
import {
  buildLocalAudioSourceKey,
  restoreLocalAudioFileForSong,
} from './localAudioPersistence';
import {
  ensureYouTubeMp3Cached,
  isYouTubeMp3DownloadSupported,
} from './ytCacheManager';

/**
 * Automatically loads the active song's linked audio (local file from IndexedDB/macOS
 * or background-cached YouTube MP3) in BOTH Visualization Mode and Editor Mode.
 *
 * - Background YouTube MP3 downloads continue uninterrupted when switching songs.
 * - Never falls back to YouTube IFrame embedding (MP3 cache only).
 */
export function useSongAudioLoader(audioController: CifraAudioController | null): void {
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const updateAudioRuntime = useCifraStore((s) => s.updateAudioRuntime);

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );

  useEffect(() => {
    if (!audioController || !song) return;
    let cancelled = false;
    const songId = song.id;

    const ytId = song.audio?.videoId || song.audio?.resolvedYoutubeId;
    const localKey = buildLocalAudioSourceKey(song);

    if (localKey) {
      if (audioController.getLoadedSourceKey() === localKey) return;
      audioController.unload();
      audioController.setLoadedSourceKey(localKey);
      updateAudioRuntime({
        isPlaying: false,
        currentTimeMs: 0,
        durationMs: 0,
        ready: false,
        error: null,
      });

      void restoreLocalAudioFileForSong(song).then(async (restoredFile) => {
        if (cancelled || useCifraStore.getState().activeSongId !== songId) return;
        if (restoredFile) {
          audioController.loadLocalFile(restoredFile);
          return;
        }

        // On-demand download from Google Drive when audio sync attached a Drive file
        if (song.audio?.driveAudioFileId && useGoogleSyncStore.getState().session) {
          useCifraStore.getState().showToast('Baixando áudio do Google Drive...');
          const driveFile = await useGoogleSyncStore.getState().downloadDriveAudioOnDemand(song);
          if (cancelled || useCifraStore.getState().activeSongId !== songId) return;
          if (driveFile) {
            audioController.loadLocalFile(driveFile);
            updateAudioRuntime({ error: null });
            return;
          }
        }

        audioController.unload();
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
      };
    }

    if (ytId) {
      const ytKey = `yt:${songId}:${ytId}:${song.audio?.driveAudioFileId ?? ''}`;
      if (audioController.getLoadedSourceKey() === ytKey) return;

      // Stop previous song's audio immediately while this song's MP3 loads/downloads in background
      audioController.unload();
      updateAudioRuntime({
        isPlaying: false,
        currentTimeMs: 0,
        durationMs: 0,
        ready: false,
        error: null,
      });

      const loadDriveBackedYouTubeMp3 = async (): Promise<boolean> => {
        // 1. Check offline IndexedDB cache first (works 100% offline on Android!)
        const cachedDb = await loadAudioFileFromDb(songId);
        if (cachedDb && cachedDb.bytes && cachedDb.bytes.byteLength > 0) {
          if (cancelled || useCifraStore.getState().activeSongId !== songId) return true;
          const file = new File([cachedDb.bytes], cachedDb.fileName || `yt__${ytId}.mp3`, {
            type: cachedDb.mimeType || 'audio/mpeg',
          });
          audioController.setLoadedSourceKey(ytKey);
          audioController.loadLocalFile(file);
          updateAudioRuntime({ error: null });
          return true;
        }

        // 2. Download on demand from Google Drive (Option A for Android/iOS!)
        if (song.audio?.driveAudioFileId && useGoogleSyncStore.getState().session) {
          useCifraStore.getState().showToast('Baixando MP3 do Google Drive...');
          const driveFile = await useGoogleSyncStore.getState().downloadDriveAudioOnDemand(song);
          if (cancelled || useCifraStore.getState().activeSongId !== songId) return true;
          if (driveFile) {
            audioController.setLoadedSourceKey(ytKey);
            audioController.loadLocalFile(driveFile);
            updateAudioRuntime({ error: null });
            return true;
          }
        }
        return false;
      };

      if (!isYouTubeMp3DownloadSupported()) {
        // Mobile (Android/iOS): play offline IndexedDB cache or download synced MP3 from Google Drive!
        void loadDriveBackedYouTubeMp3().then((loaded) => {
          if (loaded || cancelled || useCifraStore.getState().activeSongId !== songId) return;
          updateAudioRuntime({
            error:
              'MP3 do YouTube ainda não sincronizado. Ative "Sincronizar áudios no Google Drive" nas Configurações no Mac para trazer o MP3 automaticamente, ou vincule um arquivo local.',
          });
        });
        return () => {
          cancelled = true;
        };
      }

      // Desktop/Web: join or start background yt-dlp MP3 cache download, falling back to Drive if needed
      void ensureYouTubeMp3Cached(ytId).then(async (res) => {
        if (cancelled || useCifraStore.getState().activeSongId !== songId) return;
        if (res.ok && res.audioUrl) {
          audioController.setLoadedSourceKey(ytKey);
          audioController.loadAudioUrl(res.audioUrl);
          updateAudioRuntime({ error: null });
          // If opt-in Drive audio sync is enabled and this YouTube MP3 isn't in Drive yet, back it up in background
          if (
            !song.audio?.driveAudioFileId &&
            useSettingsStore.getState().syncAudioWithDrive &&
            useGoogleSyncStore.getState().session
          ) {
            void useGoogleSyncStore.getState().syncAudiosNow({ silent: true });
          }
        } else {
          const loadedFromDrive = await loadDriveBackedYouTubeMp3();
          if (loadedFromDrive || cancelled || useCifraStore.getState().activeSongId !== songId) return;
          updateAudioRuntime({
            error: res.error ?? 'Não foi possível baixar o MP3 do YouTube.',
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    if (audioController.getLoadedSourceKey() !== null) {
      audioController.unload();
      updateAudioRuntime({
        isPlaying: false,
        currentTimeMs: 0,
        durationMs: 0,
        ready: false,
        error: null,
      });
    }

    return () => {
      cancelled = true;
    };
  }, [
    song,
    song?.id,
    song?.audio?.sourceType,
    song?.audio?.localAudioId,
    song?.audio?.localFileName,
    song?.audio?.driveAudioFileId,
    song?.audio?.videoId,
    song?.audio?.resolvedYoutubeId,
    audioController,
    updateAudioRuntime,
  ]);
}
