import type { SongDocument } from '../core/model/types';
import { genId } from '../core/model/defaults';
import { isNativeMacApp } from '../platform/tauriBridge';
import {
  deleteAudioFileFromDb,
  evictOldestLocalAudiosForLimit,
  getLocalStorageUsage,
  loadAudioFileFromDb,
  saveAudioFileToDb,
} from '../store/db';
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

export type Mp3IntegrityState = 'incomplete' | 'verified-complete' | 'unknown';

/**
 * Inspects an MP3 buffer's Xing/Info header to distinguish:
 *  - `'incomplete'`: empty buffer, unfinalized ffmpeg `Xing` placeholder (`frames === 0 && bytes === 0`),
 *    or finalized header whose declared byte size exceeds the actual buffer (truncated transfer).
 *  - `'verified-complete'`: finalized `Xing`/`Info` header whose declared byte size matches the buffer.
 *  - `'unknown'`: non-MP3 audio or MP3 without a `Xing`/`Info` VBR/LAME header.
 */
export function inspectMp3Header(
  bytes: ArrayBuffer,
  mimeType?: string,
  fileName?: string,
): Mp3IntegrityState {
  const view = new Uint8Array(bytes);
  const len = view.length;
  if (len === 0) return 'incomplete';

  const lowerMime = (mimeType ?? '').toLowerCase();
  const lowerName = (fileName ?? '').toLowerCase();
  const hasId3 = len >= 10 && view[0] === 0x49 && view[1] === 0x44 && view[2] === 0x33; // "ID3"
  const hasMpegSync = len >= 2 && view[0] === 0xff && (view[1] & 0xe0) === 0xe0;
  const isMp3 =
    lowerMime.includes('mpeg') ||
    lowerMime.includes('mp3') ||
    lowerName.endsWith('.mp3') ||
    hasId3 ||
    hasMpegSync;
  if (!isMp3) return 'unknown';

  let offset = 0;
  if (hasId3) {
    const id3Flags = view[5];
    const tagSize =
      ((view[6] & 0x7f) << 21) |
      ((view[7] & 0x7f) << 14) |
      ((view[8] & 0x7f) << 7) |
      (view[9] & 0x7f);
    offset = 10 + tagSize + (id3Flags & 0x10 ? 10 : 0);
    while (offset < len && view[offset] === 0) {
      offset += 1;
    }
  }

  const readUint32BE = (pos: number): number =>
    ((view[pos] << 24) | (view[pos + 1] << 16) | (view[pos + 2] << 8) | view[pos + 3]) >>> 0;

  const scanEnd = Math.min(len - 12, offset + 2048);
  for (let i = offset; i <= scanEnd; i += 1) {
    const isXing =
      view[i] === 0x58 && view[i + 1] === 0x69 && view[i + 2] === 0x6e && view[i + 3] === 0x67;
    const isInfo =
      view[i] === 0x49 && view[i + 1] === 0x6e && view[i + 2] === 0x66 && view[i + 3] === 0x6f;
    if (!isXing && !isInfo) continue;

    const flags = readUint32BE(i + 4);
    const hasFrames = (flags & 0x01) !== 0;
    const hasBytes = (flags & 0x02) !== 0;
    let cursor = i + 8;
    let frames = 0;
    let declaredBytes = 0;
    if (hasFrames) {
      if (cursor + 4 > len) return 'incomplete';
      frames = readUint32BE(cursor);
      cursor += 4;
    }
    if (hasBytes) {
      if (cursor + 4 > len) return 'incomplete';
      declaredBytes = readUint32BE(cursor);
      cursor += 4;
    }

    if ((hasFrames || hasBytes) && frames === 0 && declaredBytes === 0) {
      return 'incomplete';
    }
    if (hasBytes && declaredBytes > 0) {
      return len < declaredBytes * 0.92 ? 'incomplete' : 'verified-complete';
    }
    return 'unknown';
  }

  return 'unknown';
}

/**
 * Detects truncated or unfinalized MP3 buffers before uploading to Drive or trusting a local cache.
 */
export function isIncompleteAudioBuffer(
  bytes: ArrayBuffer,
  mimeType?: string,
  fileName?: string,
): boolean {
  return inspectMp3Header(bytes, mimeType, fileName) === 'incomplete';
}

/**
 * Flags remote Drive audio files whose byte size is suspiciously truncated — either tiny
 * (< 128 KB ≈ 10s at 96 kbps) or an exact 64 KB / 256 KB flush boundary typical of an interrupted ffmpeg write.
 */
export function isSuspiciousRemoteAudioSize(sizeBytes?: number, fileName?: string): boolean {
  if (!sizeBytes || !Number.isFinite(sizeBytes) || sizeBytes <= 0) return true;
  if (sizeBytes < 128 * 1024) return true;
  if (/\.mp3$/i.test(fileName ?? '') && sizeBytes % (64 * 1024) === 0) return true;
  return false;
}

/**
 * Verifies whether locally cached IndexedDB audio bytes are complete and up to date with
 * the song's current Google Drive reference.
 */
export function isCachedAudioValidForSong(
  cachedBytes: ArrayBuffer | null | undefined,
  song: SongDocument,
  mimeType?: string,
  fileName?: string,
): boolean {
  if (!cachedBytes || cachedBytes.byteLength === 0) return false;
  const mp3State = inspectMp3Header(cachedBytes, mimeType, fileName);
  if (mp3State === 'incomplete') return false;
  const expectedDriveSize = song.audio?.driveAudioSizeBytes;
  if (
    song.audio?.driveAudioFileId &&
    typeof expectedDriveSize === 'number' &&
    expectedDriveSize > 0 &&
    cachedBytes.byteLength < Math.floor(expectedDriveSize * 0.98) &&
    mp3State !== 'verified-complete'
  ) {
    return false;
  }
  return true;
}

async function readLocalBytesForSong(
  song: SongDocument,
): Promise<{ bytes: ArrayBuffer; fileName: string; mimeType: string } | null> {
  if (!song.audio) return null;

  // 1. Local audio file stored in IndexedDB or native macOS disk backup
  if (song.audio.sourceType === 'local') {
    const stored = await loadAudioFileFromDb(song.id);
    if (
      stored &&
      stored.bytes &&
      stored.bytes.byteLength > 0 &&
      !isIncompleteAudioBuffer(
        stored.bytes,
        stored.mimeType || 'audio/mpeg',
        stored.fileName || song.audio.localFileName || 'audio.mp3',
      )
    ) {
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
          const fileName = song.audio.localFileName || 'audio.mp3';
          const mimeType = res.headers.get('Content-Type') || 'audio/mpeg';
          if (bytes.byteLength > 0 && !isIncompleteAudioBuffer(bytes, mimeType, fileName)) {
            return {
              bytes,
              fileName,
              mimeType,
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
  if (
    storedYt &&
    storedYt.bytes &&
    storedYt.bytes.byteLength > 0 &&
    !isIncompleteAudioBuffer(
      storedYt.bytes,
      storedYt.mimeType || 'audio/mpeg',
      storedYt.fileName || `yt__${ytId}.mp3`,
    )
  ) {
    return {
      bytes: storedYt.bytes,
      fileName: storedYt.fileName || `yt__${ytId}.mp3`,
      mimeType: storedYt.mimeType || 'audio/mpeg',
    };
  }

  if (!isYouTubeMp3DownloadSupported()) return null;

  const cacheEntry = getYtCacheEntry(ytId);
  // Never fetch from yt-cache while yt-dlp/ffmpeg is still downloading/encoding this video!
  if (cacheEntry.status === 'downloading') return null;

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
    const fileName = `yt__${ytId}.mp3`;
    const mimeType = contentType.startsWith('audio/') ? contentType : 'audio/mpeg';
    if (isIncompleteAudioBuffer(bytes, mimeType, fileName)) return null;
    return {
      bytes,
      fileName,
      mimeType,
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

  const maybeRepairExistingRemote = async (
    song: SongDocument,
    existing: DriveBinaryFileInfo,
    alreadyLinkedToSong: boolean,
  ): Promise<boolean> => {
    // If the remote file size looks truncated (e.g. partial 256 KB ffmpeg flush),
    // check whether we have a complete, larger local copy and PATCH the Drive file in place!
    if (isSuspiciousRemoteAudioSize(existing.sizeBytes, existing.name)) {
      const localData = await readLocalBytesForSong(song);
      if (localData && localData.bytes.byteLength > existing.sizeBytes + 4096) {
        onProgress?.({
          mode: 'upload',
          done: processed,
          total,
          currentFileName: song.meta.title || localData.fileName,
        });
        const repaired = await storage.upsertBinaryFile!(
          audioFolderId,
          existing.id,
          existing.name,
          localData.mimeType,
          localData.bytes,
        );
        byName.set(repaired.name, repaired);
        byId.set(repaired.id, repaired);
        updates.push({
          songId: song.id,
          driveAudioFileId: repaired.id,
          driveAudioFileName: repaired.name,
          driveAudioMimeType: repaired.mimeType || localData.mimeType,
          driveAudioSizeBytes: repaired.sizeBytes || localData.bytes.byteLength,
        });
        uploadedCount += 1;
        processed += 1;
        onProgress?.({
          mode: 'upload',
          done: processed,
          total,
          currentFileName: song.meta.title || localData.fileName,
        });
        return true;
      }
    }

    // Even when already linked, keep driveAudioSizeBytes synced if Drive file was repaired elsewhere
    if (alreadyLinkedToSong) {
      if (existing.sizeBytes > 0 && song.audio?.driveAudioSizeBytes !== existing.sizeBytes) {
        updates.push({
          songId: song.id,
          driveAudioFileId: existing.id,
          driveAudioFileName: existing.name,
          driveAudioMimeType: existing.mimeType || song.audio?.driveAudioMimeType || 'audio/mpeg',
          driveAudioSizeBytes: existing.sizeBytes,
        });
      }
      processed += 1;
      return true;
    }

    updates.push({
      songId: song.id,
      driveAudioFileId: existing.id,
      driveAudioFileName: existing.name,
      driveAudioMimeType: existing.mimeType || 'audio/mpeg',
      driveAudioSizeBytes: existing.sizeBytes,
    });
    reusedCount += 1;
    processed += 1;
    return true;
  };

  for (const song of candidates) {
    // If song already points to an existing Drive audio file still present in Cifra/Audio,
    // verify whether it needs self-healing repair or size metadata refresh before skipping!
    const linkedRemote = song.audio?.driveAudioFileId
      ? byId.get(song.audio.driveAudioFileId)
      : undefined;
    if (linkedRemote) {
      await maybeRepairExistingRemote(song, linkedRemote, true);
      continue;
    }

    // Quick path for YouTube songs: if `yt__<id>.mp3` already exists on Drive, link or repair it
    const ytId = song.audio?.videoId || song.audio?.resolvedYoutubeId;
    if (ytId && song.audio?.sourceType !== 'local') {
      const expectedName = `yt__${ytId.replace(/[^a-zA-Z0-9_-]/g, '')}.mp3`;
      const existingYt = byName.get(expectedName);
      if (existingYt) {
        await maybeRepairExistingRemote(song, existingYt, false);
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
      if (localData.bytes.byteLength > existingMatch.sizeBytes + 4096) {
        onProgress?.({
          mode: 'upload',
          done: processed,
          total,
          currentFileName: song.meta.title || localData.fileName,
        });
        const repaired = await storage.upsertBinaryFile(
          audioFolderId,
          existingMatch.id,
          existingMatch.name,
          localData.mimeType,
          localData.bytes,
        );
        byName.set(repaired.name, repaired);
        byId.set(repaired.id, repaired);
        updates.push({
          songId: song.id,
          driveAudioFileId: repaired.id,
          driveAudioFileName: repaired.name,
          driveAudioMimeType: repaired.mimeType || localData.mimeType,
          driveAudioSizeBytes: repaired.sizeBytes || localData.bytes.byteLength,
        });
        uploadedCount += 1;
        processed += 1;
        onProgress?.({
          mode: 'upload',
          done: processed,
          total,
          currentFileName: song.meta.title || localData.fileName,
        });
        continue;
      }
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

export interface DownloadDriveAudioOptions {
  /** Maximum local device audio cache limit in bytes (evicts least-recently-played Drive audios first) */
  maxLocalAudioBytes?: number;
  /** Songs known to have Drive backups (eligible for safe re-downloadable eviction) */
  driveBackedSongIds?: Set<string>;
  /** All currently existing song IDs (records outside this set are orphaned and safe to evict) */
  existingSongIds?: Set<string>;
}

/**
 * Downloads a song's Drive-backed audio on demand and caches it in IndexedDB for instant offline playback,
 * enforcing the user's configured local audio cache limit via LRU eviction.
 */
export async function downloadDriveAudioForSong(
  storage: DriveSyncStorage,
  song: SongDocument,
  options: DownloadDriveAudioOptions = {},
): Promise<File | null> {
  const fileId = song.audio?.driveAudioFileId;
  if (!fileId || !storage.downloadBinaryFile) return null;

  const bytes = await storage.downloadBinaryFile(fileId);
  if (!bytes || bytes.byteLength === 0) return null;

  const fileName =
    song.audio?.localFileName || song.audio?.driveAudioFileName || `${song.meta.title || 'audio'}.mp3`;
  const mimeType = song.audio?.driveAudioMimeType || 'audio/mpeg';
  const localAudioId = song.audio?.localAudioId ?? genId('aud');
  const mp3State = inspectMp3Header(bytes, mimeType, fileName);

  const expectedSize = song.audio?.driveAudioSizeBytes;
  if (
    typeof expectedSize === 'number' &&
    expectedSize > 0 &&
    bytes.byteLength < Math.floor(expectedSize * 0.98) &&
    mp3State !== 'verified-complete'
  ) {
    throw new Error(
      `Áudio baixado do Google Drive veio incompleto (${bytes.byteLength} de ${expectedSize} bytes).`,
    );
  }

  // If the file on Drive itself has an unfinalized/truncated MP3 header, do NOT pin it permanently
  // in IndexedDB so the device automatically downloads the complete file once Drive is repaired.
  if (mp3State === 'incomplete') {
    await deleteAudioFileFromDb(song.id);
    return new File([bytes], fileName, { type: mimeType });
  }

  if (
    typeof options.maxLocalAudioBytes === 'number' &&
    Number.isFinite(options.maxLocalAudioBytes) &&
    options.maxLocalAudioBytes > 0
  ) {
    await evictOldestLocalAudiosForLimit({
      maxBytes: options.maxLocalAudioBytes,
      incomingBytes: bytes.byteLength,
      protectSongId: song.id,
      driveBackedSongIds: options.driveBackedSongIds,
      existingSongIds: options.existingSongIds,
    });
  }

  await saveAudioFileToDb(song.id, localAudioId, fileName, mimeType, bytes, {
    origin: 'drive',
  });
  return new File([bytes], fileName, { type: mimeType });
}

/**
 * Pre-downloads all Drive-synced audios missing from local IndexedDB (great for offline gig prep on Android/iPad),
 * stopping cleanly if the configured local audio storage limit is reached so mobile data is never wasted.
 */
export async function downloadAllDriveAudiosOffline(
  storage: DriveSyncStorage,
  songs: SongDocument[],
  onProgress?: (progress: AudioSyncProgress) => void,
  options: DownloadDriveAudioOptions = {},
): Promise<{ downloadedCount: number; skippedCount: number; stoppedByLimit: boolean }> {
  const targets = songs.filter((s) => Boolean(s.audio?.driveAudioFileId));
  const driveBackedSongIds =
    options.driveBackedSongIds ?? new Set(targets.map((s) => s.id));
  const existingSongIds = options.existingSongIds ?? new Set(songs.map((s) => s.id));
  const maxBytes =
    typeof options.maxLocalAudioBytes === 'number' &&
    Number.isFinite(options.maxLocalAudioBytes) &&
    options.maxLocalAudioBytes > 0
      ? options.maxLocalAudioBytes
      : null;

  let downloadedCount = 0;
  let skippedCount = 0;
  let stoppedByLimit = false;
  let batchDownloadedBytes = 0;
  let baseNonEvictableBytes = 0;

  if (maxBytes !== null) {
    const usage = await getLocalStorageUsage({
      driveBackedSongIds,
      existingSongIds,
    });
    baseNonEvictableBytes = Math.max(0, usage.audioBytes - usage.evictableAudioBytes);
  }

  for (let i = 0; i < targets.length; i += 1) {
    const song = targets[i];
    const existing = await loadAudioFileFromDb(song.id);
    if (
      existing &&
      isCachedAudioValidForSong(existing.bytes, song, existing.mimeType, existing.fileName)
    ) {
      skippedCount += 1;
      if (maxBytes !== null) {
        batchDownloadedBytes += existing.sizeBytes ?? existing.bytes.byteLength;
      }
      continue;
    }

    if (maxBytes !== null) {
      const estSize = song.audio?.driveAudioSizeBytes ?? 0;
      if (
        downloadedCount + skippedCount > 0 &&
        baseNonEvictableBytes + batchDownloadedBytes + estSize > maxBytes
      ) {
        stoppedByLimit = true;
        break;
      }
    }

    onProgress?.({
      mode: 'download',
      done: i,
      total: targets.length,
      currentFileName: song.meta.title || song.audio?.driveAudioFileName,
    });
    const file = await downloadDriveAudioForSong(storage, song, {
      maxLocalAudioBytes: maxBytes ?? undefined,
      driveBackedSongIds,
      existingSongIds,
    });
    if (file) {
      downloadedCount += 1;
      batchDownloadedBytes += file.size;
    }
    onProgress?.({
      mode: 'download',
      done: i + 1,
      total: targets.length,
      currentFileName: song.meta.title || song.audio?.driveAudioFileName,
    });

    if (maxBytes !== null && baseNonEvictableBytes + batchDownloadedBytes >= maxBytes) {
      if (i < targets.length - 1) {
        stoppedByLimit = true;
      }
      break;
    }
  }

  return { downloadedCount, skippedCount, stoppedByLimit };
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
