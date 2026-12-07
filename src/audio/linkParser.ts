import { invokeFetchOembedJson, isNativeMacApp, isTauriDesktop } from '../platform/tauriBridge';

export interface ParsedMediaLink {
  sourceType: 'youtube' | 'spotify' | 'unknown';
  url: string;
  videoId?: string;
  spotifyId?: string;
  spotifyType?: 'track' | 'album' | 'episode';
}

export interface MediaMetadata {
  title?: string;
  artist?: string;
}

export function extractYouTubeVideoId(url: string): string | null {
  const trimmed = url.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
    if (host === 'youtu.be') {
      const id = u.pathname.slice(1).split('/')[0];
      return id && id.length === 11 ? id : null;
    }
    if (host === 'youtube.com' || host === 'music.youtube.com') {
      const v = u.searchParams.get('v');
      if (v && v.length === 11) return v;
      const pathMatch = u.pathname.match(/^\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{11})/);
      if (pathMatch) return pathMatch[1];
    }
  } catch {
    return null;
  }
  return null;
}

export function extractSpotifyTrackId(
  url: string,
): { id: string; type: 'track' | 'album' | 'episode' } | null {
  const trimmed = url.trim();
  const uriMatch = trimmed.match(/^spotify:(track|album|episode):([a-zA-Z0-9]+)$/);
  if (uriMatch) {
    return { type: uriMatch[1] as 'track' | 'album' | 'episode', id: uriMatch[2] };
  }
  try {
    const u = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    if (u.hostname.includes('spotify.com')) {
      const m = u.pathname.match(/\/(?:intl-[a-z-]+\/)?(track|album|episode)\/([a-zA-Z0-9]+)/);
      if (m) {
        return { type: m[1] as 'track' | 'album' | 'episode', id: m[2] };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function parseMediaLink(input: string): ParsedMediaLink {
  const url = input.trim();
  const ytId = extractYouTubeVideoId(url);
  if (ytId) {
    return {
      sourceType: 'youtube',
      url: `https://www.youtube.com/watch?v=${ytId}`,
      videoId: ytId,
    };
  }
  const sp = extractSpotifyTrackId(url);
  if (sp) {
    return {
      sourceType: 'spotify',
      url: `https://open.spotify.com/${sp.type}/${sp.id}`,
      spotifyId: sp.id,
      spotifyType: sp.type,
    };
  }
  return { sourceType: 'unknown', url };
}

/**
 * Splits common "Artist - Song Title" YouTube titles cleanly.
 */
function splitTitleAndArtist(rawTitle: string, fallbackAuthor?: string): MediaMetadata {
  const clean = rawTitle
    .replace(/\s*[\(\[]\s*(?:official|audio|video|lyric|hd|4k|remaster|ao vivo|clipe)[^\)\]]*[\)\]]/gi, '')
    .trim();
  const sep = clean.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (sep) {
    return { artist: sep[1].trim(), title: sep[2].trim() };
  }
  return {
    title: clean,
    artist: fallbackAuthor?.replace(/\s*-\s*Topic$/i, '').trim(),
  };
}

async function fetchJsonCrossPlatform(url: string): Promise<unknown> {
  if (isTauriDesktop()) {
    const text = await invokeFetchOembedJson(url);
    return JSON.parse(text) as unknown;
  }
  if (isNativeMacApp()) {
    const res = await fetch(`/api/oembed?url=${encodeURIComponent(url)}`);
    if (!res.ok) return null;
    return res.json();
  }
  const res = await fetch(url);
  if (!res.ok) return null;
  return res.json();
}

/**
 * Fetches public oEmbed metadata (no API key required!) to auto-fill Title & Composer.
 */
export async function fetchLinkMetadata(parsed: ParsedMediaLink): Promise<MediaMetadata> {
  try {
    if (parsed.sourceType === 'youtube' && parsed.videoId) {
      const data = (await fetchJsonCrossPlatform(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.url)}&format=json`,
      )) as { title?: string; author_name?: string } | null;
      if (data?.title) {
        return splitTitleAndArtist(data.title, data.author_name);
      }
    }
    if (parsed.sourceType === 'spotify' && parsed.spotifyId) {
      const data = (await fetchJsonCrossPlatform(
        `https://open.spotify.com/oembed?url=${encodeURIComponent(parsed.url)}`,
      )) as { title?: string; provider_name?: string } | null;
      if (data?.title) {
        const byMatch = data.title.match(/^(.+?)\s*[-–]\s*song(?:\s+and\s+lyrics)?\s+by\s+(.+)$/i);
        if (byMatch) {
          return { title: byMatch[1].trim(), artist: byMatch[2].trim() };
        }
        return { title: data.title.trim() };
      }
    }
  } catch {
    return {};
  }
  return {};
}

export function buildYouTubeSearchUrl(title: string, artist?: string): string {
  const q = [title, artist, 'audio'].filter(Boolean).join(' ');
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
}
