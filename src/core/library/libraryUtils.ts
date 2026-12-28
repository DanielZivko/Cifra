import type { Setlist, SetlistEntry, SongDocument } from '../model/types';
import { genId, getSetlistEntries } from '../model/defaults';
import { getSongWrittenKey, parseKeyLabel } from '../chord/chordEngine';
import { getEffectiveSongBpm } from '../sync/beatSyncEngine';
import type {
  AllSongsAudioFilter,
  AllSongsSortBy,
  SortDirection,
} from '../../store/useSettingsStore';
import { normalizeSongTitleKey } from '../../store/useCifraStore';
import { computeMusicalContentHashIgnoringVersion } from '../../sync/syncEngine';

export type SongAudioStatus = 'synced' | 'has-audio' | 'none';

/** Shared Intl.Collator instances — 10-50x faster than repeated `str.localeCompare(other, locale)` in WebKit/JSC */
export const PT_BR_COLLATOR = new Intl.Collator('pt-BR', { sensitivity: 'base' });
export const EN_COLLATOR = new Intl.Collator('en');

export interface SongIndexMeta {
  normTitle: string;
  titleForSort: string;
  lowerTitle: string;
  lowerComposer: string;
  lowerGenre: string;
  lowerVersion: string;
  artistLabel: string;
  artistKey: string;
  genreLabel: string;
  genreKey: string;
  audioStatus: SongAudioStatus;
}

const songIndexMetaCache = new WeakMap<SongDocument, SongIndexMeta>();

/**
 * Returns memoized lightweight search/filter/sort metadata for an immutable SongDocument.
 * Eliminates repeated NFKD Unicode normalization and lowercasing across 4,000+ songs.
 * Written key is resolved lazily via WeakMap-cached `getSongWrittenKey(song)` only where needed.
 */
export function getSongIndexMeta(song: SongDocument): SongIndexMeta {
  const cached = songIndexMetaCache.get(song);
  if (cached) return cached;

  const title = song.meta.title || '';
  const composer = (song.meta.composer || '').trim();
  const genre = (song.meta.genre || '').trim();
  const version = song.meta.version || '';

  const meta: SongIndexMeta = {
    normTitle: normalizeSongTitleKey(title),
    titleForSort: title,
    lowerTitle: title.toLowerCase(),
    lowerComposer: composer.toLowerCase(),
    lowerGenre: genre.toLowerCase(),
    lowerVersion: version.toLowerCase(),
    artistLabel: composer,
    artistKey: composer.toLowerCase(),
    genreLabel: genre,
    genreKey: genre.toLowerCase(),
    audioStatus: getSongAudioStatus(song),
  };
  songIndexMetaCache.set(song, meta);
  return meta;
}

/** Formats a setlist for sharing on WhatsApp / messaging apps: "1. Título [Tom]" */
export function formatSetlistAsWhatsAppText(
  setlist: Setlist,
  songs: SongDocument[],
): string {
  const entries = getSetlistEntries(setlist, songs);
  const header = (setlist.name || 'Setlist').trim();
  if (entries.length === 0) {
    return `${header}\n\n(Nenhuma música)`;
  }
  const lines = entries.map(({ song, entry }, idx) => {
    const title = song.meta.title?.trim() || 'Sem Título';
    const keyLabel = entry.targetKey?.trim() || getSongWrittenKey(song).label;
    return `${idx + 1}. ${title} [${keyLabel}]`;
  });
  return `${header}\n\n${lines.join('\n')}`;
}

/** Classifies a song's audio / beat-sync availability */
export function getSongAudioStatus(song: SongDocument): SongAudioStatus {
  const audio = song.audio;
  if (!audio) return 'none';
  if ((audio.syncMap?.timestampsMs?.length ?? 0) > 0) {
    return 'synced';
  }
  const hasSource = Boolean(
    audio.videoId ||
      audio.spotifyId ||
      audio.localAudioId ||
      audio.localFileName ||
      audio.driveAudioFileId ||
      (audio.url && audio.url.trim().length > 0),
  );
  return hasSource ? 'has-audio' : 'none';
}

export interface LibrarySongIndex {
  songById: Map<string, SongDocument>;
  versionsByTitleKey: Map<string, SongDocument[]>;
  multiVersionTitleKeys: Set<string>;
  duplicateGroupCount: number;
}

const librarySongIndexCache = new WeakMap<SongDocument[], LibrarySongIndex>();

/**
 * Module-level WeakMap-cached O(N) library index keyed by the immutable `songs` array reference.
 * Survives Sidebar unmount/remount cycles so reopening the mobile songs drawer is O(1) instant!
 */
export function getLibrarySongIndex(songs: SongDocument[]): LibrarySongIndex {
  const cached = librarySongIndexCache.get(songs);
  if (cached) return cached;

  const byId = new Map<string, SongDocument>();
  const byTitle = new Map<string, SongDocument[]>();
  const multiKeys = new Set<string>();
  for (const s of songs) {
    byId.set(s.id, s);
    const normTitle = getSongIndexMeta(s).normTitle;
    if (!normTitle) continue;
    let list = byTitle.get(normTitle);
    if (!list) {
      list = [s];
      byTitle.set(normTitle, list);
    } else {
      list.push(s);
      if (list.length === 2) multiKeys.add(normTitle);
    }
  }
  const index: LibrarySongIndex = {
    songById: byId,
    versionsByTitleKey: byTitle,
    multiVersionTitleKeys: multiKeys,
    duplicateGroupCount: multiKeys.size,
  };
  librarySongIndexCache.set(songs, index);
  return index;
}

const partitionedSetlistsCache = new WeakMap<
  Setlist[],
  { pinned: Setlist[]; active: Setlist[]; archived: Setlist[] }
>();

/** Partitions setlists into Pinned, Active, and Archived buckets sorted by `order` (WeakMap-cached) */
export function partitionSetlistsForDisplay(setlists: Setlist[]): {
  pinned: Setlist[];
  active: Setlist[];
  archived: Setlist[];
} {
  const cached = partitionedSetlistsCache.get(setlists);
  if (cached) return cached;

  const pinned: Setlist[] = [];
  const active: Setlist[] = [];
  const archived: Setlist[] = [];
  for (const sl of setlists) {
    if (sl.archived) archived.push(sl);
    else if (sl.pinned) pinned.push(sl);
    else active.push(sl);
  }
  const byOrder = (a: Setlist, b: Setlist) => (a.order ?? 0) - (b.order ?? 0);
  pinned.sort(byOrder);
  active.sort(byOrder);
  archived.sort(byOrder);
  const res = { pinned, active, archived };
  partitionedSetlistsCache.set(setlists, res);
  return res;
}

const songSetlistMapCache = new WeakMap<Setlist[], Map<string, Setlist[]>>();

/** Maps every songId -> ordered list of setlists that contain it (WeakMap-cached) */
export function buildSongSetlistMap(setlists: Setlist[]): Map<string, Setlist[]> {
  const cached = songSetlistMapCache.get(setlists);
  if (cached) return cached;

  const { pinned, active, archived } = partitionSetlistsForDisplay(setlists);
  const ordered = [...pinned, ...active, ...archived];
  const map = new Map<string, Setlist[]>();
  for (const sl of ordered) {
    for (const entry of sl.entries ?? []) {
      let arr = map.get(entry.songId);
      if (!arr) {
        arr = [];
        map.set(entry.songId, arr);
      }
      arr.push(sl);
    }
  }
  songSetlistMapCache.set(setlists, map);
  return map;
}

export interface AllSongsListCriteria {
  query?: string;
  artist?: string;
  genre?: string;
  key?: string;
  audio?: AllSongsAudioFilter;
  orphan?: boolean;
  multiVersion?: boolean;
  sortBy: AllSongsSortBy;
  sortDir: SortDirection;
  lastViewedBySongId?: Record<string, number>;
}

export interface AllSongsGroup {
  key: string;
  title: string;
  items: SongDocument[];
}

export interface FilteredAndSortedAllSongsResult {
  filteredSongs: SongDocument[];
  groups: AllSongsGroup[];
  orderedSongs: SongDocument[];
  orderedSongIds: string[];
}

/**
 * Single source of truth for filtering, sorting, and title-grouping the "Todas as músicas" list.
 * Shared across `Sidebar`, `StageViewBar`, and Visualization Mode swipe/keyboard song stepping
 * so swiping next/previous ALWAYS follows the exact order and filters shown to the user.
 */
export function computeFilteredAndSortedAllSongs(
  songs: SongDocument[],
  setlists: Setlist[],
  criteria: AllSongsListCriteria,
): FilteredAndSortedAllSongsResult {
  const normalizedQ = (criteria.query ?? '').trim().toLowerCase();
  const dir = criteria.sortDir === 'desc' ? -1 : 1;
  const { multiVersionTitleKeys } = getLibrarySongIndex(songs);
  const songSetlistMap = criteria.orphan ? buildSongSetlistMap(setlists) : null;

  // Validate persisted artist/genre/key filters against current library so deleted/stale values never hide everything
  const activeArtist =
    criteria.artist &&
    songs.some((s) => {
      const k = getSongIndexMeta(s).artistKey;
      return criteria.artist === '__none__' ? k === '' : k === criteria.artist;
    })
      ? criteria.artist
      : '';

  const activeGenre =
    criteria.genre &&
    songs.some((s) => {
      const k = getSongIndexMeta(s).genreKey;
      return criteria.genre === '__none__' ? k === '' : k === criteria.genre;
    })
      ? criteria.genre
      : '';

  const activeKey =
    criteria.key && songs.some((s) => getSongWrittenKey(s).label === criteria.key)
      ? criteria.key
      : '';

  const filtered = songs.filter((s) => {
    const idx = getSongIndexMeta(s);
    if (normalizedQ) {
      if (
        !idx.lowerTitle.includes(normalizedQ) &&
        !idx.lowerComposer.includes(normalizedQ) &&
        !idx.lowerGenre.includes(normalizedQ) &&
        !idx.lowerVersion.includes(normalizedQ)
      ) {
        return false;
      }
    }
    if (activeArtist) {
      if (activeArtist === '__none__') {
        if (idx.artistKey !== '') return false;
      } else if (idx.artistKey !== activeArtist) {
        return false;
      }
    }
    if (activeGenre) {
      if (activeGenre === '__none__') {
        if (idx.genreKey !== '') return false;
      } else if (idx.genreKey !== activeGenre) {
        return false;
      }
    }
    if (activeKey) {
      if (getSongWrittenKey(s).label !== activeKey) return false;
    }
    if (criteria.audio) {
      const st = idx.audioStatus;
      if (criteria.audio === 'has-audio' && st === 'none') return false;
      if (criteria.audio === 'synced' && st !== 'synced') return false;
      if (criteria.audio === 'no-audio' && st !== 'none') return false;
    }
    if (criteria.orphan) {
      if ((songSetlistMap?.get(s.id)?.length ?? 0) > 0) return false;
    }
    if (criteria.multiVersion) {
      if (!idx.normTitle || !multiVersionTitleKeys.has(idx.normTitle)) return false;
    }
    return true;
  });

  const bpmById =
    criteria.sortBy === 'bpm'
      ? new Map<string, number | null>(
          filtered.map((s) => [s.id, getEffectiveSongBpm(s).bpm ?? null]),
        )
      : null;

  const lastViewed = criteria.lastViewedBySongId ?? {};

  const sorted = [...filtered].sort((a, b) => {
    const titleCmp = PT_BR_COLLATOR.compare(a.meta.title || '', b.meta.title || '');

    if (criteria.sortBy === 'alpha') {
      return titleCmp * dir;
    }

    if (criteria.sortBy === 'bpm') {
      const ba = bpmById?.get(a.id) ?? null;
      const bb = bpmById?.get(b.id) ?? null;
      const hasA = ba !== null && ba > 0;
      const hasB = bb !== null && bb > 0;
      if (!hasA && !hasB) return titleCmp;
      if (!hasA) return 1;
      if (!hasB) return -1;
      if (ba !== bb) return (ba - bb) * dir;
      return titleCmp;
    }

    if (criteria.sortBy === 'lastViewed') {
      const va = lastViewed[a.id] ?? 0;
      const vb = lastViewed[b.id] ?? 0;
      const hasA = va > 0;
      const hasB = vb > 0;
      if (!hasA && !hasB) return titleCmp;
      if (!hasA) return 1;
      if (!hasB) return -1;
      if (va !== vb) return (va - vb) * dir;
      return titleCmp;
    }

    // 'lastEdited'
    const ea = a.updatedAt ?? 0;
    const eb = b.updatedAt ?? 0;
    if (ea === 0 && eb === 0) return titleCmp;
    if (ea === 0) return 1;
    if (eb === 0) return -1;
    if (ea !== eb) return (ea - eb) * dir;
    return titleCmp;
  });

  // Group by normalized title preserving sort order (matching Sidebar "Todas as músicas" display)
  const groups: AllSongsGroup[] = [];
  const byKey = new Map<string, AllSongsGroup>();
  for (const song of sorted) {
    const k = getSongIndexMeta(song).normTitle || `__id_${song.id}`;
    let grp = byKey.get(k);
    if (!grp) {
      grp = { key: k, title: song.meta.title || 'Sem Título', items: [] };
      byKey.set(k, grp);
      groups.push(grp);
    }
    grp.items.push(song);
  }

  const orderedSongs = groups.flatMap((g) => g.items);
  const orderedSongIds = orderedSongs.map((s) => s.id);

  return {
    filteredSongs: sorted,
    groups,
    orderedSongs,
    orderedSongIds,
  };
}

export interface DuplicateVersionItemInfo {
  song: SongDocument;
  versionLabel: string;
  writtenKey: string;
  measureCount: number;
  audioStatus: SongAudioStatus;
  setlists: Setlist[];
  contentHash: string;
  identicalCount: number;
}

export interface DuplicateVersionGroup {
  key: string;
  title: string;
  items: DuplicateVersionItemInfo[];
  allIdentical: boolean;
  hasAnyIdenticalPair: boolean;
}

/** Finds all title groups with 2+ versions and annotates musical identity & setlist memberships */
export function buildDuplicateVersionGroups(
  songs: SongDocument[],
  setlists: Setlist[],
): DuplicateVersionGroup[] {
  const setlistMap = buildSongSetlistMap(setlists);
  const bucketMap = new Map<string, SongDocument[]>();

  for (const song of songs) {
    const key = normalizeSongTitleKey(song.meta.title);
    if (!key) continue;
    let list = bucketMap.get(key);
    if (!list) {
      list = [];
      bucketMap.set(key, list);
    }
    list.push(song);
  }

  const groups: DuplicateVersionGroup[] = [];
  for (const [key, list] of bucketMap.entries()) {
    if (list.length < 2) continue;
    const hashes = list.map((s) => computeMusicalContentHashIgnoringVersion(s));
    const hashCounts = new Map<string, number>();
    for (const h of hashes) {
      hashCounts.set(h, (hashCounts.get(h) ?? 0) + 1);
    }
    const items: DuplicateVersionItemInfo[] = list.map((song, idx) => ({
      song,
      versionLabel: song.meta.version?.trim() || `Versão ${idx + 1}`,
      writtenKey: getSongWrittenKey(song).label,
      measureCount: song.measures.length,
      audioStatus: getSongAudioStatus(song),
      setlists: setlistMap.get(song.id) ?? [],
      contentHash: hashes[idx],
      identicalCount: hashCounts.get(hashes[idx]) ?? 1,
    }));
    const uniqueHashes = hashCounts.size;
    groups.push({
      key,
      title: list[0].meta.title?.trim() || 'Sem Título',
      items,
      allIdentical: uniqueHashes === 1,
      hasAnyIdenticalPair: items.some((it) => it.identicalCount > 1),
    });
  }

  // Sort: 100% identical duplicates first (highest cleanup value), then alphabetically
  groups.sort((a, b) => {
    if (a.allIdentical !== b.allIdentical) return a.allIdentical ? -1 : 1;
    if (a.hasAnyIdenticalPair !== b.hasAnyIdenticalPair) return a.hasAnyIdenticalPair ? -1 : 1;
    return PT_BR_COLLATOR.compare(a.title, b.title);
  });

  return groups;
}

/** Chooses the best version to keep among an identical set (prefers synced > audio > most setlists > newest) */
export function pickBestIdenticalKeeper(items: DuplicateVersionItemInfo[]): DuplicateVersionItemInfo {
  const score = (it: DuplicateVersionItemInfo): number => {
    let pts = 0;
    if (it.audioStatus === 'synced') pts += 1000;
    else if (it.audioStatus === 'has-audio') pts += 500;
    if (it.song.audio?.driveAudioFileId) pts += 200;
    // Slightly penalize auto-conflict labels so original clean version wins ties
    if (/^conflito\b/i.test(it.song.meta.version?.trim() ?? '')) pts -= 150;
    pts += Math.min(100, it.setlists.length * 20);
    return pts;
  };
  return [...items].sort((a, b) => {
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return (b.song.updatedAt ?? 0) - (a.song.updatedAt ?? 0);
  })[0];
}

export interface IrealPlaylistSongRef {
  title: string;
  composer?: string;
  originalKey?: string;
  transposition?: string | null;
}

export interface IrealPlaylistInput {
  name: string;
  songs: IrealPlaylistSongRef[];
}

export interface RecreateIrealPlaylistsSummary {
  createdCount: number;
  updatedCount: number;
  totalMatchedEntries: number;
  totalKeyOverrides: number;
  unmatchedCount: number;
  unmatchedSample: Array<{ playlist: string; title: string; composer: string }>;
  changedSetlists: Setlist[];
  nextSetlists: Setlist[];
}

/**
 * Recreates or updates Setlists from external iReal playlists by matching against
 * existing Cifra songs in memory (preserving original song keys and applying playlist-only
 * `targetKey` overrides whenever iReal's effective key differs from the song's written key).
 */
export function matchAndBuildIrealPlaylists(
  playlists: IrealPlaylistInput[],
  existingSetlists: Setlist[],
  songs: SongDocument[],
): RecreateIrealPlaylistsSummary {
  const byTitleKey = new Map<string, SongDocument[]>();
  for (const s of songs) {
    const k = normalizeSongTitleKey(s.meta.title);
    if (!k) continue;
    const arr = byTitleKey.get(k);
    if (arr) arr.push(s);
    else byTitleKey.set(k, [s]);
  }

  const pickBestMatch = (ref: IrealPlaylistSongRef): SongDocument | null => {
    const titleKey = normalizeSongTitleKey(ref.title);
    if (!titleKey) return null;
    const candidates = byTitleKey.get(titleKey);
    if (!candidates || candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];

    const refLowerTitle = ref.title.trim().toLowerCase();
    const refCompKey = normalizeSongTitleKey(ref.composer ?? '');
    const refOrigKey = ref.originalKey?.trim() ? parseKeyLabel(ref.originalKey).label : '';

    let best = candidates[0];
    let bestScore = -Infinity;
    for (const c of candidates) {
      let score = 0;
      if (c.meta.title.trim().toLowerCase() === refLowerTitle) score += 50;
      if (refCompKey) {
        const compKey = normalizeSongTitleKey(c.meta.composer ?? '');
        if (compKey === refCompKey) score += 100;
        else if (compKey && (compKey.includes(refCompKey) || refCompKey.includes(compKey))) score += 60;
      }
      if (refOrigKey && getSongWrittenKey(c).label === refOrigKey) score += 20;
      if ((c.audio?.syncMap?.timestampsMs?.length ?? 0) > 0) score += 10;
      else if (c.audio) score += 5;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  };

  const workingSetlists = [...existingSetlists];
  const byNameLower = new Map<string, number>();
  workingSetlists.forEach((sl, idx) => {
    const k = sl.name.trim().toLowerCase();
    if (!byNameLower.has(k)) byNameLower.set(k, idx);
  });

  const now = Date.now();
  let createdCount = 0;
  let updatedCount = 0;
  let totalMatchedEntries = 0;
  let totalKeyOverrides = 0;
  let unmatchedCount = 0;
  const unmatchedSample: Array<{ playlist: string; title: string; composer: string }> = [];
  const changedSetlists: Setlist[] = [];

  for (const pl of playlists) {
    const cleanName = pl.name.trim();
    if (!cleanName) continue;

    const seenSongIds = new Set<string>();
    const entries: SetlistEntry[] = [];

    for (const ref of pl.songs) {
      const matched = pickBestMatch(ref);
      if (!matched) {
        unmatchedCount += 1;
        if (unmatchedSample.length < 40) {
          unmatchedSample.push({
            playlist: cleanName,
            title: ref.title,
            composer: ref.composer ?? '',
          });
        }
        continue;
      }
      if (seenSongIds.has(matched.id)) continue;
      seenSongIds.add(matched.id);

      const effectiveRawKey = (ref.transposition ?? '').trim() || (ref.originalKey ?? '').trim();
      let targetKey: string | undefined;
      if (effectiveRawKey) {
        const effectiveLabel = parseKeyLabel(effectiveRawKey).label;
        const songWrittenLabel = getSongWrittenKey(matched).label;
        if (effectiveLabel !== songWrittenLabel) {
          targetKey = effectiveLabel;
          totalKeyOverrides += 1;
        }
      }

      entries.push(targetKey ? { songId: matched.id, targetKey } : { songId: matched.id });
      totalMatchedEntries += 1;
    }

    const existingIdx = byNameLower.get(cleanName.toLowerCase());
    if (existingIdx !== undefined) {
      const prev = workingSetlists[existingIdx];
      const updated: Setlist = {
        ...prev,
        updatedAt: now,
        entries,
      };
      workingSetlists[existingIdx] = updated;
      changedSetlists.push(updated);
      updatedCount += 1;
    } else {
      const created: Setlist = {
        id: genId('setlist'),
        name: cleanName,
        order: workingSetlists.length,
        collapsed: true,
        updatedAt: now,
        entries,
      };
      byNameLower.set(cleanName.toLowerCase(), workingSetlists.length);
      workingSetlists.push(created);
      changedSetlists.push(created);
      createdCount += 1;
    }
  }

  return {
    createdCount,
    updatedCount,
    totalMatchedEntries,
    totalKeyOverrides,
    unmatchedCount,
    unmatchedSample,
    changedSetlists,
    nextSetlists: workingSetlists,
  };
}
