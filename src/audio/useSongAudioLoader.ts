import { useEffect, useMemo } from 'react';
import { useCifraStore } from '../store/useCifraStore';
import type { CifraAudioController } from './audioController';
import {
  buildLocalAudioSourceKey,
  restoreLocalAudioFileForSong,
} from './localAudioPersistence';
import { ensureYouTubeMp3Cached } from './ytCacheManager';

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

      void restoreLocalAudioFileForSong(song).then((restoredFile) => {
        if (cancelled || useCifraStore.getState().activeSongId !== songId) return;
        if (restoredFile) {
          audioController.loadLocalFile(restoredFile);
        } else {
          audioController.unload();
          updateAudioRuntime({
            isPlaying: false,
            currentTimeMs: 0,
            durationMs: 0,
            ready: false,
            error: `Áudio local "${song.audio?.localFileName ?? ''}" precisa ser vinculado novamente (arraste o arquivo ou clique na pasta).`,
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    if (ytId) {
      const ytKey = `yt:${songId}:${ytId}`;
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

      // Joins any in-flight background download or starts a new one (never aborted on song switch!)
      void ensureYouTubeMp3Cached(ytId).then((res) => {
        if (cancelled || useCifraStore.getState().activeSongId !== songId) return;
        if (res.ok && res.audioUrl) {
          audioController.setLoadedSourceKey(ytKey);
          audioController.loadAudioUrl(res.audioUrl);
          updateAudioRuntime({ error: null });
        } else {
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
    song?.audio?.videoId,
    song?.audio?.resolvedYoutubeId,
    audioController,
    updateAudioRuntime,
  ]);
}
