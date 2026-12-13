import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { invokeDownloadYouTubeMp3, isTauriDesktop } from '../platform/tauriBridge';

export function isYouTubeMp3DownloadSupported(): boolean {
  try {
    if (Capacitor.isNativePlatform()) {
      return false;
    }
  } catch {
    // Non-Capacitor environment
  }
  return true;
}

export type YtCacheState = 'idle' | 'downloading' | 'cached' | 'error';

export interface YtCacheEntry {
  status: YtCacheState;
  audioUrl?: string;
  error?: string;
}

export interface YtCacheResult {
  ok: boolean;
  cached?: boolean;
  audioUrl?: string;
  error?: string;
}

const inFlightDownloads = new Map<string, Promise<YtCacheResult>>();
const cacheEntries = new Map<string, YtCacheEntry>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((fn) => fn());
}

export function getYtCacheEntry(videoId?: string | null): YtCacheEntry {
  if (!videoId) return { status: 'idle' };
  return cacheEntries.get(videoId) ?? { status: 'idle' };
}

export function getActiveYtDownloadCount(): number {
  let count = 0;
  for (const entry of cacheEntries.values()) {
    if (entry.status === 'downloading') count += 1;
  }
  return count;
}

/**
 * Starts or joins a background MP3 cache download for a YouTube videoId.
 *
 * - Runs completely detached from React component lifecycles / active song switches,
 *   so switching songs NEVER cancels an in-flight download!
 * - Deduplicates concurrent requests for the same videoId.
 * - Never falls back to YouTube IFrame embedding.
 */
export function ensureYouTubeMp3Cached(videoId: string): Promise<YtCacheResult> {
  const existing = cacheEntries.get(videoId);
  if (existing?.status === 'cached' && existing.audioUrl) {
    return Promise.resolve({
      ok: true,
      cached: true,
      audioUrl: existing.audioUrl,
    });
  }

  const running = inFlightDownloads.get(videoId);
  if (running) {
    return running;
  }

  if (!isYouTubeMp3DownloadSupported()) {
    const errMsg =
      'Download direto de MP3 do YouTube não está disponível no Android/iOS. Vincule um arquivo MP3/WAV local (pasta) ou sincronize o áudio pelo Google Drive.';
    cacheEntries.set(videoId, { status: 'error', error: errMsg });
    notifyListeners();
    return Promise.resolve({ ok: false, error: errMsg });
  }

  cacheEntries.set(videoId, { status: 'downloading' });
  notifyListeners();

  const promise = (async (): Promise<YtCacheResult> => {
    try {
      let data: YtCacheResult;
      if (isTauriDesktop()) {
        data = await invokeDownloadYouTubeMp3(videoId);
      } else {
        const res = await fetch('/api/yt-cache/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoId }),
        });
        const parsed = (await res.json().catch(() => ({}))) as YtCacheResult;
        if (!res.ok) {
          data = {
            ok: false,
            error: parsed.error ?? `Falha ao baixar MP3 (HTTP ${res.status})`,
          };
        } else {
          data = parsed;
        }
      }

      if (data.ok && data.audioUrl) {
        cacheEntries.set(videoId, { status: 'cached', audioUrl: data.audioUrl });
        notifyListeners();
        return { ok: true, cached: data.cached, audioUrl: data.audioUrl };
      }

      const errMsg = data.error ?? 'Não foi possível baixar o MP3 do YouTube.';
      cacheEntries.set(videoId, { status: 'error', error: errMsg });
      notifyListeners();
      return { ok: false, error: errMsg };
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : 'Erro de conexão ao baixar MP3 do YouTube.';
      cacheEntries.set(videoId, { status: 'error', error: errMsg });
      notifyListeners();
      return { ok: false, error: errMsg };
    } finally {
      inFlightDownloads.delete(videoId);
    }
  })();

  inFlightDownloads.set(videoId, promise);
  return promise;
}

export function useYtCacheStatus(videoId?: string | null): {
  entry: YtCacheEntry;
  activeDownloadCount: number;
} {
  const [, setTick] = useState(0);

  useEffect(() => {
    const onChange = () => setTick((t) => t + 1);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  return {
    entry: getYtCacheEntry(videoId),
    activeDownloadCount: getActiveYtDownloadCount(),
  };
}

export function resetYtCacheManagerForTests(): void {
  inFlightDownloads.clear();
  cacheEntries.clear();
  notifyListeners();
}
