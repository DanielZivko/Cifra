import type { Setlist, SongDocument } from '../core/model/types';
import { createDemoLibrary, genId, normalizeLibrarySetlists } from '../core/model/defaults';
import { parseCifraBundle, serializeSongBundle } from '../core/export/cifraBundle';
import type {
  PersistedSyncState,
  SyncedEntityMeta,
  SyncTombstone,
} from '../store/db';
import {
  buildSetlistDriveFileName,
  buildSongDriveFileName,
  runWithConcurrency,
  type DriveManifestEntry,
  type DriveSyncManifest,
  type DriveSyncStorage,
} from './googleDriveClient';

export interface SyncProgress {
  phase: 'checking' | 'syncing' | 'finalizing';
  done: number;
  total: number;
}

export interface SyncConflictInfo {
  originalSongId: string;
  title: string;
  conflictSongId: string;
  conflictVersionLabel: string;
}

export interface SyncCycleInput {
  localSongs: SongDocument[];
  localSetlists: Setlist[];
  syncState: PersistedSyncState;
  storage: DriveSyncStorage;
  accountEmail: string;
  now?: number;
  onProgress?: (progress: SyncProgress) => void;
  /** When true, keep Drive audio file references (`driveAudioFileId`, etc.) during hashing & upload */
  includeDriveAudioRefs?: boolean;
}

export interface SyncCycleResult {
  songs: SongDocument[];
  setlists: Setlist[];
  deletedSongIds: string[];
  deletedSetlistIds: string[];
  nextSyncState: PersistedSyncState;
  uploadedCount: number;
  downloadedCount: number;
  deletedLocalCount: number;
  trashedRemoteCount: number;
  conflicts: SyncConflictInfo[];
  changedLocal: boolean;
  changedRemote: boolean;
  /** Items that failed to sync (kept for the next cycle; progress of the others is saved). */
  failedCount?: number;
  firstError?: string;
}

/**
 * Strips device-local audio blob references before hashing or uploading to Google Drive,
 * while preserving YouTube/Spotify URLs, videoId, and beatSync maps!
 *
 * When `includeDriveAudioRefs` is true (opt-in audio sync enabled), preserves `driveAudio*`
 * references (and `localFileName` when backed by Drive) so other devices can download the
 * synced audio on demand.
 */
export function stripLocalOnlyAudio(
  song: SongDocument,
  includeDriveAudioRefs = false,
): SongDocument {
  if (!song.audio) return song;
  const hasDriveFields = Boolean(
    song.audio.driveAudioFileId ||
      song.audio.driveAudioFileName ||
      song.audio.driveAudioMimeType ||
      song.audio.driveAudioSizeBytes !== undefined,
  );
  if (song.audio.sourceType !== 'local' && (includeDriveAudioRefs || !hasDriveFields)) {
    return song;
  }

  const cloned = JSON.parse(JSON.stringify(song)) as SongDocument;
  if (!cloned.audio) return cloned;

  if (!includeDriveAudioRefs) {
    delete cloned.audio.driveAudioFileId;
    delete cloned.audio.driveAudioFileName;
    delete cloned.audio.driveAudioMimeType;
    delete cloned.audio.driveAudioSizeBytes;
  }

  if (cloned.audio.sourceType === 'local') {
    const { localAudioId: _id, localFileName, ...rest } = cloned.audio;
    if (includeDriveAudioRefs && rest.driveAudioFileId) {
      cloned.audio = {
        ...rest,
        sourceType: 'local',
        url: localFileName || rest.driveAudioFileName || '',
        ...(localFileName ? { localFileName } : {}),
      };
    } else if (
      rest.syncMap &&
      (rest.syncMap.timestampsMs?.length > 0 || rest.syncMap.anchorUnrolledIndex > 0)
    ) {
      cloned.audio = { ...rest, sourceType: 'local', url: '' };
    } else {
      delete cloned.audio;
    }
  }
  return cloned;
}

/**
 * When downloading an updated song from Drive onto a device that already has a local MP3/WAV
 * attached to that song, preserve the device-local audio reference unless the remote song
 * explicitly attached a YouTube/external audio URL or a newer Drive audio file.
 */
export function preserveLocalAudioOnMerge(
  remoteSong: SongDocument,
  existingLocalSong?: SongDocument,
): SongDocument {
  const merged = JSON.parse(JSON.stringify(remoteSong)) as SongDocument;
  const localAudio = existingLocalSong?.audio;
  if (localAudio?.sourceType === 'local' && localAudio.localAudioId) {
    const remoteHasExternal =
      Boolean(merged.audio && merged.audio.sourceType !== 'local' && merged.audio.url);
    const remoteHasDifferentDriveAudio = Boolean(
      merged.audio?.driveAudioFileId &&
        localAudio.driveAudioFileId &&
        merged.audio.driveAudioFileId !== localAudio.driveAudioFileId,
    );
    if (!remoteHasExternal && !remoteHasDifferentDriveAudio) {
      merged.audio = {
        ...localAudio,
        ...(merged.audio?.driveAudioFileId
          ? {
              driveAudioFileId: merged.audio.driveAudioFileId,
              driveAudioFileName: merged.audio.driveAudioFileName,
              driveAudioMimeType: merged.audio.driveAudioMimeType,
              driveAudioSizeBytes: merged.audio.driveAudioSizeBytes,
            }
          : {}),
        syncMap: merged.audio?.syncMap ?? localAudio.syncMap,
      };
    }
  }
  return merged;
}

/**
 * Fast, synchronous, deterministic 64-bit dual-hash fingerprint over canonical JSON.
 * Streams characters directly into FNV/dual accumulators without allocating intermediate
 * concatenated JSON strings — 100% bit-for-bit identical to canonicalStringify hashing,
 * while being several times faster and GC-friendly for 4,000+ song libraries.
 */
export function computeCanonicalHash(value: unknown): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let idx = 0;

  const feedChar = (c: number) => {
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (idx & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
    idx += 1;
  };

  const feedStr = (s: string) => {
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= c + (idx & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b);
      idx += 1;
    }
  };

  const feedJsonString = (s: string) => {
    // Fast-path: plain strings without quotes, backslashes, or control characters
    let needsEscape = false;
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      if (c === 34 || c === 92 || c < 32 || (c >= 0xd800 && c <= 0xdfff)) {
        needsEscape = true;
        break;
      }
    }
    if (!needsEscape) {
      feedChar(34); // '"'
      feedStr(s);
      feedChar(34); // '"'
      return;
    }
    feedStr(JSON.stringify(s));
  };

  const visit = (v: unknown): void => {
    if (v === null) {
      feedStr('null');
      return;
    }
    const t = typeof v;
    if (t === 'string') {
      feedJsonString(v as string);
      return;
    }
    if (t === 'number') {
      feedStr(Number.isFinite(v as number) ? String(v) : 'null');
      return;
    }
    if (t === 'boolean') {
      feedStr(v ? 'true' : 'false');
      return;
    }
    if (t !== 'object') {
      // Matches Array.prototype.join behavior where undefined becomes ""
      if (v !== undefined) {
        const s = JSON.stringify(v);
        if (s !== undefined) feedStr(s);
      }
      return;
    }
    if (Array.isArray(v)) {
      feedChar(91); // '['
      for (let i = 0; i < v.length; i += 1) {
        if (i > 0) feedChar(44); // ','
        visit(v[i]);
      }
      feedChar(93); // ']'
      return;
    }
    const obj = v as Record<string, unknown>;
    const rawKeys = Object.keys(obj);
    const keys: string[] = [];
    for (let i = 0; i < rawKeys.length; i += 1) {
      const k = rawKeys[i];
      if (obj[k] !== undefined) keys.push(k);
    }
    keys.sort();
    feedChar(123); // '{'
    for (let i = 0; i < keys.length; i += 1) {
      if (i > 0) feedChar(44); // ','
      const k = keys[i];
      feedJsonString(k);
      feedChar(58); // ':'
      visit(obj[k]);
    }
    feedChar(125); // '}'
  };

  visit(value);

  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `h64:${hex1}${hex2}`;
}

/**
 * Computes a purely musical content hash for a SongDocument, ignoring all volatile/transport
 * metadata (`id`, `order`, `setlistId`, `createdAt`, `updatedAt`, internal element IDs,
 * device-local audio IDs/filenames, Drive audio file IDs, and empty optional fields).
 *
 * Used by conflict reconciliation so two musically identical charts NEVER spawn a false
 * "Conflito DD/MM" duplicate copy!
 */
export function computeMusicalContentHash(
  song: SongDocument,
  options?: { ignoreVersion?: boolean },
): string {
  const cleanMeta = {
    title: (song.meta.title ?? '').trim(),
    composer: (song.meta.composer ?? '').trim(),
    arranger: (song.meta.arranger ?? '').trim(),
    version: options?.ignoreVersion ? '' : (song.meta.version ?? '').trim(),
    genre: (song.meta.genre ?? '').trim(),
    key: (song.meta.key ?? '').trim(),
    bpm: typeof song.meta.bpm === 'number' && Number.isFinite(song.meta.bpm) ? song.meta.bpm : 0,
    timeSignature: {
      beats: song.meta.timeSignature?.beats ?? 4,
      beatType: song.meta.timeSignature?.beatType ?? 4,
    },
    barsPerSystem: song.meta.barsPerSystem ?? 4,
    measureWidthScale:
      typeof song.meta.measureWidthScale === 'number' ? song.meta.measureWidthScale : 1,
    chordStyle: song.meta.chordStyle ?? 'ireal',
    autoCapitalize: Boolean(song.meta.autoCapitalize),
    breakOnSection: Boolean(song.meta.breakOnSection),
  };

  const cleanMeasures = (song.measures ?? []).map((m) => ({
    section: m.section || undefined,
    leftBarline: m.leftBarline && m.leftBarline !== 'single' ? m.leftBarline : undefined,
    rightBarline: m.rightBarline && m.rightBarline !== 'single' ? m.rightBarline : undefined,
    repeatCount: m.repeatCount && m.repeatCount > 2 ? m.repeatCount : undefined,
    volta: m.volta,
    voltas: m.voltas && m.voltas.length > 0 ? m.voltas : undefined,
    voltaLabel: m.voltaLabel !== undefined ? m.voltaLabel : undefined,
    navMarkers: m.navMarkers && m.navMarkers.length > 0 ? m.navMarkers : undefined,
    navRepeatCount: m.navRepeatCount && m.navRepeatCount > 1 ? m.navRepeatCount : undefined,
    navJumpPosition: m.navJumpPosition && m.navJumpPosition !== 'above' ? m.navJumpPosition : undefined,
    repeatSymbol: m.repeatSymbol,
    timeSignature: m.timeSignature,
    widthScale: typeof m.widthScale === 'number' && Math.abs(m.widthScale - 1) > 1e-4 ? m.widthScale : undefined,
    spaceAbove: m.spaceAbove,
    lineBreakAfter: m.lineBreakAfter ? true : undefined,
    pageBreakAfter: m.pageBreakAfter ? true : undefined,
    slots: (m.slots ?? []).map((s) => ({
      beat: s.beat,
      rawText: (s.rawText ?? '').trim(),
      secondaryChord: s.secondaryChord?.trim() || undefined,
      fermata: s.fermata ? true : undefined,
      diamond: s.diamond ? true : undefined,
      breakHit: s.breakHit,
      small: s.small ? true : undefined,
    })),
    annotations:
      m.annotations && m.annotations.length > 0
        ? m.annotations.map((a) => ({
            beat: a.beat,
            text: (a.text ?? '').trim(),
            position: a.position,
            fontScale: a.fontScale,
          }))
        : undefined,
    rhythmAnnotations:
      m.rhythmAnnotations && m.rhythmAnnotations.length > 0
        ? m.rhythmAnnotations.map((r) => ({
            position: r.position,
            startBeatOffset: r.startBeatOffset && r.startBeatOffset > 1e-4 ? r.startBeatOffset : undefined,
            events: (r.events ?? []).map((ev) => ({
              duration: ev.duration,
              isRest: ev.isRest ? true : undefined,
              dotted: ev.dotted ? true : undefined,
              tieToNext: ev.tieToNext ? true : undefined,
            })),
          }))
        : undefined,
    ossia: m.ossia
      ? {
          clef: m.ossia.clef,
          keySignatureMode: m.ossia.keySignatureMode,
          customKey: m.ossia.customKey || undefined,
          octaveShift: m.ossia.octaveShift || undefined,
          startBeatOffset:
            m.ossia.startBeatOffset && m.ossia.startBeatOffset > 1e-4
              ? m.ossia.startBeatOffset
              : undefined,
          events: (m.ossia.events ?? []).map((ev) => ({
            duration: ev.duration,
            dotted: ev.dotted ? true : undefined,
            tuplet: ev.tuplet,
            isRest: ev.isRest ? true : undefined,
            pitches: (ev.pitches ?? []).map((p) => ({
              step: p.step,
              alter: p.alter,
              octave: p.octave,
              forceAccidental: p.forceAccidental ? true : undefined,
            })),
            tieToNext: ev.tieToNext ? true : undefined,
            articulations:
              ev.articulations && ev.articulations.length > 0 ? ev.articulations : undefined,
          })),
        }
      : undefined,
  }));

  const rawAudio = song.audio;
  const hasSyncMap = Boolean(
    rawAudio?.syncMap &&
      (rawAudio.syncMap.timestampsMs?.length > 0 || rawAudio.syncMap.anchorUnrolledIndex > 0),
  );
  const cleanAudio =
    rawAudio && (rawAudio.sourceType !== 'local' || hasSyncMap)
      ? {
          ...(rawAudio.sourceType !== 'local'
            ? {
                sourceType: rawAudio.sourceType,
                url: (rawAudio.url ?? '').trim(),
                videoId: rawAudio.videoId || undefined,
                spotifyId: rawAudio.spotifyId || undefined,
                resolvedYoutubeId: rawAudio.resolvedYoutubeId || undefined,
              }
            : { sourceType: 'local' as const }),
          ...(hasSyncMap ? { syncMap: rawAudio.syncMap } : {}),
        }
      : undefined;

  return computeCanonicalHash({
    meta: cleanMeta,
    measures: cleanMeasures,
    audio: cleanAudio,
  });
}

/**
 * Merges two musically identical copies of a song (e.g. differing only in Drive audio refs,
 * local audio IDs, setlistId/order, or timestamps) into one unified SongDocument without
 * ever creating a conflict duplicate.
 */
function mergeIdenticalSongs(local: SongDocument, remote: SongDocument): SongDocument {
  const localWins = (local.updatedAt ?? 0) >= (remote.updatedAt ?? 0);
  const base = localWins
    ? (JSON.parse(JSON.stringify(local)) as SongDocument)
    : preserveLocalAudioOnMerge(remote, local);

  // Preserve Drive audio metadata from whichever side carries it (preferring larger repaired size if same file)
  const driveAudioSource =
    remote.audio?.driveAudioFileId && local.audio?.driveAudioFileId
      ? remote.audio.driveAudioFileId === local.audio.driveAudioFileId &&
        (local.audio.driveAudioSizeBytes ?? 0) > (remote.audio.driveAudioSizeBytes ?? 0)
        ? local.audio
        : remote.audio
      : remote.audio?.driveAudioFileId
        ? remote.audio
        : local.audio?.driveAudioFileId
          ? local.audio
          : null;

  if (driveAudioSource) {
    base.audio = {
      ...(base.audio ?? {
        sourceType: driveAudioSource.sourceType,
        url: driveAudioSource.url ?? driveAudioSource.localFileName ?? '',
      }),
      driveAudioFileId: driveAudioSource.driveAudioFileId,
      driveAudioFileName: driveAudioSource.driveAudioFileName,
      driveAudioMimeType: driveAudioSource.driveAudioMimeType,
      driveAudioSizeBytes: driveAudioSource.driveAudioSizeBytes,
      ...(driveAudioSource.localFileName && !base.audio?.localFileName
        ? { localFileName: driveAudioSource.localFileName }
        : {}),
    };
  }

  // Keep device-local audio blob reference if present locally
  if (local.audio?.sourceType === 'local' && local.audio.localAudioId && base.audio?.sourceType === 'local') {
    base.audio.localAudioId = local.audio.localAudioId;
    if (local.audio.localFileName) {
      base.audio.localFileName = local.audio.localFileName;
    }
  }

  // Keep the richer syncMap if one side has beat taps
  const localTaps = local.audio?.syncMap?.timestampsMs?.length ?? 0;
  const remoteTaps = remote.audio?.syncMap?.timestampsMs?.length ?? 0;
  if (remoteTaps > localTaps && remote.audio?.syncMap && base.audio) {
    base.audio.syncMap = remote.audio.syncMap;
  } else if (localTaps > remoteTaps && local.audio?.syncMap && base.audio) {
    base.audio.syncMap = local.audio.syncMap;
  }

  // Union dismissed pattern suggestions from both sides so neither device loses dismissed decisions
  const mergedDismissed = Array.from(
    new Set([
      ...(local.dismissedSuggestionIds ?? []),
      ...(remote.dismissedSuggestionIds ?? []),
    ]),
  );
  if (mergedDismissed.length > 0) {
    base.dismissedSuggestionIds = mergedDismissed;
  } else {
    delete base.dismissedSuggestionIds;
  }

  base.updatedAt = Math.max(local.updatedAt ?? 0, remote.updatedAt ?? 0);
  return base;
}

const songSyncHashCache = new WeakMap<
  SongDocument,
  { updatedAt: number; withRefs?: string; withoutRefs?: string }
>();

export function computeSongSyncHash(
  song: SongDocument,
  includeDriveAudioRefs = false,
): string {
  // Big libraries (thousands of songs) re-hash on every cycle: memoize per immutable object.
  const cached = songSyncHashCache.get(song);
  const stamp = song.updatedAt ?? 0;
  const key = includeDriveAudioRefs ? 'withRefs' : 'withoutRefs';
  if (cached && cached.updatedAt === stamp && cached[key]) return cached[key] as string;
  const hash = computeSongSyncHashUncached(song, includeDriveAudioRefs);
  const entry = cached && cached.updatedAt === stamp ? cached : { updatedAt: stamp };
  entry[key] = hash;
  songSyncHashCache.set(song, entry);
  return hash;
}

function computeSongSyncHashUncached(
  song: SongDocument,
  includeDriveAudioRefs = false,
): string {
  const clean = stripLocalOnlyAudio(song, includeDriveAudioRefs);
  // Ignore volatile timestamps, legacy setlistId & order (membership lives in setlist files!)
  const {
    updatedAt: _u,
    createdAt: _c,
    order: _o,
    setlistId: _sl,
    ...content
  } = clean;
  return computeCanonicalHash(content);
}

export function computeMusicalContentHashIgnoringVersion(song: SongDocument): string {
  return computeMusicalContentHash(song, { ignoreVersion: true });
}

export function computeSetlistSyncHash(setlist: Setlist): string {
  const normalized = {
    id: setlist.id,
    name: setlist.name,
    order: setlist.order,
    ...(setlist.pinned ? { pinned: true } : {}),
    ...(setlist.archived ? { archived: true } : {}),
    entries: (setlist.entries ?? []).map((e) => ({
      songId: e.songId,
      ...(e.targetKey ? { targetKey: e.targetKey } : {}),
    })),
  };
  return computeCanonicalHash(normalized);
}

export function serializeSongForDrive(
  song: SongDocument,
  includeDriveAudioRefs = false,
): string {
  return serializeSongBundle(stripLocalOnlyAudio(song, includeDriveAudioRefs));
}

export function parseSongFromDrive(rawText: string): SongDocument {
  const bundle = parseCifraBundle(rawText);
  const song = bundle.songs[0];
  if (!song || !song.id) {
    throw new Error('Arquivo .cifra no Google Drive está incompleto ou sem ID.');
  }
  return song;
}

export function serializeSetlistForDrive(setlist: Setlist): string {
  const payload = {
    format: 'cifra-setlist',
    version: 1,
    setlist: {
      id: setlist.id,
      name: setlist.name,
      order: setlist.order,
      collapsed: false,
      ...(setlist.pinned ? { pinned: true } : {}),
      ...(setlist.archived ? { archived: true } : {}),
      updatedAt: setlist.updatedAt ?? 0,
      entries: (setlist.entries ?? []).map((e) => ({
        songId: e.songId,
        ...(e.targetKey ? { targetKey: e.targetKey } : {}),
      })),
    },
  };
  return JSON.stringify(payload, null, 2);
}

export function parseSetlistFromDrive(rawText: string): Setlist {
  const parsed = JSON.parse(rawText) as {
    setlist?: Setlist;
    id?: string;
    name?: string;
    order?: number;
    pinned?: boolean;
    archived?: boolean;
    updatedAt?: number;
    entries?: Setlist['entries'];
  };
  const sl = parsed.setlist ?? (parsed as unknown as Setlist);
  if (!sl || typeof sl.id !== 'string') {
    throw new Error('Arquivo de setlist inválido no Google Drive.');
  }
  return {
    id: sl.id,
    name: sl.name || 'Setlist',
    order: typeof sl.order === 'number' ? sl.order : 0,
    collapsed: false,
    ...(sl.pinned ? { pinned: true } : {}),
    ...(sl.archived ? { archived: true } : {}),
    updatedAt: typeof sl.updatedAt === 'number' ? sl.updatedAt : undefined,
    entries: Array.isArray(sl.entries) ? sl.entries : [],
  };
}

function computeDemoComparableSongHash(song: SongDocument): string {
  const normalized = {
    id: song.id,
    setlistId: song.setlistId,
    order: song.order,
    meta: song.meta,
    measures: song.measures.map((m) => ({
      ...m,
      id: '',
      slots: m.slots.map((s) => ({ ...s, id: '' })),
      annotations: m.annotations.map((a) => ({ ...a, id: '' })),
      rhythmAnnotations: m.rhythmAnnotations?.map((r) => ({
        ...r,
        id: '',
        events: r.events.map((ev) => ({ ...ev, id: '' })),
      })),
    })),
  };
  return computeCanonicalHash(normalized);
}

/**
 * Detects whether a device's local library is still the unmodified factory demo set
 * (e.g., on devices upgraded from IndexedDB v2 before `syncMeta.isPristineDemo` existed),
 * so first Google Drive sync cleanly adopts the user's real cloud library without merging
 * "Setlist 1"/"Setlist 2" or overwriting renamed playlists!
 */
export function isUnmodifiedFactoryDemoLibrary(
  localSongs: SongDocument[],
  localSetlists: Setlist[],
): boolean {
  if (localSongs.length === 0 && localSetlists.length === 0) return true;

  const factory = createDemoLibrary();
  const factorySongById = new Map(factory.songs.map((s) => [s.id, s]));
  const factorySetlistById = new Map(factory.setlists.map((sl) => [sl.id, sl]));

  if (localSongs.length > factory.songs.length || localSetlists.length > factory.setlists.length) {
    return false;
  }

  for (const s of localSongs) {
    const ref = factorySongById.get(s.id);
    if (!ref || computeDemoComparableSongHash(s) !== computeDemoComparableSongHash(ref)) {
      return false;
    }
  }
  for (const sl of localSetlists) {
    const ref = factorySetlistById.get(sl.id);
    if (!ref || computeSetlistSyncHash(sl) !== computeSetlistSyncHash(ref)) {
      return false;
    }
  }
  return true;
}

export function formatConflictVersionLabel(
  existingVersion: string | undefined,
  timestampMs: number,
): string {
  const d = new Date(timestampMs);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const base = existingVersion?.trim();
  if (base && !/conflito\s+\d{2}\/\d{2}/i.test(base)) {
    return `${base} (Conflito ${dd}/${mm})`;
  }
  return `Conflito ${dd}/${mm}`;
}

function mergeConcurrentSetlists(
  local: Setlist,
  remote: Setlist,
  localUpdatedAt: number,
  remoteUpdatedAt: number,
  deletedSongIds: Set<string>,
): Setlist {
  const primary = localUpdatedAt > remoteUpdatedAt ? local : remote;
  const secondary = localUpdatedAt > remoteUpdatedAt ? remote : local;

  const seen = new Set<string>();
  const mergedEntries: NonNullable<Setlist['entries']> = [];

  for (const entry of primary.entries ?? []) {
    if (deletedSongIds.has(entry.songId) || seen.has(entry.songId)) continue;
    seen.add(entry.songId);
    mergedEntries.push({ ...entry });
  }
  for (const entry of secondary.entries ?? []) {
    if (deletedSongIds.has(entry.songId) || seen.has(entry.songId)) continue;
    seen.add(entry.songId);
    mergedEntries.push({ ...entry });
  }

  return {
    id: primary.id,
    name: primary.name,
    order: primary.order,
    collapsed: local.collapsed ?? false,
    updatedAt: Math.max(localUpdatedAt, remoteUpdatedAt),
    entries: mergedEntries,
  };
}

/**
 * Executes a full offline-first 3-way reconciliation cycle against `Meu Drive/Cifra`.
 *
 * Guarantees:
 * - Zero data loss on concurrent offline edits (conflict copy created as independent version).
 * - Deletions propagate cleanly via tombstones and move remote Drive files to Trash (30-day recovery).
 * - Pristine factory demos on a brand-new device are replaced cleanly when the Drive already has data.
 * - Idle syncs perform only 1 manifest read and 0 writes.
 */
export async function runDriveSyncCycle(input: SyncCycleInput): Promise<SyncCycleResult> {
  const now = input.now ?? Date.now();
  const { storage, syncState, accountEmail, onProgress } = input;
  // Always preserve existing Drive audio references across devices during .cifra sync so
  // devices with audio-upload disabled (e.g. Android/Windows) compute the EXACT same hash
  // as devices with audio-upload enabled (e.g. Mac) and can download Drive MP3s on demand!
  const preserveDriveAudioRefs =
    input.includeDriveAudioRefs !== undefined ? Boolean(input.includeDriveAudioRefs) : true;

  onProgress?.({ phase: 'checking', done: 0, total: 1 });

  // Reset folder/manifest pointers if switching Google accounts
  const sameAccount = !syncState.accountEmail || syncState.accountEmail === accountEmail;
  const knownLayout = sameAccount
    ? {
        rootFolderId: syncState.rootFolderId,
        songsFolderId: syncState.songsFolderId,
        setlistsFolderId: syncState.setlistsFolderId,
      }
    : undefined;

  const layout = await storage.ensureFolderLayout(knownLayout);
  const manifestRes = await storage.readManifest(
    layout.rootFolderId,
    sameAccount ? syncState.manifestFileId : undefined,
  );

  const remoteManifest: DriveSyncManifest = manifestRes?.manifest ?? {
    schemaVersion: 1,
    updatedAt: 0,
    songsFolderId: layout.songsFolderId,
    setlistsFolderId: layout.setlistsFolderId,
    songs: {},
    setlists: {},
  };
  let manifestFileId = manifestRes?.fileId;

  const remoteHasActiveData =
    Object.values(remoteManifest.songs).some((e) => !e.deletedAt) ||
    Object.values(remoteManifest.setlists).some((e) => !e.deletedAt);

  // First login on a brand-new or unedited legacy device with factory demos: adopt Drive library cleanly
  const isDefaultDemo = isUnmodifiedFactoryDemoLibrary(input.localSongs, input.localSetlists);
  const discardPristineDemo = Boolean(
    remoteHasActiveData && (syncState.isPristineDemo || isDefaultDemo),
  );

  const localSongsMap = new Map<string, SongDocument>();
  if (!discardPristineDemo) {
    for (const s of input.localSongs) {
      localSongsMap.set(s.id, s);
    }
  }

  const localSetlistsMap = new Map<string, Setlist>();
  if (!discardPristineDemo) {
    for (const sl of normalizeLibrarySetlists(input.localSetlists, input.localSongs)) {
      localSetlistsMap.set(sl.id, sl);
    }
  }

  const baseSongs: Record<string, SyncedEntityMeta> = sameAccount ? syncState.syncedSongs : {};
  const baseSetlists: Record<string, SyncedEntityMeta> = sameAccount
    ? syncState.syncedSetlists
    : {};
  const localTombstones: Record<string, SyncTombstone> = sameAccount ? syncState.tombstones : {};

  const nextManifestSongs: Record<string, DriveManifestEntry> = { ...remoteManifest.songs };
  const nextManifestSetlists: Record<string, DriveManifestEntry> = { ...remoteManifest.setlists };
  const nextSyncedSongs: Record<string, SyncedEntityMeta> = {};
  const nextSyncedSetlists: Record<string, SyncedEntityMeta> = {};

  const finalSongsMap = new Map<string, SongDocument>(localSongsMap);
  const finalSetlistsMap = new Map<string, Setlist>(localSetlistsMap);

  const deletedSongIds = new Set<string>();
  const deletedSetlistIds = new Set<string>();
  const conflicts: SyncConflictInfo[] = [];

  let uploadedCount = 0;
  let downloadedCount = 0;
  let deletedLocalCount = 0;
  let trashedRemoteCount = 0;
  let changedLocal = discardPristineDemo;
  let changedRemote = !manifestRes;

  if (discardPristineDemo) {
    for (const s of input.localSongs) deletedSongIds.add(s.id);
    for (const sl of input.localSetlists) deletedSetlistIds.add(sl.id);
  }

  // ---- 1. Plan Song Actions ----
  type SongAction =
    | { kind: 'noop'; id: string; remote: DriveManifestEntry }
    | { kind: 'upload'; id: string; song: SongDocument; existingFileId?: string }
    | { kind: 'download'; id: string; remote: DriveManifestEntry }
    | { kind: 'conflict'; id: string; local: SongDocument; remote: DriveManifestEntry }
    | { kind: 'trash-remote'; id: string; deletedAt: number; remote?: DriveManifestEntry }
    | { kind: 'delete-local'; id: string; remote: DriveManifestEntry };

  const allSongIds = new Set<string>([
    ...localSongsMap.keys(),
    ...Object.keys(remoteManifest.songs),
    ...Object.keys(localTombstones).filter((id) => localTombstones[id].type === 'song'),
  ]);

  const songActions: SongAction[] = [];

  let plannedSongsCount = 0;
  for (const id of allSongIds) {
    plannedSongsCount += 1;
    // Yield periodically on huge libraries so hashing thousands of songs never freezes UI input
    if (plannedSongsCount % 200 === 0) {
      await new Promise<void>((r) => setTimeout(r, 0));
    }
    const local = localSongsMap.get(id);
    const remote = remoteManifest.songs[id];
    const base = baseSongs[id];
    const localTomb = localTombstones[id]?.type === 'song' ? localTombstones[id] : undefined;

    const localHash = local ? computeSongSyncHash(local, preserveDriveAudioRefs) : null;
    const remoteActive = Boolean(remote && !remote.deletedAt);
    const remoteDeletedAt = remote?.deletedAt ?? null;

    const localChanged = Boolean(local && (!base || base.contentHash !== localHash));
    const remoteChanged = Boolean(
      remoteActive && remote && (!base || base.contentHash !== remote.contentHash),
    );

    if (local && remoteActive && remote) {
      if (localHash === remote.contentHash) {
        songActions.push({ kind: 'noop', id, remote });
      } else if (localChanged && !remoteChanged) {
        songActions.push({ kind: 'upload', id, song: local, existingFileId: remote.driveFileId });
      } else if (!localChanged && remoteChanged) {
        songActions.push({ kind: 'download', id, remote });
      } else {
        // Both changed independently (or first merge with same ID & different content)
        songActions.push({ kind: 'conflict', id, local, remote });
      }
      continue;
    }

    if (local && remoteDeletedAt) {
      // Remote deleted this song. If local edited AFTER deletion, resurrect & upload; else delete local.
      if (localChanged && (local.updatedAt ?? 0) > remoteDeletedAt) {
        songActions.push({ kind: 'upload', id, song: local, existingFileId: remote?.driveFileId });
      } else {
        songActions.push({ kind: 'delete-local', id, remote: remote! });
      }
      continue;
    }

    if (local && !remote) {
      songActions.push({ kind: 'upload', id, song: local });
      continue;
    }

    if (!local && remoteActive && remote) {
      // Missing locally: was it deleted locally (tombstone or previously synced unchanged base)
      // or is it a brand-new song from another device?
      if (localTomb) {
        if (remoteChanged && remote.updatedAt > localTomb.deletedAt) {
          // Remote was updated AFTER our local deletion -> keep remote!
          songActions.push({ kind: 'download', id, remote });
        } else {
          songActions.push({ kind: 'trash-remote', id, deletedAt: localTomb.deletedAt, remote });
        }
      } else if (base && !remoteChanged) {
        // 3-way merge guarantee: we ALREADY had this exact unchanged version synced before
        // and it is now gone locally -> propagate deletion instead of resurrecting!
        songActions.push({ kind: 'trash-remote', id, deletedAt: now, remote });
      } else {
        songActions.push({ kind: 'download', id, remote });
      }
      continue;
    }

    if (!local && localTomb && !remote) {
      songActions.push({ kind: 'trash-remote', id, deletedAt: localTomb.deletedAt });
    }
  }

  // ---- 2. Plan Setlist Actions ----
  type SetlistAction =
    | { kind: 'noop'; id: string; remote: DriveManifestEntry }
    | { kind: 'upload'; id: string; setlist: Setlist; existingFileId?: string }
    | { kind: 'download'; id: string; remote: DriveManifestEntry }
    | { kind: 'conflict'; id: string; local: Setlist; remote: DriveManifestEntry }
    | { kind: 'trash-remote'; id: string; deletedAt: number; remote?: DriveManifestEntry }
    | { kind: 'delete-local'; id: string; remote: DriveManifestEntry };

  const allSetlistIds = new Set<string>([
    ...localSetlistsMap.keys(),
    ...Object.keys(remoteManifest.setlists),
    ...Object.keys(localTombstones).filter((id) => localTombstones[id].type === 'setlist'),
  ]);

  const setlistActions: SetlistAction[] = [];

  for (const id of allSetlistIds) {
    const local = localSetlistsMap.get(id);
    const remote = remoteManifest.setlists[id];
    const base = baseSetlists[id];
    const localTomb = localTombstones[id]?.type === 'setlist' ? localTombstones[id] : undefined;

    const localHash = local ? computeSetlistSyncHash(local) : null;
    const remoteActive = Boolean(remote && !remote.deletedAt);
    const remoteDeletedAt = remote?.deletedAt ?? null;

    const localChanged = Boolean(local && (!base || base.contentHash !== localHash));
    const remoteChanged = Boolean(
      remoteActive && remote && (!base || base.contentHash !== remote.contentHash),
    );

    if (local && remoteActive && remote) {
      if (localHash === remote.contentHash) {
        setlistActions.push({ kind: 'noop', id, remote });
      } else if (localChanged && !remoteChanged) {
        setlistActions.push({
          kind: 'upload',
          id,
          setlist: local,
          existingFileId: remote.driveFileId,
        });
      } else if (!localChanged && remoteChanged) {
        setlistActions.push({ kind: 'download', id, remote });
      } else {
        setlistActions.push({ kind: 'conflict', id, local, remote });
      }
      continue;
    }

    if (local && remoteDeletedAt) {
      setlistActions.push({ kind: 'delete-local', id, remote: remote! });
      continue;
    }

    if (local && !remote) {
      setlistActions.push({ kind: 'upload', id, setlist: local });
      continue;
    }

    if (!local && remoteActive && remote) {
      if (localTomb) {
        if (remoteChanged && remote.updatedAt > localTomb.deletedAt) {
          setlistActions.push({ kind: 'download', id, remote });
        } else {
          setlistActions.push({ kind: 'trash-remote', id, deletedAt: localTomb.deletedAt, remote });
        }
      } else if (base && !remoteChanged) {
        setlistActions.push({ kind: 'trash-remote', id, deletedAt: now, remote });
      } else {
        setlistActions.push({ kind: 'download', id, remote });
      }
      continue;
    }

    if (!local && localTomb && !remote) {
      setlistActions.push({ kind: 'trash-remote', id, deletedAt: localTomb.deletedAt });
    }
  }

  const totalOps =
    songActions.filter((a) => a.kind !== 'noop').length +
    setlistActions.filter((a) => a.kind !== 'noop').length;
  let completedOps = 0;
  const tickProgress = () => {
    completedOps += 1;
    onProgress?.({ phase: 'syncing', done: completedOps, total: Math.max(1, totalOps) });
  };

  if (totalOps > 0) {
    onProgress?.({ phase: 'syncing', done: 0, total: totalOps });
  }

  // ---- 3. Execute Song Actions (max 5 parallel requests) ----
  const uploadSong = async (
    song: SongDocument,
    existingFileId?: string,
  ): Promise<DriveManifestEntry> => {
    const fileName = buildSongDriveFileName(song.meta.title, song.id);
    const json = serializeSongForDrive(song, preserveDriveAudioRefs);
    const up = await storage.upsertJsonFile(layout.songsFolderId, existingFileId, fileName, json);
    const entry: DriveManifestEntry = {
      driveFileId: up.fileId,
      fileName: up.fileName,
      updatedAt: song.updatedAt || now,
      contentHash: computeSongSyncHash(song, preserveDriveAudioRefs),
      deletedAt: null,
    };
    nextManifestSongs[song.id] = entry;
    nextSyncedSongs[song.id] = {
      contentHash: entry.contentHash,
      updatedAt: entry.updatedAt,
      driveFileId: entry.driveFileId,
      fileName: entry.fileName,
    };
    uploadedCount += 1;
    changedRemote = true;
    return entry;
  };

  const checkpointSongs: Record<string, DriveManifestEntry> = {};
  let uploadsSinceCheckpoint = 0;
  let failedCount = 0;
  let firstError: string | undefined;
  const failedTombstones: Record<string, SyncTombstone> = {};

  const runSongAction = async (action: SongAction): Promise<void> => {
    if (action.kind === 'noop') {
      nextSyncedSongs[action.id] = {
        contentHash: action.remote.contentHash,
        updatedAt: action.remote.updatedAt,
        driveFileId: action.remote.driveFileId,
        fileName: action.remote.fileName,
      };
      return;
    }

    if (action.kind === 'upload') {
      const upEntry = await uploadSong(action.song, action.existingFileId);
      checkpointSongs[action.id] = upEntry;
      uploadsSinceCheckpoint += 1;
      tickProgress();
      return;
    }

    if (action.kind === 'download') {
      const raw = await storage.downloadJsonFile(action.remote.driveFileId);
      const remoteSong = parseSongFromDrive(raw);
      const merged = preserveLocalAudioOnMerge(remoteSong, localSongsMap.get(action.id));
      finalSongsMap.set(merged.id, merged);
      deletedSongIds.delete(merged.id);
      // Record remote manifest hash as base so an older manifest hash from another version
      // never causes an infinite re-download loop on subsequent syncs!
      nextSyncedSongs[merged.id] = {
        contentHash: action.remote.contentHash,
        updatedAt: merged.updatedAt || action.remote.updatedAt,
        driveFileId: action.remote.driveFileId,
        fileName: action.remote.fileName,
      };
      downloadedCount += 1;
      changedLocal = true;
      tickProgress();
      return;
    }

    if (action.kind === 'conflict') {
      const raw = await storage.downloadJsonFile(action.remote.driveFileId);
      const remoteSong = parseSongFromDrive(raw);

      // Guard against false conflicts: if musical content is identical (e.g. only differing in
      // Drive/local audio refs, setlistId/order, timestamps, or a legacy manifest hash),
      // silently merge metadata without ever spawning a "Conflito DD/MM" duplicate!
      if (computeMusicalContentHash(action.local) === computeMusicalContentHash(remoteSong)) {
        const merged = mergeIdenticalSongs(action.local, remoteSong);
        finalSongsMap.set(merged.id, merged);
        deletedSongIds.delete(merged.id);

        const localChangedAfterMerge =
          computeSongSyncHash(action.local, preserveDriveAudioRefs) !==
          computeSongSyncHash(merged, preserveDriveAudioRefs);
        if (localChangedAfterMerge) {
          changedLocal = true;
        }

        const mergedHash = computeSongSyncHash(merged, preserveDriveAudioRefs);
        if (mergedHash === action.remote.contentHash) {
          nextSyncedSongs[merged.id] = {
            contentHash: action.remote.contentHash,
            updatedAt: merged.updatedAt || action.remote.updatedAt,
            driveFileId: action.remote.driveFileId,
            fileName: action.remote.fileName,
          };
        } else {
          // Converge Drive manifest to the unified merged hash cleanly (zero conflict copy!)
          await uploadSong(merged, action.remote.driveFileId);
        }
        tickProgress();
        return;
      }

      const localWins = (action.local.updatedAt ?? 0) > (remoteSong.updatedAt ?? 0);

      const primary = localWins
        ? action.local
        : preserveLocalAudioOnMerge(remoteSong, action.local);
      const loserBase = localWins ? remoteSong : action.local;
      const conflictVersionLabel = formatConflictVersionLabel(
        loserBase.meta.version,
        loserBase.updatedAt || now,
      );
      const conflictCopy: SongDocument = {
        ...JSON.parse(JSON.stringify(stripLocalOnlyAudio(loserBase, preserveDriveAudioRefs))),
        id: genId('song'),
        meta: {
          ...loserBase.meta,
          version: conflictVersionLabel,
        },
        updatedAt: now,
      };

      finalSongsMap.set(primary.id, primary);
      finalSongsMap.set(conflictCopy.id, conflictCopy);
      deletedSongIds.delete(primary.id);
      changedLocal = true;

      if (localWins) {
        await uploadSong(primary, action.remote.driveFileId);
      } else {
        nextSyncedSongs[primary.id] = {
          contentHash: action.remote.contentHash,
          updatedAt: primary.updatedAt || action.remote.updatedAt,
          driveFileId: action.remote.driveFileId,
          fileName: action.remote.fileName,
        };
        downloadedCount += 1;
      }

      // Upload the conflict copy too so both devices see both versions safely
      await uploadSong(conflictCopy);
      conflicts.push({
        originalSongId: primary.id,
        title: primary.meta.title || 'Sem Título',
        conflictSongId: conflictCopy.id,
        conflictVersionLabel,
      });
      tickProgress();
      return;
    }

    if (action.kind === 'delete-local') {
      finalSongsMap.delete(action.id);
      deletedSongIds.add(action.id);
      deletedLocalCount += 1;
      changedLocal = true;
      tickProgress();
      return;
    }

    if (action.kind === 'trash-remote') {
      if (action.remote?.driveFileId) {
        await storage.trashFile(action.remote.driveFileId);
        trashedRemoteCount += 1;
      }
      nextManifestSongs[action.id] = {
        driveFileId: action.remote?.driveFileId ?? '',
        fileName: action.remote?.fileName ?? '',
        updatedAt: action.deletedAt,
        contentHash: '',
        deletedAt: action.deletedAt,
      };
      changedRemote = true;
      tickProgress();
    }
  };

  const isCancelError = (err: unknown) =>
    err instanceof Error && /cancelad/i.test(err.message);

  // Failures of individual files never discard the progress of the others.
  const runSongActionSafely = async (action: SongAction): Promise<boolean> => {
    try {
      await runSongAction(action);
      return true;
    } catch (err) {
      if (isCancelError(err)) throw err;
      failedCount += 1;
      if (!firstError) firstError = err instanceof Error ? err.message : String(err);
      // Keep the previous base so the next cycle retries instead of seeing a fake conflict.
      const base = baseSongs[action.id];
      if (base) nextSyncedSongs[action.id] = base;
      if (action.kind === 'trash-remote') {
        failedTombstones[action.id] = localTombstones[action.id] ?? {
          id: action.id,
          type: 'song',
          deletedAt: action.deletedAt,
          driveFileId: action.remote?.driveFileId,
        };
      }
      tickProgress();
      return false;
    }
  };

  // Checkpoint: persist the Drive manifest every batch so an interrupted/failed cycle
  // resumes where it stopped instead of re-uploading thousands of files from zero.
  const writeCheckpoint = async () => {
    if (uploadsSinceCheckpoint === 0) return;
    uploadsSinceCheckpoint = 0;
    manifestFileId = await storage.writeManifest(layout.rootFolderId, manifestFileId, {
      schemaVersion: 1,
      updatedAt: now,
      songsFolderId: layout.songsFolderId,
      setlistsFolderId: layout.setlistsFolderId,
      songs: { ...remoteManifest.songs, ...checkpointSongs },
      setlists: remoteManifest.setlists,
    });
  };

  const SONG_BATCH_SIZE = 200;
  for (let start = 0; start < songActions.length; start += SONG_BATCH_SIZE) {
    const batch = songActions.slice(start, start + SONG_BATCH_SIZE);
    const failedBefore = failedCount;
    let lastBatchError: string | undefined;
    await runWithConcurrency(batch, 6, async (action) => {
      const ok = await runSongActionSafely(action);
      if (!ok) lastBatchError = firstError;
    });
    // The last batch is followed by the final manifest write, so skip the redundant checkpoint.
    if (start + SONG_BATCH_SIZE < songActions.length) await writeCheckpoint();
    const batchFailed = failedCount - failedBefore;
    const batchWork = batch.filter((a) => a.kind !== 'noop').length;
    // Whole batch failed (offline / quota exhausted): stop early; progress is already saved.
    if (batchWork >= 5 && batchFailed >= batchWork) {
      await writeCheckpoint();
      throw new Error(lastBatchError || 'Falha ao comunicar com o Google Drive.');
    }
  }

  // ---- 4. Execute Setlist Actions (max 5 parallel requests) ----
  const uploadSetlist = async (
    setlist: Setlist,
    existingFileId?: string,
  ): Promise<DriveManifestEntry> => {
    const fileName = buildSetlistDriveFileName(setlist.name, setlist.id);
    const json = serializeSetlistForDrive(setlist);
    const up = await storage.upsertJsonFile(
      layout.setlistsFolderId,
      existingFileId,
      fileName,
      json,
    );
    const entryUpdatedAt = setlist.updatedAt || now;
    const entry: DriveManifestEntry = {
      driveFileId: up.fileId,
      fileName: up.fileName,
      updatedAt: entryUpdatedAt,
      contentHash: computeSetlistSyncHash(setlist),
      deletedAt: null,
    };
    nextManifestSetlists[setlist.id] = entry;
    nextSyncedSetlists[setlist.id] = {
      contentHash: entry.contentHash,
      updatedAt: entry.updatedAt,
      driveFileId: entry.driveFileId,
      fileName: entry.fileName,
    };
    uploadedCount += 1;
    changedRemote = true;
    return entry;
  };

  await runWithConcurrency(setlistActions, 5, async (action) => {
    if (action.kind === 'noop') {
      nextSyncedSetlists[action.id] = {
        contentHash: action.remote.contentHash,
        updatedAt: action.remote.updatedAt,
        driveFileId: action.remote.driveFileId,
        fileName: action.remote.fileName,
      };
      return;
    }

    if (action.kind === 'upload') {
      await uploadSetlist(action.setlist, action.existingFileId);
      tickProgress();
      return;
    }

    if (action.kind === 'download') {
      const raw = await storage.downloadJsonFile(action.remote.driveFileId);
      const remoteSetlist = parseSetlistFromDrive(raw);
      const existingLocal = localSetlistsMap.get(action.id);
      const adoptedSetlist: Setlist = {
        ...remoteSetlist,
        collapsed: existingLocal?.collapsed ?? false,
        updatedAt: remoteSetlist.updatedAt ?? action.remote.updatedAt,
      };
      finalSetlistsMap.set(adoptedSetlist.id, adoptedSetlist);
      deletedSetlistIds.delete(adoptedSetlist.id);
      nextSyncedSetlists[adoptedSetlist.id] = {
        contentHash: computeSetlistSyncHash(adoptedSetlist),
        updatedAt: adoptedSetlist.updatedAt ?? action.remote.updatedAt,
        driveFileId: action.remote.driveFileId,
        fileName: action.remote.fileName,
      };
      downloadedCount += 1;
      changedLocal = true;
      tickProgress();
      return;
    }

    if (action.kind === 'conflict') {
      const raw = await storage.downloadJsonFile(action.remote.driveFileId);
      const remoteSetlist = parseSetlistFromDrive(raw);
      // Compare real edit timestamps instead of synthetic `now` so a fresh/unedited device
      // never overwrites an existing renamed playlist on Drive!
      const localUpdated = action.local.updatedAt ?? baseSetlists[action.id]?.updatedAt ?? 0;
      const remoteUpdated = remoteSetlist.updatedAt ?? action.remote.updatedAt ?? 0;
      const merged = mergeConcurrentSetlists(
        action.local,
        remoteSetlist,
        localUpdated,
        remoteUpdated,
        deletedSongIds,
      );
      finalSetlistsMap.set(merged.id, merged);
      deletedSetlistIds.delete(merged.id);
      changedLocal = true;
      if (computeSetlistSyncHash(merged) === action.remote.contentHash) {
        nextSyncedSetlists[merged.id] = {
          contentHash: action.remote.contentHash,
          updatedAt: remoteUpdated || now,
          driveFileId: action.remote.driveFileId,
          fileName: action.remote.fileName,
        };
        downloadedCount += 1;
      } else {
        await uploadSetlist(merged, action.remote.driveFileId);
      }
      tickProgress();
      return;
    }

    if (action.kind === 'delete-local') {
      finalSetlistsMap.delete(action.id);
      deletedSetlistIds.add(action.id);
      deletedLocalCount += 1;
      changedLocal = true;
      tickProgress();
      return;
    }

    if (action.kind === 'trash-remote') {
      if (action.remote?.driveFileId) {
        await storage.trashFile(action.remote.driveFileId);
        trashedRemoteCount += 1;
      }
      nextManifestSetlists[action.id] = {
        driveFileId: action.remote?.driveFileId ?? '',
        fileName: action.remote?.fileName ?? '',
        updatedAt: action.deletedAt,
        contentHash: '',
        deletedAt: action.deletedAt,
      };
      changedRemote = true;
      tickProgress();
    }
  });

  // ---- 5. Write Manifest Only When Remote Changed ----
  if (changedRemote) {
    onProgress?.({ phase: 'finalizing', done: 1, total: 1 });
    const nextManifest: DriveSyncManifest = {
      schemaVersion: 1,
      updatedAt: now,
      songsFolderId: layout.songsFolderId,
      setlistsFolderId: layout.setlistsFolderId,
      songs: nextManifestSongs,
      setlists: nextManifestSetlists,
    };
    manifestFileId = await storage.writeManifest(
      layout.rootFolderId,
      manifestFileId,
      nextManifest,
    );
  }

  const finalSongs = Array.from(finalSongsMap.values()).sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0),
  );
  const finalSetlists = normalizeLibrarySetlists(
    Array.from(finalSetlistsMap.values()).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    finalSongs,
  );

  // Prune processed tombstones so syncState stays compact
  const nextSyncState: PersistedSyncState = {
    key: 'google_drive_sync',
    accountEmail,
    rootFolderId: layout.rootFolderId,
    songsFolderId: layout.songsFolderId,
    setlistsFolderId: layout.setlistsFolderId,
    manifestFileId,
    lastSyncedAt: now,
    syncedSongs: nextSyncedSongs,
    syncedSetlists: nextSyncedSetlists,
    tombstones: failedTombstones,
    isPristineDemo: false,
  };

  return {
    songs: finalSongs,
    setlists: finalSetlists,
    deletedSongIds: Array.from(deletedSongIds),
    deletedSetlistIds: Array.from(deletedSetlistIds),
    nextSyncState,
    uploadedCount,
    downloadedCount,
    deletedLocalCount,
    trashedRemoteCount,
    conflicts,
    changedLocal,
    changedRemote,
    failedCount,
    firstError,
  };
}

export interface ReconcileInFlightInput {
  snapshotSongs: SongDocument[];
  snapshotSetlists: Setlist[];
  liveSongs: SongDocument[];
  liveSetlists: Setlist[];
  syncResult: Pick<
    SyncCycleResult,
    'songs' | 'setlists' | 'deletedSongIds' | 'deletedSetlistIds'
  >;
  preservedTombstones: Record<string, SyncTombstone>;
}

export interface ReconcileInFlightResult {
  songs: SongDocument[];
  setlists: Setlist[];
  deletedSongIds: string[];
  deletedSetlistIds: string[];
  hasInFlightLocalChanges: boolean;
}

/**
 * Reconciles a finished sync cycle's output against local edits/deletions/additions
 * that occurred WHILE the sync cycle was awaiting Google Drive over the network.
 *
 * Guarantees:
 * - Songs/setlists deleted locally during an in-flight sync are NEVER resurrected.
 * - Songs/setlists added or edited locally during an in-flight sync are NEVER overwritten.
 */
export function reconcileSyncResultWithLiveState(
  input: ReconcileInFlightInput,
): ReconcileInFlightResult {
  const {
    snapshotSongs,
    snapshotSetlists,
    liveSongs,
    liveSetlists,
    syncResult,
    preservedTombstones,
  } = input;

  const snapshotSongMap = new Map(snapshotSongs.map((s) => [s.id, s]));
  const liveSongMap = new Map(liveSongs.map((s) => [s.id, s]));
  const snapshotSetlistMap = new Map(snapshotSetlists.map((sl) => [sl.id, sl]));
  const liveSetlistMap = new Map(liveSetlists.map((sl) => [sl.id, sl]));

  let hasInFlightLocalChanges = Object.keys(preservedTombstones).length > 0;

  // 1. Identify songs deleted locally while the sync cycle was running
  const inFlightDeletedSongs = new Set<string>();
  for (const id of snapshotSongMap.keys()) {
    if (!liveSongMap.has(id)) {
      inFlightDeletedSongs.add(id);
      hasInFlightLocalChanges = true;
    }
  }
  for (const [id, tomb] of Object.entries(preservedTombstones)) {
    if (tomb.type === 'song' && !liveSongMap.has(id)) {
      inFlightDeletedSongs.add(id);
    }
  }

  // Build final songs map starting from syncResult.songs, dropping in-flight local deletions
  const finalSongsMap = new Map<string, SongDocument>();
  for (const song of syncResult.songs) {
    if (inFlightDeletedSongs.has(song.id)) continue;
    finalSongsMap.set(song.id, song);
  }

  // Preserve any songs added or edited locally while the sync was in flight
  for (const liveSong of liveSongs) {
    const snap = snapshotSongMap.get(liveSong.id);
    if (!snap) {
      // Created/duplicated locally during sync
      finalSongsMap.set(liveSong.id, liveSong);
      hasInFlightLocalChanges = true;
    } else if (liveSong !== snap && (liveSong.updatedAt ?? 0) > (snap.updatedAt ?? 0)) {
      // Edited locally during sync -> keep local edits so next sync cycle reconciles/uploads them
      finalSongsMap.set(liveSong.id, liveSong);
      hasInFlightLocalChanges = true;
    }
  }

  // 2. Identify setlists deleted locally while the sync cycle was running
  const inFlightDeletedSetlists = new Set<string>();
  for (const id of snapshotSetlistMap.keys()) {
    if (!liveSetlistMap.has(id)) {
      inFlightDeletedSetlists.add(id);
      hasInFlightLocalChanges = true;
    }
  }
  for (const [id, tomb] of Object.entries(preservedTombstones)) {
    if (tomb.type === 'setlist' && !liveSetlistMap.has(id)) {
      inFlightDeletedSetlists.add(id);
    }
  }

  const finalSetlistsMap = new Map<string, Setlist>();
  for (const sl of syncResult.setlists) {
    if (inFlightDeletedSetlists.has(sl.id)) continue;
    finalSetlistsMap.set(sl.id, sl);
  }

  for (const liveSl of liveSetlists) {
    const snap = snapshotSetlistMap.get(liveSl.id);
    if (!snap) {
      finalSetlistsMap.set(liveSl.id, liveSl);
      hasInFlightLocalChanges = true;
    } else if (liveSl !== snap && (liveSl.updatedAt ?? 0) > (snap.updatedAt ?? 0)) {
      finalSetlistsMap.set(liveSl.id, liveSl);
      hasInFlightLocalChanges = true;
    }
  }

  const finalSongs = Array.from(finalSongsMap.values()).sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0),
  );
  const finalSetlists = normalizeLibrarySetlists(
    Array.from(finalSetlistsMap.values()).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    finalSongs,
  );

  const deletedSongIds = Array.from(
    new Set([...syncResult.deletedSongIds, ...inFlightDeletedSongs]),
  ).filter((id) => !finalSongsMap.has(id));
  const deletedSetlistIds = Array.from(
    new Set([...syncResult.deletedSetlistIds, ...inFlightDeletedSetlists]),
  ).filter((id) => !finalSetlistsMap.has(id));

  return {
    songs: finalSongs,
    setlists: finalSetlists,
    deletedSongIds,
    deletedSetlistIds,
    hasInFlightLocalChanges,
  };
}
