import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Anchor,
  ExternalLink,
  FolderOpen,
  Link2,
  Pause,
  Play,
  Radio,
  Repeat,
  RotateCcw,
  SkipBack,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { useCifraStore } from '../../store/useCifraStore';
import {
  buildYouTubeSearchUrl,
  fetchLinkMetadata,
  parseMediaLink,
} from '../../audio/linkParser';
import { estimateBpm, getEffectiveBeatTimestamps } from '../../core/sync/beatSyncEngine';
import type { CifraAudioController } from '../../audio/audioController';
import {
  attachLocalAudioFileToActiveSong,
  buildLocalAudioSourceKey,
  restoreLocalAudioFileForSong,
} from '../../audio/localAudioPersistence';
import { invokeDownloadYouTubeMp3, isTauriDesktop } from '../../platform/tauriBridge';

interface PlayerDockProps {
  audioController: CifraAudioController | null;
}

const SPEED_STEPS = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];

function snapPlaybackRate(raw: number): number {
  const snapped = Math.round(raw * 4) / 4;
  return Math.max(0.25, Math.min(2.0, snapped));
}

function formatRate(rate: number): string {
  return `${Number(rate.toFixed(2))}x`;
}

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const PlayerDock: React.FC<PlayerDockProps> = ({ audioController }) => {
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const audioRuntime = useCifraStore((s) => s.audioRuntime);
  const syncMode = useCifraStore((s) => s.syncMode);
  const syncTapMode = useCifraStore((s) => s.syncTapMode);
  const pickingAnchor = useCifraStore((s) => s.pickingAnchor);

  const setAudioConfig = useCifraStore((s) => s.setAudioConfig);
  const updateAudioRuntime = useCifraStore((s) => s.updateAudioRuntime);
  const setSyncMode = useCifraStore((s) => s.setSyncMode);
  const setSyncTapMode = useCifraStore((s) => s.setSyncTapMode);
  const setPickingAnchor = useCifraStore((s) => s.setPickingAnchor);
  const clearSyncMap = useCifraStore((s) => s.clearSyncMap);
  const punchInSyncFrom = useCifraStore((s) => s.punchInSyncFrom);
  const recordSyncTapNow = useCifraStore((s) => s.recordSyncTapNow);
  const undoSyncTap = useCifraStore((s) => s.undoSyncTap);
  const showToast = useCifraStore((s) => s.showToast);

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );

  const [urlInput, setUrlInput] = useState(song.audio?.url ?? '');
  const [showVideoPopup, setShowVideoPopup] = useState(false);
  const [speedPopoverOpen, setSpeedPopoverOpen] = useState(false);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [cacheStatus, setCacheStatus] = useState<'idle' | 'downloading' | 'cached' | 'iframe'>('idle');
  const [scrubMs, setScrubMs] = useState<number | null>(null);

  const ytHostRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const speedPopoverRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const lastDragSeekPerfRef = useRef<number>(0);

  useEffect(() => {
    setUrlInput(song.audio?.url ?? song.audio?.localFileName ?? '');
  }, [song.id, song.audio?.url, song.audio?.localFileName]);

  useEffect(() => {
    setCacheStatus('idle');
  }, [song.id]);

  useEffect(() => {
    audioController?.attachYouTubeContainer(ytHostRef.current);
  }, [audioController]);

  const loadYouTubeViaMp3Cache = async (videoId: string, silent = false): Promise<boolean> => {
    if (!audioController) return false;
    audioController.setLoadedSourceKey(`yt:${song.id}:${videoId}`);
    setCacheStatus('downloading');
    updateAudioRuntime({ error: null });
    if (!silent) {
      showToast('Baixando MP3 do YouTube para cache temporário...');
    }
    let cacheErrorMsg: string | null = null;
    try {
      let data: {
        ok?: boolean;
        cached?: boolean;
        audioUrl?: string;
        error?: string;
      };
      if (isTauriDesktop()) {
        data = await invokeDownloadYouTubeMp3(videoId);
      } else {
        const res = await fetch('/api/yt-cache/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoId }),
        });
        data = (await res.json()) as {
          ok?: boolean;
          cached?: boolean;
          audioUrl?: string;
          error?: string;
        };
        if (!res.ok) {
          cacheErrorMsg = data.error ?? `HTTP ${res.status}`;
          data = { ok: false };
        }
      }
      if (data.ok && data.audioUrl) {
        updateAudioRuntime({ error: null });
        audioController.loadAudioUrl(data.audioUrl);
        setCacheStatus('cached');
        if (!silent) {
          showToast(
            data.cached
              ? 'MP3 recuperado do cache! Aperte Espaço para tocar.'
              : 'MP3 baixado e salvo em cache! Aperte Espaço para tocar.',
          );
        }
        return true;
      }
      cacheErrorMsg = cacheErrorMsg ?? data.error ?? 'Erro desconhecido no cache';
    } catch (err) {
      cacheErrorMsg = err instanceof Error ? err.message : String(err);
    }
    setCacheStatus('iframe');
    if (cacheErrorMsg) {
      updateAudioRuntime({ error: `Cache MP3 falhou (${cacheErrorMsg}) — tentando YouTube IFrame...` });
    }
    await audioController.loadYouTube(videoId);
    return false;
  };

  // Auto-load saved audio (Local file from IndexedDB / macOS storage, OR YouTube MP3 cache) when switching songs or reopening app!
  useEffect(() => {
    if (!audioController) return;
    let cancelled = false;

    const ytId = song.audio?.videoId || song.audio?.resolvedYoutubeId;
    const localKey = buildLocalAudioSourceKey(song);

    if (localKey) {
      if (audioController.getLoadedSourceKey() === localKey) return;
      audioController.setLoadedSourceKey(localKey);
      updateAudioRuntime({ isPlaying: false, currentTimeMs: 0, durationMs: 0, ready: false, error: null });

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
      void loadYouTubeViaMp3Cache(ytId, true);
      return () => {
        cancelled = true;
      };
    }

    // Switched to a song without playable local/YouTube audio -> unload previous song cleanly
    if (audioController.getLoadedSourceKey() !== null) {
      audioController.unload();
      updateAudioRuntime({ isPlaying: false, currentTimeMs: 0, durationMs: 0, ready: false, error: null });
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    song.id,
    song.audio?.sourceType,
    song.audio?.localAudioId,
    song.audio?.localFileName,
    song.audio?.videoId,
    song.audio?.resolvedYoutubeId,
    audioController,
  ]);

  const handleLoadUrl = async (rawValue?: string) => {
    const raw = (rawValue ?? urlInput).trim();
    if (!raw) return;

    const parsed = parseMediaLink(raw);
    if (parsed.sourceType === 'youtube' && parsed.videoId) {
      setLoadingMeta(true);
      updateAudioRuntime({ error: null });
      const [meta, usedMp3Cache] = await Promise.all([
        fetchLinkMetadata(parsed),
        loadYouTubeViaMp3Cache(parsed.videoId, false),
      ]);
      setAudioConfig(
        {
          sourceType: 'youtube',
          url: parsed.url,
          videoId: parsed.videoId,
        },
        meta,
      );
      setLoadingMeta(false);
      if (meta.title && usedMp3Cache) {
        showToast(`MP3 em cache: ${meta.title} (Espaço para tocar)`);
      }
      return;
    }

    if (parsed.sourceType === 'spotify' && parsed.spotifyId) {
      setLoadingMeta(true);
      updateAudioRuntime({ error: null });
      const meta = await fetchLinkMetadata(parsed);
      setAudioConfig(
        {
          sourceType: 'spotify',
          url: parsed.url,
          spotifyId: parsed.spotifyId,
          spotifyTitle: meta.title,
          spotifyArtist: meta.artist,
        },
        meta,
      );
      setLoadingMeta(false);
      showToast(
        meta.title
          ? `Spotify detectado: ${meta.title} — metadados preenchidos!`
          : 'Link do Spotify carregado! Use o player embutido ou vincule YouTube para 0.5x–1.25x.',
      );
      return;
    }

    showToast('Cole um link válido do YouTube ou Spotify (ou abra um MP3/WAV).');
  };

  const handleLocalFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !audioController) return;
    void attachLocalAudioFileToActiveSong(file, audioController);
    showToast(`Áudio local "${file.name}" vinculado e salvo! Aperte Espaço para tocar.`);
    e.target.value = '';
  };

  const handleToggleSyncRecord = () => {
    if (syncMode === 'recording') {
      setSyncMode('off');
      audioController?.pause();
      const count = song.audio?.syncMap?.timestampsMs.length ?? 0;
      if (count > 0) {
        setPickingAnchor(true);
        showToast(`${count} pontos gravados! Clique no compasso âncora na folha.`);
      }
    } else {
      setSyncMode('recording');
      audioController?.play();
      showToast('Gravando sincronia: aperte "." a cada tempo! (Esc para finalizar)');
    }
  };

  const handleToggleSyncActive = () => {
    const count = song.audio?.syncMap?.timestampsMs.length ?? 0;
    if (syncMode === 'active') {
      setSyncMode('off');
      showToast('Modo Sincronia desativado');
      return;
    }
    if (count === 0) {
      showToast('Clique em "Sincroniza" primeiro e marque os tempos com "."');
      return;
    }
    setSyncMode('active');
    showToast('Modo Sincronia ATIVO — digite acordes direto no tempo selecionado!');
  };

  useEffect(() => {
    if (!speedPopoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (speedPopoverRef.current && !speedPopoverRef.current.contains(e.target as Node)) {
        setSpeedPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSpeedPopoverOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [speedPopoverOpen]);

  const handleSetSpeed = (rawRate: number) => {
    const snapped = snapPlaybackRate(rawRate);
    audioController?.setPlaybackRate(snapped);
    updateAudioRuntime({ playbackRate: snapped });
  };

  const handleToggleLoop = () => {
    const t = audioRuntime.currentTimeMs;
    if (audioRuntime.loopA === null) {
      updateAudioRuntime({ loopA: t });
      audioController?.setLoop(t, null);
      showToast(`Loop A definido (${formatTime(t)}) — clique de novo para marcar B`);
    } else if (audioRuntime.loopB === null) {
      const a = Math.min(audioRuntime.loopA, t);
      const b = Math.max(audioRuntime.loopA, t);
      updateAudioRuntime({ loopA: a, loopB: b });
      audioController?.setLoop(a, b);
      showToast(`Loop A–B ativo (${formatTime(a)} → ${formatTime(b)})`);
    } else {
      updateAudioRuntime({ loopA: null, loopB: null });
      audioController?.setLoop(null, null);
      showToast('Loop A–B desativado');
    }
  };

  const handleToggleAutoRewind = () => {
    const next = !audioRuntime.autoRewindOnResume;
    updateAudioRuntime({ autoRewindOnResume: next });
    audioController?.setAutoRewindMs(next ? 700 : 0);
    showToast(next ? 'Auto-rewind (-0.7s ao despausar) ligado' : 'Auto-rewind desligado');
  };

  const syncMap = song.audio?.syncMap;
  const tapCount = syncMap?.timestampsMs.length ?? 0;
  const bpm = estimateBpm(syncMap, song.meta.timeSignature.beats);
  const beatTicks = useMemo(
    () => (syncMap ? getEffectiveBeatTimestamps(syncMap, song.meta.timeSignature.beats) : []),
    [syncMap, song.meta.timeSignature.beats],
  );

  const duration = Math.max(1, audioRuntime.durationMs);
  const displayedTimeMs = scrubMs !== null ? scrubMs : audioRuntime.currentTimeMs;
  const progressPct = Math.min(100, Math.max(0, (displayedTimeMs / duration) * 100));
  const isSpotifyOnly =
    song.audio?.sourceType === 'spotify' && !song.audio?.resolvedYoutubeId;

  const clientXToMs = (clientX: number): number => {
    const el = timelineRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return ratio * duration;
  };

  const handleTimelinePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const ms = clientXToMs(e.clientX);
    setScrubMs(ms);
    lastDragSeekPerfRef.current = performance.now();
    audioController?.seekToMs(ms);
  };

  const handleTimelinePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (scrubMs === null) return;
    const ms = clientXToMs(e.clientX);
    setScrubMs(ms);
    const now = performance.now();
    if (now - lastDragSeekPerfRef.current >= 45) {
      lastDragSeekPerfRef.current = now;
      audioController?.seekToMs(ms);
    }
  };

  const handleTimelinePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (scrubMs === null) return;
    const ms = clientXToMs(e.clientX);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setScrubMs(null);
    audioController?.seekToMs(ms);
  };

  return (
    <footer className="relative shrink-0 rounded-2xl bg-[#383838] px-4 py-2.5 text-neutral-200 shadow-inner">
      {/* Hidden or Pop-up YouTube IFrame container */}
      <div
        className={`absolute bottom-[calc(100%+10px)] left-4 z-40 overflow-hidden rounded-xl bg-black shadow-2xl ring-1 ring-white/20 transition-all ${
          showVideoPopup
            ? 'h-[152px] w-[264px] opacity-100 pointer-events-auto'
            : 'h-[1px] w-[1px] opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex items-center justify-between bg-[#252525] px-2 py-1 text-[10px] text-neutral-300">
          <span>YouTube Player</span>
          <button
            type="button"
            onClick={() => setShowVideoPopup(false)}
            className="text-neutral-400 hover:text-white"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
        <div ref={ytHostRef} className="h-[135px] w-[264px]" />
      </div>

      {/* Spotify Hybrid Pop-up Bar when Spotify URL is loaded without YouTube bridge */}
      {isSpotifyOnly && song.audio?.spotifyId && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#272727] px-3 py-1.5 text-xs ring-1 ring-emerald-500/30">
          <div className="flex items-center gap-2 min-w-0">
            <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
              Spotify
            </span>
            <span className="truncate text-neutral-200">
              {song.audio.spotifyTitle || song.meta.title}
              {song.audio.spotifyArtist ? ` · ${song.audio.spotifyArtist}` : ''}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={buildYouTubeSearchUrl(
                song.audio.spotifyTitle || song.meta.title,
                song.audio.spotifyArtist || song.meta.composer,
              )}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 rounded-lg bg-amber-500/20 px-2 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/30 transition"
            >
              <ExternalLink className="h-3 w-3" />
              <span>Buscar áudio no YouTube (0.5x–1.25x)</span>
            </a>
            <iframe
              title="Spotify Embed"
              src={`https://open.spotify.com/embed/track/${song.audio.spotifyId}?utm_source=generator&theme=0`}
              width="250"
              height="80"
              allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
              className="rounded-lg border-0 hidden lg:block"
            />
          </div>
        </div>
      )}

      {/* Sync Active / Recording Strip */}
      {(syncMode !== 'off' || tapCount > 0 || pickingAnchor) && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#292929] px-3 py-1 text-[11px] ring-1 ring-white/10">
          <div className="flex items-center gap-2">
            {syncMode === 'recording' ? (
              <span className="flex items-center gap-1.5 font-semibold text-rose-400">
                <span className="h-2 w-2 rounded-full bg-rose-500 animate-ping" />
                GRAVANDO BATIDAS — aperte <kbd className="rounded bg-rose-500/20 px-1.5 text-rose-200">.</kbd> a cada tempo
              </span>
            ) : syncMode === 'active' ? (
              <span className="flex items-center gap-1.5 font-semibold text-emerald-400">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                MODO SINCRONIA ATIVO — digite acordes direto no tempo selecionado
              </span>
            ) : (
              <span className="text-neutral-300">Mapa de Sincronia pronto</span>
            )}
            <span className="rounded bg-white/10 px-1.5 py-0.5 text-neutral-300">
              {tapCount} pontos {bpm ? `· ~${bpm} BPM` : ''}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSyncTapMode(syncTapMode === 'per-beat' ? 'per-bar' : 'per-beat')}
              className="rounded-md bg-[#3a3a3a] px-2 py-0.5 text-neutral-200 hover:bg-white/15"
              title="Alternar entre marcar cada tempo ou apenas a cabeça do compasso"
            >
              {syncTapMode === 'per-beat' ? 'Tap: por tempo' : 'Tap: Cabeça do compasso'}
            </button>
            <button
              type="button"
              onClick={() => setPickingAnchor(!pickingAnchor)}
              className={`flex items-center gap-1 rounded-md px-2 py-0.5 transition ${
                pickingAnchor
                  ? 'bg-emerald-500 text-neutral-950 font-semibold'
                  : 'bg-[#3a3a3a] text-neutral-200 hover:bg-white/15'
              }`}
            >
              <Anchor className="h-3 w-3" />
              <span>Ancorar (c.{(syncMap?.anchorUnrolledIndex ?? 0) + 1})</span>
            </button>
            {tapCount > 0 && (
              <>
                <button
                  type="button"
                  title="Regravar pontos a partir da posição atual do áudio"
                  onClick={() => {
                    punchInSyncFrom(audioRuntime.currentTimeMs);
                    setSyncMode('recording');
                    audioController?.play();
                    showToast('Punch-in ativo: marque com "." a partir daqui!');
                  }}
                  className="rounded-md bg-[#3a3a3a] px-2 py-0.5 text-amber-300 hover:bg-white/15"
                >
                  Punch-in
                </button>
                <button
                  type="button"
                  title="Limpar pontos de sincronia"
                  onClick={clearSyncMap}
                  className="rounded-md bg-[#3a3a3a] p-1 text-neutral-400 hover:text-rose-300"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Main Player Row: Left URL/File | Center Transport | Right Sync & Speed */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Left: Compact YouTube/Spotify URL input + Local Audio button */}
        <div className="flex items-center gap-1.5 min-w-[230px] flex-1 max-w-[360px]">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
            <input
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleLoadUrl();
                  (e.target as HTMLElement).blur();
                }
              }}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData('text');
                if (pasted.includes('youtu') || pasted.includes('spotify')) {
                  setTimeout(() => void handleLoadUrl(pasted), 30);
                }
              }}
              placeholder="Colar link YouTube ou Spotify..."
              className="w-full rounded-xl bg-[#272727] py-1.5 pl-8 pr-14 text-xs text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/5 focus:ring-amber-400/60"
            />
            <button
              type="button"
              disabled={loadingMeta}
              onClick={() => void handleLoadUrl()}
              className="absolute right-1 top-1/2 -translate-y-1/2 rounded-lg bg-[#3c3c3c] px-2 py-0.5 text-[10.5px] font-medium text-neutral-200 hover:bg-amber-400 hover:text-neutral-950 transition"
            >
              {loadingMeta ? '...' : 'Abrir'}
            </button>
          </div>

          <button
            type="button"
            title="Abrir arquivo de áudio local (MP3, WAV, M4A, FLAC)"
            onClick={() => fileInputRef.current?.click()}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#272727] text-neutral-300 hover:bg-[#444444] hover:text-white transition"
          >
            <FolderOpen className="h-4 w-4" />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={handleLocalFile}
          />

          {song.audio?.sourceType === 'local' && !audioRuntime.error && (
            <span
              title={`Áudio local salvo e vinculado: ${song.audio.localFileName ?? ''}`}
              className="shrink-0 rounded-lg bg-emerald-500/20 px-2 py-1 text-[10px] font-semibold text-emerald-300"
            >
              Áudio Local
            </span>
          )}
          {cacheStatus === 'downloading' && (
            <span className="shrink-0 rounded-lg bg-amber-500/20 px-2 py-1 text-[10px] font-medium text-amber-300 animate-pulse">
              Baixando MP3...
            </span>
          )}
          {cacheStatus === 'cached' && (
            <span
              title="Áudio MP3 salvo em cache temporário local (funciona mesmo em vídeos bloqueados!)"
              className="shrink-0 rounded-lg bg-emerald-500/20 px-2 py-1 text-[10px] font-semibold text-emerald-300"
            >
              MP3 Cache
            </span>
          )}

          {song.audio?.videoId && cacheStatus === 'iframe' && (
            <button
              type="button"
              title="Mostrar/ocultar mini vídeo do YouTube"
              onClick={() => setShowVideoPopup((v) => !v)}
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition ${
                showVideoPopup
                  ? 'bg-amber-400 text-neutral-950'
                  : 'bg-[#272727] text-neutral-300 hover:bg-[#444444]'
              }`}
            >
              <Video className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Center Transport Controls: -2s, Loop, Restart (left of Play/Pause), Unified Play/Pause */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            title="Voltar 2s e tocar (Shift + Espaço)"
            onClick={() => {
              audioController?.rewindMs(2000);
              audioController?.play();
            }}
            className="flex h-8 items-center gap-1 rounded-xl bg-[#2a2a2a] px-2 text-[11px] font-medium text-neutral-300 hover:bg-[#444444] hover:text-white transition"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>-2s</span>
          </button>

          <button
            type="button"
            title="Loop A–B (Atalhos: [ A, ] B, \ Limpar)"
            onClick={handleToggleLoop}
            className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${
              audioRuntime.loopA !== null
                ? 'bg-amber-400 text-neutral-950'
                : 'bg-[#2a2a2a] text-neutral-200 hover:bg-[#444444]'
            }`}
          >
            <Repeat className="h-4 w-4" />
          </button>

          <button
            type="button"
            data-testid="transport-restart-btn"
            title="Voltar ao início (0:00)"
            aria-label="Voltar ao início"
            onClick={() => audioController?.seekToMs(0)}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#2a2a2a] text-neutral-200 hover:bg-[#444444] hover:text-white active:scale-95 transition"
          >
            <SkipBack className="h-4 w-4 fill-current" />
          </button>

          <button
            type="button"
            data-testid="transport-play-pause-btn"
            title={audioRuntime.isPlaying ? 'Pausar (Espaço)' : 'Tocar (Espaço)'}
            aria-label={audioRuntime.isPlaying ? 'Pausar' : 'Tocar'}
            onClick={() => audioController?.togglePlayPause()}
            className={`flex h-9 w-11 items-center justify-center rounded-xl active:scale-95 transition ${
              audioRuntime.isPlaying
                ? 'bg-amber-400 text-neutral-950 hover:bg-amber-300 shadow-md shadow-amber-400/20'
                : 'bg-[#2a2a2a] text-neutral-100 hover:bg-[#444444]'
            }`}
          >
            {audioRuntime.isPlaying ? (
              <Pause className="h-4 w-4 fill-current" />
            ) : (
              <Play className="h-4 w-4 fill-current" />
            )}
          </button>
        </div>

        {/* Right: Speed Popover Slider, Auto-rewind, Sincroniza & Modo Sincronia */}
        <div className="flex items-center gap-1.5">
          <div ref={speedPopoverRef} className="relative">
            <button
              type="button"
              title="Velocidade de reprodução (0.25x – 2x · Ctrl + [ / ])"
              aria-label="Velocidade de reprodução"
              aria-expanded={speedPopoverOpen}
              onClick={() => setSpeedPopoverOpen((open) => !open)}
              className={`h-8 min-w-[44px] rounded-xl px-2.5 text-xs font-semibold transition ${
                speedPopoverOpen || audioRuntime.playbackRate !== 1
                  ? 'bg-amber-400/20 text-amber-300 ring-1 ring-amber-400/50 hover:bg-amber-400/30'
                  : 'bg-[#2a2a2a] text-neutral-200 hover:bg-[#444444]'
              }`}
            >
              {formatRate(audioRuntime.playbackRate)}
            </button>

            {speedPopoverOpen && (
              <div
                role="dialog"
                aria-label="Controle de velocidade"
                className="absolute bottom-[calc(100%+10px)] right-0 z-50 w-[232px] rounded-xl bg-[#252525] p-3 text-neutral-100 shadow-2xl ring-1 ring-white/15"
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-medium text-neutral-400">Velocidade</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-xs font-bold text-amber-300">
                      {formatRate(audioRuntime.playbackRate)}
                    </span>
                    {audioRuntime.playbackRate !== 1 && (
                      <button
                        type="button"
                        onClick={() => handleSetSpeed(1)}
                        className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-neutral-200 hover:bg-amber-400 hover:text-neutral-950 transition"
                      >
                        1x
                      </button>
                    )}
                  </div>
                </div>

                {/* Snapping range slider locked to 0.25x steps (0.25x -> 2x) */}
                <input
                  type="range"
                  min={0.25}
                  max={2}
                  step={0.25}
                  value={snapPlaybackRate(audioRuntime.playbackRate)}
                  aria-label="Slider de velocidade"
                  onChange={(e) => handleSetSpeed(parseFloat(e.target.value))}
                  className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-[#3c3c3c] accent-amber-400"
                />

                {/* Visual 0.25x step detents aligned exactly to slider thumb positions */}
                <div className="mt-1.5 px-[7px]">
                  <div className="relative h-6 w-full">
                    {SPEED_STEPS.map((step) => {
                      const pct = ((step - 0.25) / 1.75) * 100;
                      const isActive = Math.abs(audioRuntime.playbackRate - step) < 0.01;
                      const showLabel = step === 0.25 || step === 1 || step === 2;
                      return (
                        <button
                          key={step}
                          type="button"
                          title={formatRate(step)}
                          onClick={() => handleSetSpeed(step)}
                          style={{ left: `${pct}%` }}
                          className="group absolute top-0 -translate-x-1/2 flex flex-col items-center gap-0.5 cursor-pointer"
                        >
                          <span
                            className={`rounded-full transition-all ${
                              isActive
                                ? 'h-2 w-1 bg-amber-400'
                                : 'h-1.5 w-0.5 bg-neutral-500 group-hover:bg-neutral-200'
                            }`}
                          />
                          <span
                            className={`text-[9px] font-mono leading-none whitespace-nowrap ${
                              isActive
                                ? 'font-bold text-amber-300'
                                : showLabel
                                  ? 'text-neutral-400 group-hover:text-neutral-200'
                                  : 'text-transparent group-hover:text-neutral-300'
                            }`}
                          >
                            {formatRate(step)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            title="Auto-rewind -0.7s ao despausar"
            onClick={handleToggleAutoRewind}
            className={`hidden md:flex h-8 items-center rounded-xl px-2 text-[11px] transition ${
              audioRuntime.autoRewindOnResume
                ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/40'
                : 'bg-[#2a2a2a] text-neutral-400 hover:bg-[#444444]'
            }`}
          >
            -0.7s
          </button>

          <button
            type="button"
            title="Gravar pontos de tempo apertando '.' (Atalho: F9)"
            onClick={handleToggleSyncRecord}
            className={`flex h-8 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition ${
              syncMode === 'recording'
                ? 'bg-rose-500 text-white shadow-lg shadow-rose-500/30'
                : 'bg-[#2a2a2a] text-neutral-100 hover:bg-[#444444]'
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            <span>{syncMode === 'recording' ? 'Parar (.)' : 'Sincroniza'}</span>
          </button>

          <button
            type="button"
            title="Ativar/Desativar acompanhamento automático da cifra pelo áudio"
            onClick={handleToggleSyncActive}
            className={`flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold transition ${
              syncMode === 'active'
                ? 'bg-emerald-500 text-neutral-950'
                : 'bg-[#2a2a2a] text-neutral-300 hover:bg-[#444444]'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sync</span>
          </button>
        </div>
      </div>

      {/* Error message if any */}
      {audioRuntime.error && (
        <div className="mt-1.5 text-[11px] text-rose-300">{audioRuntime.error}</div>
      )}

      {/* Wide Bottom Timeline Scrubber with Click+Drag, Beat Tick Marks & Loop A-B */}
      <div className="mt-2.5 flex items-center gap-3">
        <span className="w-10 text-right font-mono text-[11px] text-neutral-400">
          {formatTime(displayedTimeMs)}
        </span>

        <div
          ref={timelineRef}
          onPointerDown={handleTimelinePointerDown}
          onPointerMove={handleTimelinePointerMove}
          onPointerUp={handleTimelinePointerUp}
          onPointerCancel={handleTimelinePointerUp}
          className="relative flex h-6 flex-1 cursor-pointer items-center select-none touch-none"
        >
          {/* Base track */}
          <div className="h-2 w-full rounded-full bg-[#242424] overflow-hidden relative">
            {/* Loop A-B segment */}
            {audioRuntime.loopA !== null && audioRuntime.loopB !== null && (
              <div
                className="absolute top-0 bottom-0 bg-amber-400/35"
                style={{
                  left: `${(audioRuntime.loopA / duration) * 100}%`,
                  width: `${Math.max(0.5, ((audioRuntime.loopB - audioRuntime.loopA) / duration) * 100)}%`,
                }}
              />
            )}
            {/* Progress fill */}
            <div
              className={`h-full rounded-full bg-neutral-400 ${
                scrubMs !== null ? '' : 'transition-[width] duration-75'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          {/* Recorded Beat Sync Tick Marks */}
          {beatTicks.length > 0 && duration > 1 && (
            <div className="pointer-events-none absolute inset-0">
              {beatTicks.map((t, idx) => (
                <div
                  key={idx}
                  className="absolute top-1 bottom-1 w-[1.5px] bg-amber-400/75"
                  style={{ left: `${Math.min(100, (t / duration) * 100)}%` }}
                />
              ))}
            </div>
          )}

          {/* Thumb handle matching sketch (enlarges & highlights while dragging) */}
          <div
            className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full shadow transition-transform ${
              scrubMs !== null
                ? 'h-4.5 w-3 bg-amber-300 scale-115 ring-2 ring-amber-400/40'
                : 'h-4 w-2.5 bg-neutral-200'
            }`}
            style={{ left: `${progressPct}%` }}
          />
        </div>

        <span className="w-10 font-mono text-[11px] text-neutral-400">
          {formatTime(audioRuntime.durationMs)}
        </span>
      </div>
      {/* Large Floating Touchscreen TAP Button while "Sincroniza" recording is active */}
      {syncMode === 'recording' && (
        <div
          data-testid="touch-tap-overlay"
          className="fixed bottom-28 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 rounded-3xl bg-[#1f1f1f]/95 p-2.5 shadow-2xl ring-2 ring-rose-500/60 backdrop-blur"
        >
          <button
            type="button"
            data-testid="touch-tap-btn"
            aria-label="Marcar tempo (Tap)"
            onPointerDown={(e) => {
              e.preventDefault();
              const nowMs = audioController
                ? audioController.getCurrentTimeMs()
                : audioRuntime.currentTimeMs;
              recordSyncTapNow(nowMs);
            }}
            className="flex h-20 min-w-[200px] sm:min-w-[240px] flex-col items-center justify-center gap-0.5 rounded-2xl bg-rose-500 px-6 text-white shadow-lg shadow-rose-500/35 active:scale-95 active:bg-rose-400 transition select-none touch-manipulation cursor-pointer"
          >
            <span className="text-2xl font-black tracking-wider">TAP</span>
            <span className="text-[11px] font-medium text-rose-100">
              {syncTapMode === 'per-beat' ? 'Toque a cada tempo' : 'Toque na cabeça do compasso'}
              {tapCount > 0 ? ` · ${tapCount}` : ''}
              {bpm ? ` · ~${bpm} BPM` : ''}
            </span>
          </button>

          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              title="Desfazer último tap (Backspace)"
              disabled={tapCount === 0}
              onClick={undoSyncTap}
              className="rounded-xl bg-[#323232] px-3 py-2 text-[11px] font-semibold text-neutral-200 hover:bg-white/15 disabled:opacity-35 transition"
            >
              Desfazer
            </button>
            <button
              type="button"
              data-testid="touch-tap-stop-btn"
              onClick={handleToggleSyncRecord}
              className="rounded-xl bg-amber-400 px-3 py-2 text-[11px] font-bold text-neutral-950 hover:bg-amber-300 transition"
            >
              Parar
            </button>
          </div>
        </div>
      )}
    </footer>
  );
};
