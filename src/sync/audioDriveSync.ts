import type { SongDocument } from '../core/model/types';
import { genId } from '../core/model/defaults';
import { isNativeMacApp } from '../platform/tauriBridge';
import { loadAudioFileFromDb, saveAudioFileToDb } from '../store/db';
import { getYtCacheEntry, isYouTubeMp3DownloadSupported } from '../audio/ytCacheManager';
import type { DriveBinaryFileInfo, DriveSyncStorage } from './googleDriveClient';

export interface AudioSyncProgress {
  mode: 'upload' | 'download' | 'delete';
  done: number;
  total: number;
  currentFileName?: string;
}

export interface AudioDriveRefUpdate {
  songId: string;
  driveAudioFileId: string;
  driveAudioFileName: string;
  driveAudioMimeType: string;
  driveAudioSizeBytes: number;
}

export interface AudioDriveUsage {
  fileCount: number;
  totalBytes: number;
}

export interface AudioSyncUploadResult {
  audioFolderId: string;
  updates: AudioDriveRefUpdate[];
  uploadedCount: number;
  reusedCount: number;
  usage: AudioDriveUsage;
}

/**
 * Fast deterministic fingerprint over binary audio bytes (samples start/middle/end + byteLength
 * for very large WAV/FLAC files so hashing stays <5ms even on mobile CPUs).
 */
export function computeAudioBytesHash(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  const len = view.length;
  let h1 = 0x811c9dc5 ^ len;
  let h2 = 0x9e3779b9 ^ (len >>> 3);

  const mixRange = (start: number, end: number, stride = 1) => {
    for (let i = start; i < end; i += stride) {
      const b = view[i];
      h1 ^= b;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= b + (i & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
  };

  if (len <= 256 * 1024) {
    mixRange(0, len, 1);
  } else {
    const windowSize = 64 * 1024;
    const mid = Math.floor((len - windowSize) / 2);
    mixRange(0, windowSize, 2);
    mixRange(mid, mid + windowSize, 2);
    mixRange(len - windowSize, len, 2);
  }

  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${hex1}${hex2}`;
}

function inferAudioExtension(fileName?: string, mimeType?: string): string {
  const match = fileName?.match(/\.([a-zA-Z0-9]{2,5})$/);
  if (match) return match[1].toLowerCase();
  const mime = (mimeType ?? '').toLowerCase();
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac')) return 'm4a';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('flac')) return 'flac';
  if (mime.includes('webm')) return 'webm';
  return 'mp3';
}

export function buildDriveAudioFileName(
  song: SongDocument,
  bytes: ArrayBuffer,
  mimeType: string,
): string {
  const ytId = song.audio?.videoId || song.audio?.resolvedYoutubeId;
  if (ytId && song.audio?.sourceType !== 'local') {
    const safeYtId = ytId.replace(/[^a-zA-Z0-9_-]/g, '');
    return `yt__${safeYtId}.mp3`;
  }
  const ext = inferAudioExtension(song.audio?.localFileName, mimeType);
  return `local__${computeAudioBytesHash(bytes)}.${ext}`;
}

async function readLocalBytesForSong(
  song: SongDocument,
): Promise<{ bytes: ArrayBuffer; fileName: string; mimeType: string } | null> {
  if (!song.audio) return null;

  // 1. Local audio file stored in IndexedDB or native macOS disk backup
  if (song.audio.sourceType === 'local') {
    const stored = await loadAudioFileFromDb(song.id);
    if (stored && stored.bytes && stored.bytes.byteLength > 0) {
      return {
        bytes: stored.bytes,
        fileName: stored.fileName || song.audio.localFileName || 'audio.mp3',
        mimeType: stored.mimeType || 'audio/mpeg',
      };
    }
    if (isNativeMacApp()) {
      try {
        const res = await fetch(`/api/local-audio/file/${encodeURIComponent(song.id)}`);
        if (res.ok) {
          const bytes = await res.arrayBuffer();
          if (bytes.byteLength > 0) {
            return {
              bytes,
              fileName: song.audio.localFileName || 'audio.mp3',
              mimeType: res.headers.get('Content-Type') || 'audio/mpeg',
            };
          }
        }
      } catch {
        // Ignore fetch error
      }
    }
    return null;
  }

  // 2. Cached YouTube MP3 (either in IndexedDB from previous Drive download, or desktop yt-cache)
  const ytId = song.audio.videoId || song.audio.resolvedYoutubeId;
  if (!ytId) return null;

  const storedYt = await loadAudioFileFromDb(song.id);
  if (storedYt && storedYt.bytes && storedYt.bytes.byteLength > 0) {
    return {
      bytes: storedYt.bytes,
      fileName: storedYt.fileName || `yt__${ytId}.mp3`,
      mimeType: storedYt.mimeType || 'audio/mpeg',
    };
  }

  if (!isYouTubeMp3DownloadSupported()) return null;

  const cacheEntry = getYtCacheEntry(ytId);
  const candidateUrl =
    cacheEntry.status === 'cached' && cacheEntry.audioUrl
      ? cacheEntry.audioUrl
      : `/api/yt-cache/file/${encodeURIComponent(ytId)}.mp3`;

  try {
    const res = await fetch(candidateUrl);
    if (!res.ok) return null;
    const contentType = res.headers.get('Content-Type') || 'audio/mpeg';
    // Avoid mistaking HTML SPA fallback responses for MP3 bytes
    if (contentType.includes('text/html')) return null;
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength < 1024) return null;
    return {
      bytes,
      fileName: `yt__${ytId}.mp3`,
      mimeType: contentType.startsWith('audio/') ? contentType : 'audio/mpeg',
    };
  } catch {
    return null;
  }
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) {
    return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  }
  return `${(mb / 1024).toFixed(2)} GB`;
}

/**
 * Uploads any local audio files and cached YouTube MP3s that are not yet backed up to `Cifra/Audio`.
 * Deduplicates by stable filename (videoId for YouTube, byte-hash for local files).
 */
export async function syncLocalAndYouTubeAudiosToDrive(input: {
  storage: DriveSyncStorage;
  rootFolderId: string;
  knownAudioFolderId?: string;
  songs: SongDocument[];
  onProgress?: (progress: AudioSyncProgress) => void;
}): Promise<AudioSyncUploadResult> {
  const { storage, rootFolderId, knownAudioFolderId, songs, onProgress } = input;
  if (
    !storage.ensureAudioFolder ||
    !storage.listFilesInFolder ||
    !storage.upsertBinaryFile
  ) {
    throw new Error('Cliente Google Drive não suporta sincronização binária de áudio.');
  }

  const audioFolderId = await storage.ensureAudioFolder(rootFolderId, knownAudioFolderId);
  const existingFiles = await storage.listFilesInFolder(audioFolderId);
  const byName = new Map<string, DriveBinaryFileInfo>();
  const byId = new Map<string, DriveBinaryFileInfo>();
  for (const f of existingFiles) {
    byName.set(f.name, f);
    byId.set(f.id, f);
  }

  // Filter candidate songs that have audio configured
  const candidates = songs.filter(
    (s) =>
      s.audio &&
      (s.audio.sourceType === 'local' || Boolean(s.audio.videoId || s.audio.resolvedYoutubeId)),
  );

  const updates: AudioDriveRefUpdate[] = [];
  let uploadedCount = 0;
  let reusedCount = 0;
  let processed = 0;
  const total = Math.max(1, candidates.length);

  for (const song of candidates) {
    // If song already points to an existing Drive audio file still present in Cifra/Audio, skip!
    if (song.audio?.driveAudioFileId && byId.has(song.audio.driveAudioFileId)) {
      processed += 1;
      continue;
    }

    // Quick path for YouTube songs: if `yt__<id>.mp3` already exists on Drive, link immediately
    const ytId = song.audio?.videoId || song.audio?.resolvedYoutubeId;
    if (ytId && song.audio?.sourceType !== 'local') {
      const expectedName = `yt__${ytId.replace(/[^a-zA-Z0-9_-]/g, '')}.mp3`;
      const existingYt = byName.get(expectedName);
      if (existingYt) {
        updates.push({
          songId: song.id,
          driveAudioFileId: existingYt.id,
          driveAudioFileName: existingYt.name,
          driveAudioMimeType: existingYt.mimeType || 'audio/mpeg',
          driveAudioSizeBytes: existingYt.sizeBytes,
        });
        reusedCount += 1;
        processed += 1;
        continue;
      }
    }

    const localData = await readLocalBytesForSong(song);
    if (!localData) {
      processed += 1;
      continue;
    }

    const driveName = buildDriveAudioFileName(song, localData.bytes, localData.mimeType);
    const existingMatch = byName.get(driveName);
    if (existingMatch) {
      updates.push({
        songId: song.id,
        driveAudioFileId: existingMatch.id,
        driveAudioFileName: existingMatch.name,
        driveAudioMimeType: existingMatch.mimeType || localData.mimeType,
        driveAudioSizeBytes: existingMatch.sizeBytes || localData.bytes.byteLength,
      });
      reusedCount += 1;
      processed += 1;
      continue;
    }

    onProgress?.({
      mode: 'upload',
      done: processed,
      total,
      currentFileName: song.meta.title || localData.fileName,
    });

    const uploaded = await storage.upsertBinaryFile(
      audioFolderId,
      undefined,
      driveName,
      localData.mimeType,
      localData.bytes,
    );
    byName.set(uploaded.name, uploaded);
    byId.set(uploaded.id, uploaded);
    updates.push({
      songId: song.id,
      driveAudioFileId: uploaded.id,
      driveAudioFileName: uploaded.name,
      driveAudioMimeType: uploaded.mimeType || localData.mimeType,
      driveAudioSizeBytes: uploaded.sizeBytes || localData.bytes.byteLength,
    });
    uploadedCount += 1;
    processed += 1;
    onProgress?.({
      mode: 'upload',
      done: processed,
      total,
      currentFileName: song.meta.title || localData.fileName,
    });
  }

  let totalBytes = 0;
  for (const f of byId.values()) {
    totalBytes += f.sizeBytes;
  }

  return {
    audioFolderId,
    updates,
    uploadedCount,
    reusedCount,
    usage: {
      fileCount: byId.size,
      totalBytes,
    },
  };
}

/**
 * Downloads a song's Drive-backed audio on demand and caches it in IndexedDB for instant offline playback.
 */
export async function downloadDriveAudioForSong(
  storage: DriveSyncStorage,
  song: SongDocument,
): Promise<File | null> {
  const fileId = song.audio?.driveAudioFileId;
  if (!fileId || !storage.downloadBinaryFile) return null;

  const bytes = await storage.downloadBinaryFile(fileId);
  if (!bytes || bytes.byteLength === 0) return null;

  const fileName =
    song.audio?.localFileName || song.audio?.driveAudioFileName || `${song.meta.title || 'audio'}.mp3`;
  const mimeType = song.audio?.driveAudioMimeType || 'audio/mpeg';
  const localAudioId = song.audio?.localAudioId ?? genId('aud');

  await saveAudioFileToDb(song.id, localAudioId, fileName, mimeType, bytes);
  return new File([bytes], fileName, { type: mimeType });
}

/**
 * Pre-downloads all Drive-synced audios missing from local IndexedDB (great for offline gig prep on Android/iPad).
 */
export async function downloadAllDriveAudiosOffline(
  storage: DriveSyncStorage,
  songs: SongDocument[],
  onProgress?: (progress: AudioSyncProgress) => void,
): Promise<{ downloadedCount: number; skippedCount: number }> {
  const targets = songs.filter((s) => Boolean(s.audio?.driveAudioFileId));
  let downloadedCount = 0;
  let skippedCount = 0;

  for (let i = 0; i < targets.length; i += 1) {
    const song = targets[i];
    const existing = await loadAudioFileFromDb(song.id);
    if (existing && existing.bytes && existing.bytes.byteLength > 0) {
      skippedCount += 1;
      continue;
    }
    onProgress?.({
      mode: 'download',
      done: i,
      total: targets.length,
      currentFileName: song.meta.title || song.audio?.driveAudioFileName,
    });
    const file = await downloadDriveAudioForSong(storage, song);
    if (file) downloadedCount += 1;
    onProgress?.({
      mode: 'download',
      done: i + 1,
      total: targets.length,
      currentFileName: song.meta.title || song.audio?.driveAudioFileName,
    });
  }

  return { downloadedCount, skippedCount };
}

/**
 * Queries current storage usage in `Cifra/Audio`.
 */
export async function fetchDriveAudioUsage(
  storage: DriveSyncStorage,
  rootFolderId: string,
  knownAudioFolderId?: string,
): Promise<{ audioFolderId: string; usage: AudioDriveUsage }> {
  if (!storage.ensureAudioFolder || !storage.listFilesInFolder) {
    return { audioFolderId: knownAudioFolderId ?? '', usage: { fileCount: 0, totalBytes: 0 } };
  }
  const audioFolderId = await storage.ensureAudioFolder(rootFolderId, knownAudioFolderId);
  const files = await storage.listFilesInFolder(audioFolderId);
  const totalBytes = files.reduce((acc, f) => acc + f.sizeBytes, 0);
  return {
    audioFolderId,
    usage: { fileCount: files.length, totalBytes },
  };
}

/**
 * Moves all audio files inside `Cifra/Audio` to Google Drive Trash (used when disabling audio sync and opting to delete remote files).
 */
export async function trashAllDriveAudioFiles(
  storage: DriveSyncStorage,
  rootFolderId: string,
  knownAudioFolderId?: string,
  onProgress?: (progress: AudioSyncProgress) => void,
): Promise<number> {
  if (!storage.ensureAudioFolder || !storage.listFilesInFolder) return 0;
  const audioFolderId = await storage.ensureAudioFolder(rootFolderId, knownAudioFolderId);
  const files = await storage.listFilesInFolder(audioFolderId);
  for (let i = 0; i < files.length; i += 1) {
    onProgress?.({
      mode: 'delete',
      done: i,
      total: files.length,
      currentFileName: files[i].name,
    });
    await storage.trashFile(files[i].id);
  }
  return files.length;
}
