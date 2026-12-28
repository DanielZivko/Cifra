import type { SongDocument } from '../core/model/types';
import { genId } from '../core/model/defaults';
import { isNativeMacApp } from '../platform/tauriBridge';
import { deleteAudioFileFromDb, loadAudioFileFromDb, saveAudioFileToDb } from '../store/db';
import { isCachedAudioValidForSong } from '../sync/audioDriveSync';
import { useCifraStore } from '../store/useCifraStore';
import type { CifraAudioController } from './audioController';

const AUDIO_EXTENSION_RE = /\.(mp3|wav|m4a|aac|ogg|opus|flac|webm|aiff|aif)$/i;

export function isSupportedAudioFile(file: Pick<File, 'name' | 'type'>): boolean {
  if (file.type && file.type.toLowerCase().startsWith('audio/')) return true;
  return AUDIO_EXTENSION_RE.test(file.name);
}

export function buildLocalAudioSourceKey(song: SongDocument): string | null {
  if (song.audio?.sourceType !== 'local') return null;
  const sizePart = song.audio.driveAudioSizeBytes ? `:${song.audio.driveAudioSizeBytes}` : '';
  return `local:${song.id}:${song.audio.localAudioId ?? song.audio.driveAudioFileId ?? song.audio.localFileName ?? ''}${sizePart}`;
}

/**
 * Loads a local audio file into the player, associates it with the active song,
 * and persists its raw bytes to IndexedDB (plus Application Support on native macOS)
 * so closing and reopening the app restores it automatically.
 */
export async function attachLocalAudioFileToActiveSong(
  file: File,
  audioController: CifraAudioController | null,
): Promise<{ songId: string; localAudioId: string }> {
  const store = useCifraStore.getState();
  const song = store.getActiveSong();
  const localAudioId = genId('aud');
  const sourceKey = `local:${song.id}:${localAudioId}`;

  const cleanTitle = file.name.replace(/\.[^.]+$/, '');
  store.setAudioConfig(
    {
      sourceType: 'local',
      url: file.name,
      localFileName: file.name,
      localAudioId,
    },
    { title: cleanTitle },
  );

  store.updateAudioRuntime({ error: null });
  if (audioController) {
    audioController.setLoadedSourceKey(sourceKey);
    try {
      audioController.loadLocalFile(file);
    } catch {
      // Non-browser test environments may omit URL.createObjectURL / Audio
    }
  }

  try {
    let bytes = await file.arrayBuffer();
    let mimeType = file.type || 'audio/mpeg';
    let storedName = file.name;

    // On native macOS, compress large local audio files to lightweight 96 kbps MP3
    // before persisting so Google Drive & mobile storage stay tiny.
    if (isNativeMacApp() && bytes.byteLength > 256 * 1024) {
      try {
        const compRes = await fetch(
          `/api/audio/compress?filename=${encodeURIComponent(file.name)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': mimeType },
            body: bytes,
          },
        );
        if (compRes.status === 200) {
          const compressed = await compRes.arrayBuffer();
          if (compressed.byteLength > 1024 && compressed.byteLength < bytes.byteLength) {
            bytes = compressed;
            mimeType = 'audio/mpeg';
            storedName = file.name.replace(/\.[^.]+$/, '') + '.mp3';
          }
        }
      } catch {
        // Keep original bytes if compression fails
      }
    }

    await saveAudioFileToDb(song.id, localAudioId, storedName, mimeType, bytes, {
      origin: 'local',
    });

    if (isNativeMacApp()) {
      const url = `/api/local-audio/save?songId=${encodeURIComponent(song.id)}&filename=${encodeURIComponent(storedName)}`;
      void fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': mimeType },
        body: bytes,
      }).catch(() => {});
    }
  } catch {
    // Playback still works for the active session even if storage quota fails
  }

  return { songId: song.id, localAudioId };
}

/**
 * Restores a song's persisted local audio file from IndexedDB (or native macOS disk backup).
 */
export async function restoreLocalAudioFileForSong(song: SongDocument): Promise<File | null> {
  if (song.audio?.sourceType !== 'local') return null;

  const stored = await loadAudioFileFromDb(song.id);
  if (stored && stored.bytes && stored.bytes.byteLength > 0) {
    if (isCachedAudioValidForSong(stored.bytes, song, stored.mimeType, stored.fileName)) {
      return new File([stored.bytes], stored.fileName || song.audio.localFileName || 'audio.mp3', {
        type: stored.mimeType || 'audio/mpeg',
      });
    }
    // Cached copy is truncated or older/smaller than the repaired Drive file: evict so Drive re-downloads
    if (song.audio.driveAudioFileId) {
      await deleteAudioFileFromDb(song.id);
    }
  }

  if (isNativeMacApp()) {
    try {
      const res = await fetch(`/api/local-audio/file/${encodeURIComponent(song.id)}`);
      if (res.ok) {
        const bytes = await res.arrayBuffer();
        if (bytes.byteLength > 0) {
          const fileName = song.audio.localFileName || 'audio.mp3';
          const mimeType = res.headers.get('Content-Type') || 'audio/mpeg';
          const localAudioId = song.audio.localAudioId ?? genId('aud');
          await saveAudioFileToDb(song.id, localAudioId, fileName, mimeType, bytes, {
            origin: 'local',
          });
          return new File([bytes], fileName, { type: mimeType });
        }
      }
    } catch {
      // Fallback gracefully when native cache has no file
    }
  }

  return null;
}
