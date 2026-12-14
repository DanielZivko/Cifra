import type { Setlist, SongDocument } from '../model/types';
import { getSetlistEntries } from '../model/defaults';
import { getSongWrittenKey } from '../chord/chordEngine';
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

/** Partitions setlists into Pinned, Active, and Archived buckets sorted by `order` */
export function partitionSetlistsForDisplay(setlists: Setlist[]): {
  pinned: Setlist[];
  active: Setlist[];
  archived: Setlist[];
} {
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
  return { pinned, active, archived };
}

/** Maps every songId -> ordered list of setlists that contain it */
export function buildSongSetlistMap(setlists: Setlist[]): Map<string, Setlist[]> {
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
  return map;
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
