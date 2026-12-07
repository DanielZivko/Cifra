import { useEffect, useMemo } from 'react';
import { useCifraStore } from '../store/useCifraStore';
import type { CifraAudioController } from './audioController';
import {
  buildLocalAudioSourceKey,
  restoreLocalAudioFileForSong,
} from './localAudioPersistence';
import { invokeDownloadYouTubeMp3, isTauriDesktop } from '../platform/tauriBridge';

/**
 * Automatically loads the active song's linked audio (local file from IndexedDB/macOS
 * or cached YouTube MP3) in BOTH Visualization Mode and Editor Mode without interrupting
 * playback when toggling between modes.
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

    const ytId = song.audio?.videoId || song.audio?.resolvedYoutubeId;
    const localKey = buildLocalAudioSourceKey(song);

    if (localKey) {
      if (audioController.getLoadedSourceKey() === localKey) return;
      audioController.setLoadedSourceKey(localKey);
      updateAudioRuntime({
        isPlaying: false,
        currentTimeMs: 0,
        durationMs: 0,
        ready: false,
        error: null,
      });

      void restoreLocalAudioFileForSong(song).then((restoredFile) => {
        if (cancelled) return;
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
      const ytKey = `yt:${song.id}:${ytId}`;
      if (audioController.getLoadedSourceKey() === ytKey) return;
      audioController.setLoadedSourceKey(ytKey);
      updateAudioRuntime({ error: null });

      void (async () => {
        try {
          let data: { ok?: boolean; audioUrl?: string; error?: string };
          if (isTauriDesktop()) {
            data = await invokeDownloadYouTubeMp3(ytId);
          } else {
            const res = await fetch('/api/yt-cache/download', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ videoId: ytId }),
            });
            data = (await res.json()) as { ok?: boolean; audioUrl?: string; error?: string };
            if (!res.ok) data = { ok: false, error: data.error };
          }
          if (cancelled) return;
          if (data.ok && data.audioUrl) {
            audioController.loadAudioUrl(data.audioUrl);
            return;
          }
        } catch {
          // fall back silently if cache endpoint unavailable
        }
        if (!cancelled) {
          await audioController.loadYouTube(ytId).catch(() => {});
        }
      })();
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
