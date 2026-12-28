import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Anchor,
  ChevronDown,
  ExternalLink,
  FolderOpen,
  Link2,
  Minus,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Radio,
  Repeat,
  RotateCcw,
  SkipBack,
  Trash2,
  Wand2,
} from 'lucide-react';
import { useCifraStore } from '../../store/useCifraStore';
import {
  buildYouTubeSearchUrl,
  fetchLinkMetadata,
  parseMediaLink,
} from '../../audio/linkParser';
import {
  estimateBpm,
  getSyncTimelineMarkers,
} from '../../core/sync/beatSyncEngine';
import type { CifraAudioController } from '../../audio/audioController';
import { AppSlider } from './CustomControls';
import { VolumePopoverButton } from './VolumePopoverButton';
import { useViewportClamp } from '../hooks/useViewportClamp';
import { attachLocalAudioFileToActiveSong } from '../../audio/localAudioPersistence';
import { triggerHaptic } from '../../platform/haptics';

interface PlayerDockProps {
  audioController: CifraAudioController | null;
  /** Provided on portrait phones so the collapse toggle lives cleanly inside the dock row */
  onCollapseMobile?: () => void;
}

const SPEED_STEP = 0.05;
const SPEED_MARKS = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
const AUTO_COMPLETE_WARNING =
  'Essa ferramenta só funcionará adequadamente em músicas gravadas com metrônomo';

function snapPlaybackRate(raw: number): number {
  const snapped = Math.round(raw * 20) / 20;
  return Number(Math.max(0.25, Math.min(2.0, snapped)).toFixed(2));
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

function detectMobileOrTouch(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return (
      window.matchMedia('(max-width: 767px)').matches ||
      window.matchMedia('(pointer: coarse)').matches
    );
  } catch {
    return false;
  }
}

function useIsMobileOrTouch(): boolean {
  const [isMobileOrTouch, setIsMobileOrTouch] = useState<boolean>(detectMobileOrTouch);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const widthMql = window.matchMedia('(max-width: 767px)');
    const coarseMql = window.matchMedia('(pointer: coarse)');
    const update = () => setIsMobileOrTouch(widthMql.matches || coarseMql.matches);
    update();
    widthMql.addEventListener?.('change', update);
    coarseMql.addEventListener?.('change', update);
    return () => {
      widthMql.removeEventListener?.('change', update);
      coarseMql.removeEventListener?.('change', update);
    };
  }, []);

  return isMobileOrTouch;
}

export const PlayerDock: React.FC<PlayerDockProps> = ({
  audioController,
  onCollapseMobile,
}) => {
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const audioRuntime = useCifraStore((s) => s.audioRuntime);
  const syncMode = useCifraStore((s) => s.syncMode);
  const syncTapMode = useCifraStore((s) => s.syncTapMode);
  const syncCheckpoints = useCifraStore((s) => s.syncCheckpoints);
  const syncGhostEstimatedTotal = useCifraStore((s) => s.syncGhostEstimatedTotal);
  const pickingAnchor = useCifraStore((s) => s.pickingAnchor);

  const setAudioConfig = useCifraStore((s) => s.setAudioConfig);
  const updateAudioRuntime = useCifraStore((s) => s.updateAudioRuntime);
  const setSyncMode = useCifraStore((s) => s.setSyncMode);
  const setSyncTapMode = useCifraStore((s) => s.setSyncTapMode);
  const setPickingAnchor = useCifraStore((s) => s.setPickingAnchor);
  const clearSyncMap = useCifraStore((s) => s.clearSyncMap);
  const punchInSyncFrom = useCifraStore((s) => s.punchInSyncFrom);
  const recordSyncTapNow = useCifraStore((s) => s.recordSyncTapNow);
  const autoCompleteSyncPoints = useCifraStore((s) => s.autoCompleteSyncPoints);
  const undoSyncTap = useCifraStore((s) => s.undoSyncTap);
  const showToast = useCifraStore((s) => s.showToast);

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );

  const [urlInput, setUrlInput] = useState(song.audio?.url ?? '');
  const [speedPopoverOpen, setSpeedPopoverOpen] = useState(false);
  const [volumePopoverOpen, setVolumePopoverOpen] = useState(false);
  const [sourcePopoverOpen, setSourcePopoverOpen] = useState(false);
  const [morePopoverOpen, setMorePopoverOpen] = useState(false);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [tapPulse, setTapPulse] = useState(false);
  const [hoveredFormMarkerKey, setHoveredFormMarkerKey] = useState<string | null>(null);
  const [autoCompleteTooltipOpen, setAutoCompleteTooltipOpen] = useState(false);
  const isMobileOrTouch = useIsMobileOrTouch();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const speedPopoverRef = useRef<HTMLDivElement | null>(null);
  const speedPopoverPanelRef = useRef<HTMLDivElement | null>(null);
  const sourcePopoverRef = useRef<HTMLDivElement | null>(null);
  const sourcePopoverPanelRef = useRef<HTMLDivElement | null>(null);
  const morePopoverRef = useRef<HTMLDivElement | null>(null);
  const morePopoverPanelRef = useRef<HTMLDivElement | null>(null);
  useViewportClamp(speedPopoverPanelRef, speedPopoverOpen);
  useViewportClamp(sourcePopoverPanelRef, sourcePopoverOpen);
  useViewportClamp(morePopoverPanelRef, morePopoverOpen);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const lastDragSeekPerfRef = useRef<number>(0);
  const tapPulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (tapPulseTimerRef.current !== null) clearTimeout(tapPulseTimerRef.current);
    };
  }, []);

  const triggerSyncTap = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    const nowMs = audioController
      ? audioController.getCurrentTimeMs()
      : audioRuntime.currentTimeMs;
    recordSyncTapNow(nowMs);
    setTapPulse(true);
    if (tapPulseTimerRef.current !== null) clearTimeout(tapPulseTimerRef.current);
    tapPulseTimerRef.current = setTimeout(() => {
      setTapPulse(false);
      tapPulseTimerRef.current = null;
    }, 120);
    triggerHaptic(18);
  };

  const isYouTubeIframe = audioRuntime.backend === 'youtube';
  const isCachedDriveMp3 =
    audioRuntime.backend === 'local' &&
    song.audio?.sourceType !== 'local' &&
    Boolean(song.audio?.videoId || song.audio?.resolvedYoutubeId);

  useEffect(() => {
    setUrlInput(song.audio?.url ?? song.audio?.localFileName ?? '');
  }, [song.id, song.audio?.url, song.audio?.localFileName]);

  const handleLoadUrl = async (rawValue?: string) => {
    const raw = (rawValue ?? urlInput).trim();
    if (!raw) return;

    const targetSongId = song.id;
    const targetSongTitle = song.meta.title.trim() || 'Sem Título';
    const parsed = parseMediaLink(raw);

    if (parsed.sourceType === 'youtube' && parsed.videoId) {
      const videoId = parsed.videoId;

      // 1. Immediately persist the YouTube link on THIS song; useSongAudioLoader loads via YouTube IFrame API
      // (or reuses an existing offline/Drive MP3 if one was previously synced).
      updateAudioRuntime({ error: null });
      setAudioConfig(
        {
          sourceType: 'youtube',
          url: parsed.url,
          videoId,
        },
        undefined,
        targetSongId,
      );
      showToast(`Áudio do YouTube vinculado em "${targetSongTitle}" — aperte Espaço para tocar.`);

      // 2. Fetch metadata in background scoped strictly to targetSongId
      void fetchLinkMetadata(parsed).then((meta) => {
        if (!meta.title && !meta.artist) return;
        const currentTarget = useCifraStore
          .getState()
          .songs.find((s) => s.id === targetSongId);
        if (!currentTarget || currentTarget.audio?.videoId !== videoId) return;
        useCifraStore.getState().setAudioConfig(
          currentTarget.audio,
          meta,
          targetSongId,
        );
      });
      return;
    }

    if (parsed.sourceType === 'spotify' && parsed.spotifyId) {
      updateAudioRuntime({ error: null });
      setAudioConfig(
        {
          sourceType: 'spotify',
          url: parsed.url,
          spotifyId: parsed.spotifyId,
        },
        undefined,
        targetSongId,
      );
      void fetchLinkMetadata(parsed).then((meta) => {
        const currentTarget = useCifraStore
          .getState()
          .songs.find((s) => s.id === targetSongId);
        if (!currentTarget?.audio || currentTarget.audio.spotifyId !== parsed.spotifyId) return;
        useCifraStore.getState().setAudioConfig(
          {
            ...currentTarget.audio,
            spotifyTitle: meta.title,
            spotifyArtist: meta.artist,
          },
          meta,
          targetSongId,
        );
        useCifraStore
          .getState()
          .showToast(
            meta.title
              ? `Spotify detectado: ${meta.title} — metadados preenchidos!`
              : 'Link do Spotify carregado! Use o player embutido ou vincule YouTube para 0.5x–1.25x.',
          );
      });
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
      const usedMeasureClicks = syncCheckpoints.length > 0;
      audioController?.pause();
      const count = song.audio?.syncMap?.timestampsMs.length ?? 0;
      if (usedMeasureClicks && count > 0) {
        setSyncMode('active');
        showToast(`${count} pontos sincronizados nos compassos! Modo Sincronia ativo.`);
      } else {
        setSyncMode('off');
        if (count > 0) {
          setPickingAnchor(true);
          showToast(`${count} pontos gravados! Clique no compasso âncora na folha.`);
        }
      }
    } else {
      setSyncMode('recording');
      audioController?.play();
      showToast('Sincronizando: clique nos compassos na folha (ou aperte ".")!');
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
        setSourcePopoverOpen(false);
        setMorePopoverOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [speedPopoverOpen]);

  useEffect(() => {
    if (!sourcePopoverOpen && !morePopoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (sourcePopoverOpen && sourcePopoverRef.current && !sourcePopoverRef.current.contains(target)) {
        setSourcePopoverOpen(false);
      }
      if (morePopoverOpen && morePopoverRef.current && !morePopoverRef.current.contains(target)) {
        setMorePopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSourcePopoverOpen(false);
        setMorePopoverOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [sourcePopoverOpen, morePopoverOpen]);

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
  const timelineMarkers = useMemo(
    () => getSyncTimelineMarkers(song.measures, song.meta.timeSignature, syncMap),
    [song.measures, song.meta.timeSignature, syncMap],
  );
  const regularTimelineMarkers = useMemo(
    () => timelineMarkers.filter((m) => !m.formBadge),
    [timelineMarkers],
  );
  const formTimelineMarkers = useMemo(
    () => timelineMarkers.filter((m) => Boolean(m.formBadge)),
    [timelineMarkers],
  );
  const canAutoComplete = tapCount >= 2 && audioRuntime.durationMs > 0;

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
    <footer className="relative shrink-0 rounded-2xl bg-[#383838] px-2.5 py-2 sm:px-4 sm:py-2.5 text-neutral-200 shadow-inner">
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
          <div className="flex flex-wrap items-center gap-2">
            {syncMode === 'recording' ? (
              <span className="flex items-center gap-1.5 font-semibold text-rose-400">
                <span className="h-2 w-2 rounded-full bg-rose-500 animate-ping" />
                SINCRONIZANDO — clique nos compassos ou aperte{' '}
                <kbd className="rounded bg-rose-500/20 px-1.5 text-rose-200">.</kbd>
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
              {syncMode === 'recording' && syncGhostEstimatedTotal
                ? ` · ~${syncGhostEstimatedTotal} comp.`
                : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Inline Desktop TAP controls inside the sync strip so ghost measures on the sheet stay 100% unobstructed */}
            {syncMode === 'recording' && !isMobileOrTouch && (
              <div
                data-testid="touch-tap-overlay"
                data-fullscreen-tap="false"
                className="flex items-center gap-1 rounded-lg bg-[#1f1f1f] px-1.5 py-0.5 ring-1 ring-rose-500/45"
              >
                <button
                  type="button"
                  data-testid="touch-tap-btn"
                  data-pulsing={tapPulse ? 'true' : 'false'}
                  aria-label="Marcar tempo (Tap)"
                  onPointerDown={triggerSyncTap}
                  className={`rounded-md px-2.5 py-0.5 [@media(hover:none)]:min-h-[44px] [@media(hover:none)]:px-5 [@media(hover:none)]:text-sm text-[10.5px] font-black tracking-wider text-white transition select-none cursor-pointer ${
                    tapPulse
                      ? 'bg-rose-400 scale-95'
                      : 'bg-rose-500 hover:bg-rose-400 active:scale-95'
                  }`}
                >
                  TAP
                </button>
                <button
                  type="button"
                  data-testid="touch-tap-undo-btn"
                  title="Desfazer último ponto (Backspace)"
                  disabled={tapCount === 0}
                  onClick={undoSyncTap}
                  className="rounded-md bg-[#323232] px-2 py-0.5 [@media(hover:none)]:min-h-[40px] [@media(hover:none)]:px-3 text-[10.5px] font-medium text-neutral-200 hover:bg-white/15 disabled:opacity-35 transition cursor-pointer"
                >
                  Desfazer
                </button>
                <button
                  type="button"
                  data-testid="touch-tap-stop-btn"
                  onClick={handleToggleSyncRecord}
                  className="rounded-md bg-amber-400 px-2 py-0.5 [@media(hover:none)]:min-h-[40px] [@media(hover:none)]:px-3 text-[10.5px] font-bold text-neutral-950 hover:bg-amber-300 transition cursor-pointer"
                >
                  Parar
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setSyncTapMode(syncTapMode === 'per-beat' ? 'per-bar' : 'per-beat')}
              className="rounded-md bg-[#3a3a3a] px-2 py-0.5 text-neutral-200 hover:bg-white/15 cursor-pointer"
              title="Alternar entre marcar cada tempo ou apenas a cabeça do compasso"
            >
              {syncTapMode === 'per-beat' ? 'Tap: por tempo' : 'Tap: Cabeça do compasso'}
            </button>
            <button
              type="button"
              onClick={() => {
                const next = !pickingAnchor;
                if (next && syncMode === 'recording') {
                  audioController?.pause();
                }
                setPickingAnchor(next);
              }}
              className={`flex items-center gap-1 rounded-md px-2 py-0.5 transition cursor-pointer ${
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
                {/* Auto-complete remaining sync points from existing points & BPM */}
                <div
                  className="relative"
                  onMouseEnter={() => setAutoCompleteTooltipOpen(true)}
                  onMouseLeave={() => setAutoCompleteTooltipOpen(false)}
                >
                  <button
                    type="button"
                    data-testid="sync-autocomplete-btn"
                    title={AUTO_COMPLETE_WARNING}
                    aria-label="Completar automaticamente"
                    disabled={!canAutoComplete}
                    onFocus={() => setAutoCompleteTooltipOpen(true)}
                    onBlur={() => setAutoCompleteTooltipOpen(false)}
                    onClick={() => autoCompleteSyncPoints()}
                    className="flex items-center gap-1 rounded-md bg-sky-500/20 px-2 py-0.5 font-medium text-sky-300 ring-1 ring-sky-400/35 hover:bg-sky-500/30 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
                  >
                    <Wand2 className="h-3 w-3 shrink-0" />
                    <span>Completar</span>
                  </button>
                  {autoCompleteTooltipOpen && (
                    <div
                      role="tooltip"
                      data-testid="sync-autocomplete-tooltip"
                      className="pointer-events-none absolute bottom-[calc(100%+8px)] right-0 z-50 w-64 max-w-[calc(100vw-24px)] rounded-xl bg-[#1d1d1d]/98 px-2.5 py-2 text-[10.5px] leading-snug text-amber-200 shadow-2xl ring-1 ring-amber-400/40 backdrop-blur-xs"
                    >
                      {AUTO_COMPLETE_WARNING}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  title="Regravar pontos a partir da posição atual do áudio"
                  onClick={() => {
                    punchInSyncFrom(audioRuntime.currentTimeMs);
                    setSyncMode('recording');
                    audioController?.play();
                    showToast('Punch-in ativo: clique nos compassos ou marque com "."!');
                  }}
                  className="rounded-md bg-[#3a3a3a] px-2 py-0.5 text-amber-300 hover:bg-white/15 cursor-pointer"
                >
                  Punch-in
                </button>
                <button
                  type="button"
                  title="Limpar pontos de sincronia"
                  onClick={clearSyncMap}
                  className="rounded-md bg-[#3a3a3a] p-1 text-neutral-400 hover:text-rose-300 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Shared hidden local-audio file input (used by both desktop inline button and mobile source popover) */}
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={handleLocalFile}
      />

      {/* Main Player Row: Compact 1-row bar on portrait phones (<sm); full URL + Transport + Sync on tablets/desktop (sm:+) */}
      <div className="flex flex-nowrap sm:flex-wrap items-center justify-between gap-1 sm:gap-2">
        {/* Left (tablet/desktop/landscape): Compact YouTube/Spotify URL input + Local Audio button */}
        <div className="hidden sm:flex items-center gap-1.5 min-w-[230px] flex-1 max-w-[360px]">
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
              onClick={() => void handleLoadUrl()}
              className="absolute right-1 top-1/2 -translate-y-1/2 rounded-lg bg-[#3c3c3c] px-2 py-0.5 text-[10.5px] font-medium text-neutral-200 hover:bg-amber-400 hover:text-neutral-950 transition"
            >
              Abrir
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

          {song.audio?.sourceType === 'local' && !audioRuntime.error && (
            <span
              title={`Áudio local salvo e vinculado: ${song.audio.localFileName ?? ''}`}
              className="shrink-0 rounded-lg bg-emerald-500/20 px-2 py-1 text-[10px] font-semibold text-emerald-300"
            >
              Áudio Local
            </span>
          )}
          {isCachedDriveMp3 && !audioRuntime.error && (
            <span
              data-testid="yt-cached-badge"
              title="Áudio MP3 salvo em cache local/Google Drive (funciona offline e com transposição)"
              className="shrink-0 rounded-lg bg-emerald-500/20 px-2 py-1 text-[10px] font-semibold text-emerald-300"
            >
              MP3 Cache
            </span>
          )}
          {isYouTubeIframe && !audioRuntime.error && (
            <span
              data-testid="yt-iframe-badge"
              title="Áudio via YouTube IFrame (menor qualidade para abrir rápido · sem transposição de áudio)"
              className="shrink-0 rounded-lg bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-300 ring-1 ring-amber-400/30"
            >
              YouTube
            </span>
          )}
        </div>

        {/* Center Transport Controls: Restart + Play/Pause always visible; -2s & Loop inline on sm:+ (inside mobile "⋯" popover on <sm) */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <button
            type="button"
            title="Voltar 2s e tocar (Shift + Espaço)"
            onClick={() => {
              audioController?.rewindMs(2000);
              audioController?.play();
            }}
            className="hidden sm:flex h-8 items-center gap-1 rounded-xl bg-[#2a2a2a] px-2 text-[11px] font-medium text-neutral-300 hover:bg-[#444444] hover:text-white transition"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>-2s</span>
          </button>

          <button
            type="button"
            title="Loop A–B (Atalhos: [ A, ] B, \ Limpar)"
            onClick={handleToggleLoop}
            className={`hidden sm:flex h-9 w-9 items-center justify-center rounded-xl transition ${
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
            className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-xl bg-[#2a2a2a] text-neutral-200 hover:bg-[#444444] hover:text-white active:scale-95 transition"
          >
            <SkipBack className="h-3.5 w-3.5 sm:h-4 sm:w-4 fill-current" />
          </button>

          <button
            type="button"
            data-testid="transport-play-pause-btn"
            title={audioRuntime.isPlaying ? 'Pausar (Espaço)' : 'Tocar (Espaço)'}
            aria-label={audioRuntime.isPlaying ? 'Pausar' : 'Tocar'}
            onClick={() => audioController?.togglePlayPause()}
            className={`flex h-8 w-10 sm:h-9 sm:w-11 items-center justify-center rounded-xl active:scale-95 transition ${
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

        {/* Right: Volume + Sync controls + compact mobile Source/More/Collapse popovers (<sm) or desktop Speed/Rewind (sm:+) */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <VolumePopoverButton
            audioController={audioController}
            testIdPrefix="player"
            size="compact"
            open={volumePopoverOpen}
            onOpenChange={(next) => {
              if (next) {
                setSpeedPopoverOpen(false);
                setSourcePopoverOpen(false);
                setMorePopoverOpen(false);
              }
              setVolumePopoverOpen(next);
            }}
          />

          <div ref={speedPopoverRef} className="hidden sm:block lg:relative">
            <button
              type="button"
              title="Velocidade de reprodução (0.25x – 2x · Ctrl + [ / ])"
              aria-label="Velocidade de reprodução"
              aria-expanded={speedPopoverOpen}
              onClick={() => {
                setVolumePopoverOpen(false);
                setSpeedPopoverOpen((open) => !open);
              }}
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
                ref={speedPopoverPanelRef}
                role="dialog"
                aria-label="Controle de velocidade"
                data-testid="player-speed-popover"
                className="absolute bottom-[calc(100%+10px)] inset-x-2 mx-auto lg:inset-x-auto lg:right-0 lg:mx-0 z-50 w-[232px] max-w-[calc(100vw-24px)] rounded-xl bg-[#252525] p-3 text-neutral-100 shadow-2xl ring-1 ring-white/15"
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

                {/* Fine 0.05x step slider (0.25x -> 2x) with -0.05x / +0.05x nudge buttons */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Diminuir velocidade em 0.05x"
                    title="-0.05x"
                    disabled={audioRuntime.playbackRate <= 0.25}
                    onClick={() => handleSetSpeed(audioRuntime.playbackRate - SPEED_STEP)}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#323232] text-neutral-200 hover:bg-white/15 disabled:opacity-35 transition cursor-pointer"
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                  <div className="flex-1 min-w-0">
                    <AppSlider
                      min={0.25}
                      max={2}
                      step={SPEED_STEP}
                      value={snapPlaybackRate(audioRuntime.playbackRate)}
                      ariaLabel="Slider de velocidade"
                      onChange={(val) => handleSetSpeed(val)}
                      className="w-full"
                    />
                  </div>
                  <button
                    type="button"
                    aria-label="Aumentar velocidade em 0.05x"
                    title="+0.05x"
                    disabled={audioRuntime.playbackRate >= 2}
                    onClick={() => handleSetSpeed(audioRuntime.playbackRate + SPEED_STEP)}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#323232] text-neutral-200 hover:bg-white/15 disabled:opacity-35 transition cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </div>

                {/* Visual quick-jump reference marks aligned to slider track */}
                <div className="mt-1.5 px-[36px]">
                  <div className="relative h-6 w-full">
                    {SPEED_MARKS.map((step) => {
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
            className={`flex h-8 items-center gap-1 sm:gap-1.5 rounded-xl px-2 sm:px-3 text-[11px] sm:text-xs font-semibold transition ${
              syncMode === 'recording'
                ? 'bg-rose-500 text-white shadow-lg shadow-rose-500/30'
                : 'bg-[#2a2a2a] text-neutral-100 hover:bg-[#444444]'
            }`}
          >
            <Radio className="h-3.5 w-3.5 shrink-0" />
            <span className="min-[395px]:hidden">
              {syncMode === 'recording' ? 'Parar' : 'Sincr.'}
            </span>
            <span className="hidden min-[395px]:inline">
              {syncMode === 'recording' ? 'Parar (.)' : 'Sincroniza'}
            </span>
          </button>

          <button
            type="button"
            title="Ativar/Desativar acompanhamento automático da cifra pelo áudio"
            aria-label="Acompanhamento automático da cifra"
            onClick={handleToggleSyncActive}
            className={`flex h-8 w-8 sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:px-2.5 text-xs font-semibold transition ${
              syncMode === 'active'
                ? 'bg-emerald-500 text-neutral-950'
                : 'bg-[#2a2a2a] text-neutral-300 hover:bg-[#444444]'
            }`}
          >
            <Activity className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden sm:inline">Sync</span>
          </button>

          {/* Mobile-only (<sm): Compact Audio Source (Link / Local File) popover trigger */}
          <div ref={sourcePopoverRef} className="sm:hidden">
            <button
              type="button"
              data-testid="player-mobile-source-btn"
              title="Vincular áudio (YouTube, Spotify ou MP3 local)"
              aria-label="Fonte de áudio (Link ou arquivo local)"
              aria-expanded={sourcePopoverOpen}
              onClick={() => {
                setVolumePopoverOpen(false);
                setMorePopoverOpen(false);
                setSourcePopoverOpen((v) => !v);
              }}
              className={`flex h-8 w-8 items-center justify-center rounded-xl transition ${
                sourcePopoverOpen
                  ? 'bg-amber-400 text-neutral-950'
                  : song.audio?.sourceType === 'local' || isCachedDriveMp3
                    ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/35'
                    : isYouTubeIframe
                      ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/35'
                      : 'bg-[#2a2a2a] text-neutral-200 hover:bg-[#444444]'
              }`}
            >
              <Link2 className="h-3.5 w-3.5" />
            </button>

            {sourcePopoverOpen && (
              <div
                ref={sourcePopoverPanelRef}
                role="dialog"
                aria-label="Fonte de áudio"
                data-testid="player-source-popover"
                className="absolute bottom-[calc(100%+10px)] inset-x-2 z-50 mx-auto max-w-[340px] rounded-xl bg-[#252525] p-3 text-neutral-100 shadow-2xl ring-1 ring-white/15 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                    Fonte de áudio
                  </span>
                  {song.audio?.sourceType === 'local' && !audioRuntime.error && (
                    <span className="rounded-md bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                      Áudio Local
                    </span>
                  )}
                  {isCachedDriveMp3 && !audioRuntime.error && (
                    <span className="rounded-md bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                      MP3 Cache
                    </span>
                  )}
                  {isYouTubeIframe && !audioRuntime.error && (
                    <span
                      data-testid="yt-iframe-badge-mobile"
                      className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300 ring-1 ring-amber-400/30"
                    >
                      YouTube
                    </span>
                  )}
                </div>

                <div className="relative">
                  <Link2 className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
                  <input
                    type="text"
                    aria-label="Link YouTube ou Spotify"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleLoadUrl();
                        setSourcePopoverOpen(false);
                      }
                    }}
                    placeholder="Colar link YouTube ou Spotify..."
                    className="w-full rounded-xl bg-[#1c1c1c] py-2 pl-8 pr-14 text-xs text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/10 focus:ring-amber-400/60"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      void handleLoadUrl();
                      setSourcePopoverOpen(false);
                    }}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg bg-amber-400 px-2.5 py-1 text-[11px] font-semibold text-neutral-950 active:bg-amber-300 transition"
                  >
                    Abrir
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setSourcePopoverOpen(false);
                    fileInputRef.current?.click();
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#323232] py-2 text-xs font-medium text-neutral-100 ring-1 ring-white/10 active:bg-[#444444] transition"
                >
                  <FolderOpen className="h-4 w-4 text-amber-300" />
                  <span>Abrir arquivo de áudio local (MP3, WAV...)</span>
                </button>
              </div>
            )}
          </div>

          {/* Mobile-only (<sm): Compact More Study Controls (Speed, -2s, Loop A-B, -0.7s) popover */}
          <div ref={morePopoverRef} className="sm:hidden">
            <button
              type="button"
              data-testid="player-mobile-more-btn"
              title="Mais controles (Velocidade, -2s, Loop A–B, -0.7s)"
              aria-label="Mais controles de áudio"
              aria-expanded={morePopoverOpen}
              onClick={() => {
                setVolumePopoverOpen(false);
                setSourcePopoverOpen(false);
                setMorePopoverOpen((v) => !v);
              }}
              className={`flex h-8 min-w-[32px] items-center justify-center rounded-xl px-1.5 text-[10.5px] font-semibold transition ${
                morePopoverOpen
                  ? 'bg-amber-400 text-neutral-950'
                  : audioRuntime.playbackRate !== 1 || audioRuntime.loopA !== null
                    ? 'bg-amber-400/20 text-amber-300 ring-1 ring-amber-400/45'
                    : 'bg-[#2a2a2a] text-neutral-200 hover:bg-[#444444]'
              }`}
            >
              {audioRuntime.playbackRate !== 1 ? (
                formatRate(audioRuntime.playbackRate)
              ) : (
                <MoreHorizontal className="h-4 w-4" />
              )}
            </button>

            {morePopoverOpen && (
              <div
                ref={morePopoverPanelRef}
                role="dialog"
                aria-label="Controles de estudo do áudio"
                data-testid="player-more-popover"
                className="absolute bottom-[calc(100%+10px)] inset-x-2 z-50 mx-auto max-w-[280px] rounded-xl bg-[#252525] p-3 text-neutral-100 shadow-2xl ring-1 ring-white/15 space-y-3"
              >
                {/* Speed slider */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-medium text-neutral-400">Velocidade</span>
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-xs font-bold text-amber-300">
                        {formatRate(audioRuntime.playbackRate)}
                      </span>
                      {audioRuntime.playbackRate !== 1 && (
                        <button
                          type="button"
                          onClick={() => handleSetSpeed(1)}
                          className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-neutral-200 active:bg-amber-400 active:text-neutral-950 transition"
                        >
                          1x
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Diminuir velocidade em 0.05x"
                      disabled={audioRuntime.playbackRate <= 0.25}
                      onClick={() => handleSetSpeed(audioRuntime.playbackRate - SPEED_STEP)}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#323232] text-neutral-200 active:bg-white/20 disabled:opacity-35 transition"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <div className="flex-1 min-w-0">
                      <AppSlider
                        min={0.25}
                        max={2}
                        step={SPEED_STEP}
                        value={snapPlaybackRate(audioRuntime.playbackRate)}
                        ariaLabel="Slider de velocidade mobile"
                        onChange={(val) => handleSetSpeed(val)}
                        className="w-full"
                      />
                    </div>
                    <button
                      type="button"
                      aria-label="Aumentar velocidade em 0.05x"
                      disabled={audioRuntime.playbackRate >= 2}
                      onClick={() => handleSetSpeed(audioRuntime.playbackRate + SPEED_STEP)}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#323232] text-neutral-200 active:bg-white/20 disabled:opacity-35 transition"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="mt-1 flex justify-between text-[9.5px] font-mono text-neutral-400">
                    <span>0.25x</span>
                    <span>1x</span>
                    <span>2x</span>
                  </div>
                </div>

                {/* Secondary study buttons: -2s, Loop A-B, Auto-rewind -0.7s */}
                <div className="grid grid-cols-3 gap-1.5 border-t border-white/10 pt-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      audioController?.rewindMs(2000);
                      audioController?.play();
                    }}
                    className="flex h-9 items-center justify-center gap-1 rounded-xl bg-[#323232] text-xs font-medium text-neutral-200 active:bg-[#444444] transition"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>-2s</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleLoop}
                    className={`flex h-9 items-center justify-center gap-1 rounded-xl text-xs font-medium transition ${
                      audioRuntime.loopA !== null
                        ? 'bg-amber-400 text-neutral-950 font-semibold'
                        : 'bg-[#323232] text-neutral-200 active:bg-[#444444]'
                    }`}
                  >
                    <Repeat className="h-3.5 w-3.5" />
                    <span>Loop</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleAutoRewind}
                    className={`flex h-9 items-center justify-center rounded-xl text-xs font-medium transition ${
                      audioRuntime.autoRewindOnResume
                        ? 'bg-amber-500/25 text-amber-300 ring-1 ring-amber-400/45'
                        : 'bg-[#323232] text-neutral-300 active:bg-[#444444]'
                    }`}
                  >
                    -0.7s
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Mobile-only (<sm): Inline collapse chevron (eliminates extra external collapse bar!) */}
          {onCollapseMobile && (
            <button
              type="button"
              data-testid="player-mobile-collapse-btn"
              title="Recolher Áudio & Sincronia"
              aria-label="Recolher áudio"
              onClick={onCollapseMobile}
              className="sm:hidden flex h-8 w-7 items-center justify-center rounded-xl bg-[#272727] text-neutral-400 hover:bg-[#3e3e3e] hover:text-neutral-100 active:scale-95 transition"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Error message if any (with 1-click local file fallback when YouTube embed is blocked) */}
      {audioRuntime.error && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-rose-300">
          <span>{audioRuntime.error}</span>
          {(isYouTubeIframe || /youtube|incorporada/i.test(audioRuntime.error)) && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-md bg-white/10 px-2 py-0.5 text-[10.5px] font-semibold text-neutral-100 hover:bg-amber-400 hover:text-neutral-950 transition cursor-pointer"
            >
              Abrir arquivo local
            </button>
          )}
        </div>
      )}

      {/* Wide Bottom Timeline Scrubber with Click+Drag, Beat Tick Marks & Loop A-B */}
      <div className="mt-1.5 sm:mt-2.5 flex items-center gap-2 sm:gap-3">
        <span className="w-9 sm:w-10 text-right font-mono text-[11px] text-neutral-400">
          {formatTime(displayedTimeMs)}
        </span>

        <div
          ref={timelineRef}
          onPointerDown={handleTimelinePointerDown}
          onPointerMove={handleTimelinePointerMove}
          onPointerUp={handleTimelinePointerUp}
          onPointerCancel={handleTimelinePointerUp}
          className="relative flex h-7 sm:h-6 [@media(hover:none)]:sm:h-9 flex-1 cursor-pointer items-center select-none touch-none"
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

          {/* Recorded Beat Sync Tick Marks (regular amber ticks + blue interactive form-section ticks with hover popover) */}
          {regularTimelineMarkers.length > 0 && duration > 1 && (
            <div className="pointer-events-none absolute inset-0">
              {regularTimelineMarkers.map((m) => (
                <div
                  key={`beat_${m.tapIndex}`}
                  className="absolute top-1 bottom-1 w-[1.5px] bg-amber-400/75"
                  style={{ left: `${Math.min(100, (m.timeMs / duration) * 100)}%` }}
                />
              ))}
            </div>
          )}

          {formTimelineMarkers.length > 0 && duration > 1 && (
            <div className="pointer-events-none absolute inset-0 z-10">
              {formTimelineMarkers.map((m) => {
                const key = `${m.tapIndex}_${m.measureIndex}`;
                const leftPct = Math.min(100, Math.max(0, (m.timeMs / duration) * 100));
                const isHovered = hoveredFormMarkerKey === key;
                return (
                  <div
                    key={`form_${key}`}
                    data-testid={`sync-form-tick-${m.measureIndex}-${m.occurrence ?? 1}`}
                    data-form-badge={m.formBadge}
                    style={{ left: `${leftPct}%` }}
                    onMouseEnter={() => setHoveredFormMarkerKey(key)}
                    onMouseLeave={() =>
                      setHoveredFormMarkerKey((prev) => (prev === key ? null : prev))
                    }
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      audioController?.seekToMs(m.timeMs + 12);
                    }}
                    className="pointer-events-auto absolute top-0 bottom-0 flex w-3 -translate-x-1/2 cursor-pointer items-center justify-center"
                  >
                    <div
                      className={`h-4 w-[2.5px] rounded-full transition-all ${
                        isHovered
                          ? 'h-5 w-[3px] bg-sky-300 shadow-[0_0_8px_rgba(56,189,248,0.9)]'
                          : 'bg-sky-400 shadow-[0_0_4px_rgba(56,189,248,0.5)]'
                      }`}
                    />
                    {isHovered && (
                      <div
                        role="tooltip"
                        data-testid={`sync-form-popover-${m.measureIndex}-${m.occurrence ?? 1}`}
                        className="pointer-events-none absolute bottom-[calc(100%+6px)] left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1c1c1c]/95 px-2 py-1 text-[11px] font-semibold text-neutral-100 shadow-2xl ring-1 ring-sky-400/55 backdrop-blur-xs"
                      >
                        <span className="inline-flex min-w-[18px] items-center justify-center rounded bg-sky-500/25 px-1 py-0.2 font-bold text-sky-300 ring-1 ring-sky-400/40">
                          {m.formBadge}
                        </span>
                        {m.formTitle && m.formTitle !== m.formBadge && (
                          <span className="text-neutral-200">{m.formTitle}</span>
                        )}
                        {m.totalOccurrences && m.totalOccurrences > 1 && m.occurrence && (
                          <span className="text-[9.5px] font-normal text-neutral-400">
                            ({m.occurrence}ª)
                          </span>
                        )}
                        <span className="font-mono text-[10px] font-normal text-neutral-400">
                          {formatTime(m.timeMs)}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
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
      {/* Fullscreen Touchscreen TAP Overlay while "Sincroniza" recording is active on mobile/touch */}
      {syncMode === 'recording' && isMobileOrTouch && (
        <div
          data-testid="touch-tap-overlay"
          data-fullscreen-tap="true"
          role="dialog"
          aria-label="Gravação de batidas por toque"
          className="fixed inset-0 z-50 flex flex-col gap-3 bg-[#151515]/98 p-3 safe-area-screen backdrop-blur-md select-none"
        >
          {/* Compact top control bar outside the TAP zone */}
          <div className="flex flex-col gap-2 rounded-2xl bg-[#242424] p-2.5 ring-1 ring-white/10 shadow-lg">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-rose-500 animate-ping" />
                <span className="truncate text-xs font-bold uppercase tracking-wide text-rose-300">
                  Gravando batidas
                </span>
              </div>
              <span className="shrink-0 rounded-lg bg-white/10 px-2 py-0.5 font-mono text-xs font-semibold text-neutral-100">
                {tapCount} {tapCount === 1 ? 'ponto' : 'pontos'}
                {bpm ? ` · ~${bpm} BPM` : ''}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                data-testid="touch-tap-play-pause-btn"
                aria-label={audioRuntime.isPlaying ? 'Pausar áudio' : 'Tocar áudio'}
                onClick={() => audioController?.togglePlayPause()}
                className={`flex min-h-[44px] items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold transition touch-manipulation ${
                  audioRuntime.isPlaying
                    ? 'bg-amber-400 text-neutral-950'
                    : 'bg-[#363636] text-neutral-100 active:bg-[#484848]'
                }`}
              >
                {audioRuntime.isPlaying ? (
                  <>
                    <Pause className="h-4 w-4 fill-current" />
                    <span>Pausar</span>
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4 fill-current" />
                    <span>Tocar</span>
                  </>
                )}
              </button>

              <button
                type="button"
                data-testid="touch-tap-mode-btn"
                onClick={() =>
                  setSyncTapMode(syncTapMode === 'per-beat' ? 'per-bar' : 'per-beat')
                }
                className="flex min-h-[44px] items-center rounded-xl bg-[#343434] px-3 text-xs font-medium text-neutral-200 active:bg-white/20 transition touch-manipulation"
              >
                {syncTapMode === 'per-beat' ? 'Por tempo' : 'Cabeça'}
              </button>

              <div className="flex items-center gap-1.5 ml-auto">
                <button
                  type="button"
                  data-testid="touch-tap-undo-btn"
                  title="Desfazer último tap"
                  disabled={tapCount === 0}
                  onClick={undoSyncTap}
                  className="flex min-h-[44px] items-center rounded-xl bg-[#343434] px-3 text-xs font-semibold text-neutral-200 active:bg-white/20 disabled:opacity-35 transition touch-manipulation"
                >
                  Desfazer
                </button>
                <button
                  type="button"
                  data-testid="touch-tap-stop-btn"
                  onClick={handleToggleSyncRecord}
                  className="flex min-h-[44px] items-center rounded-xl bg-amber-400 px-4 text-xs font-bold text-neutral-950 active:bg-amber-300 transition touch-manipulation"
                >
                  Parar
                </button>
              </div>
            </div>
          </div>

          {/* Giant fullscreen TAP target */}
          <button
            type="button"
            data-testid="touch-tap-btn"
            data-pulsing={tapPulse ? 'true' : 'false'}
            aria-label="Marcar tempo (Tap)"
            onPointerDown={triggerSyncTap}
            className={`flex flex-1 w-full flex-col items-center justify-center gap-3 rounded-3xl border-2 text-white shadow-2xl transition-all duration-100 select-none touch-manipulation cursor-pointer ${
              tapPulse
                ? 'border-white/80 bg-rose-400 scale-[0.985] shadow-rose-400/50'
                : 'border-rose-300/35 bg-rose-600/95 active:scale-[0.985] active:bg-rose-400 shadow-rose-600/35'
            }`}
          >
            <span className="text-6xl font-black tracking-widest drop-shadow">TAP</span>
            <span className="text-base font-semibold text-rose-100">
              {syncTapMode === 'per-beat'
                ? 'Toque aqui a cada tempo'
                : 'Toque aqui na cabeça do compasso'}
            </span>
            <span className="rounded-full bg-black/25 px-4 py-1 font-mono text-sm font-bold text-white/95">
              {tapCount > 0
                ? `${tapCount} ${tapCount === 1 ? 'batida' : 'batidas'}${bpm ? ` · ~${bpm} BPM` : ''}`
                : 'Toque em qualquer lugar desta área'}
            </span>
          </button>
        </div>
      )}
    </footer>
  );
};
