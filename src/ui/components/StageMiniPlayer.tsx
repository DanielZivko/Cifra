import React, { useEffect, useMemo, useState } from 'react';
import { ChevronsRight, Pause, Play, SkipBack } from 'lucide-react';
import { useCifraStore } from '../../store/useCifraStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import type { CifraAudioController } from '../../audio/audioController';
import { AppSlider } from './CustomControls';
import { VolumePopoverButton } from './VolumePopoverButton';

interface StageMiniPlayerProps {
  audioController: CifraAudioController | null;
}

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Compact bottom player exclusively for Read-Only Visualization / Stage Mode:
 * - Restart from beginning (left of play/pause)
 * - Unified Audio Play / Pause toggle (plays audio with pitch transposed to live Stage key)
 * - In "Em linha" mode: dedicated Auto-Scroll button (scrolls by BPM / Adaptive without playing audio!)
 * - Progress slider with time display (or virtual teleprompter timeline when Auto-Scroll / no audio)
 */
export const StageMiniPlayer: React.FC<StageMiniPlayerProps> = ({ audioController }) => {
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const audioRuntime = useCifraStore((s) => s.audioRuntime);
  const stageTransposeSemitones = useCifraStore((s) => s.stageTransposeSemitones);
  const stageAutoScrollActive = useCifraStore((s) => s.stageAutoScrollActive);
  const stageAutoScrollBeat = useCifraStore((s) => s.stageAutoScrollBeat);
  const stageAutoScrollTotalBeats = useCifraStore((s) => s.stageAutoScrollTotalBeats);
  const stageAutoScrollEffectiveBpm = useCifraStore((s) => s.stageAutoScrollEffectiveBpm);
  const stageAutoScrollCountInBeat = useCifraStore((s) => s.stageAutoScrollCountInBeat);
  const stageAutoScrollCountInBar = useCifraStore((s) => s.stageAutoScrollCountInBar);
  const stageAutoScrollCountInTotalBars = useCifraStore((s) => s.stageAutoScrollCountInTotalBars);
  const setStageAutoScrollActive = useCifraStore((s) => s.setStageAutoScrollActive);
  const seekStageAutoScrollBeat = useCifraStore((s) => s.seekStageAutoScrollBeat);

  const stagePageLayout = useSettingsStore((s) => s.stagePageLayout);
  const stageLineScrollMode = useSettingsStore((s) => s.stageLineScrollMode);
  const isLineMode = stagePageLayout === 'line';

  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [lastTransport, setLastTransport] = useState<'audio' | 'autoscroll'>('audio');

  useEffect(() => {
    setLastTransport('audio');
  }, [activeSongId]);

  useEffect(() => {
    if (stageAutoScrollActive) {
      setLastTransport('autoscroll');
    }
  }, [stageAutoScrollActive]);

  useEffect(() => {
    if (audioRuntime.isPlaying) {
      setLastTransport('audio');
    }
  }, [audioRuntime.isPlaying]);

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );

  const hasAudioLinked = Boolean(
    song.audio &&
      (song.audio.localFileName ||
        song.audio.localAudioId ||
        song.audio.driveAudioFileId ||
        song.audio.videoId ||
        song.audio.resolvedYoutubeId ||
        song.audio.url),
  );

  const durationMs = Math.max(0, audioRuntime.durationMs || 0);
  const currentMs = scrubMs ?? Math.max(0, audioRuntime.currentTimeMs || 0);
  const canControlAudio = Boolean(audioController && hasAudioLinked);

  // Use virtual teleprompter timeline in "Em linha" when Auto-Scroll is active, paused mid-scroll, or when no audio is linked
  const useVirtualTimeline =
    isLineMode &&
    (stageAutoScrollActive ||
      !hasAudioLinked ||
      (!audioRuntime.isPlaying &&
        (lastTransport === 'autoscroll' || (stageAutoScrollBeat > 0.001 && currentMs === 0))));
  const safeTotalBeats = Math.max(1, stageAutoScrollTotalBeats);
  const safeBpm = Math.max(30, stageAutoScrollEffectiveBpm || 100);
  const virtualCurrentMs = (stageAutoScrollBeat / safeBpm) * 60000;
  const virtualDurationMs = (safeTotalBeats / safeBpm) * 60000;
  const canRestart = canControlAudio || isLineMode;

  const handleRestart = () => {
    if (!canRestart) return;
    setScrubMs(null);
    if (useVirtualTimeline) {
      seekStageAutoScrollBeat(0);
      return;
    }
    if (canControlAudio && audioController) {
      audioController.seekToMs(0);
    }
    if (isLineMode) {
      seekStageAutoScrollBeat(0);
    }
  };

  const handleToggleAudioPlayPause = () => {
    if (!canControlAudio || !audioController) return;
    if (stageAutoScrollActive) {
      setStageAutoScrollActive(false);
    }
    audioController.togglePlayPause();
  };

  const handleToggleAutoScroll = () => {
    if (!isLineMode) return;
    if (!stageAutoScrollActive) {
      // Dedicated Auto-Scroll button NEVER plays audio
      if (audioRuntime.isPlaying && audioController) {
        audioController.pause();
      }
      setStageAutoScrollActive(true);
    } else {
      setStageAutoScrollActive(false);
    }
  };

  const handleAudioSliderChange = (nextMs: number) => {
    if (!canControlAudio || !audioController) return;
    setScrubMs(nextMs);
    audioController.seekToMs(nextMs);
    setScrubMs(null);
  };

  const handleVirtualSliderChange = (nextBeatTenths: number) => {
    seekStageAutoScrollBeat(nextBeatTenths / 10);
  };

  const isYouTubeAudio = audioRuntime.backend === 'youtube';

  const pitchBadge =
    !useVirtualTimeline && hasAudioLinked && !isYouTubeAudio && stageTransposeSemitones !== 0
      ? `${stageTransposeSemitones > 0 ? '+' : ''}${stageTransposeSemitones} st`
      : null;

  const ytStageBadge =
    !useVirtualTimeline && hasAudioLinked && isYouTubeAudio
      ? stageTransposeSemitones !== 0
        ? {
            testId: 'stage-yt-original-pitch-badge',
            label: 'YT · tom orig.',
            title:
              'Áudio via YouTube toca no tom original (a cifra foi transposta apenas visualmente)',
          }
        : {
            testId: 'stage-yt-badge',
            label: 'YouTube',
            title: 'Reproduzindo áudio via YouTube (tom original · sem transposição de áudio)',
          }
      : null;

  const autoScrollBpmBadge = isLineMode
    ? stageAutoScrollCountInBeat !== null
      ? stageAutoScrollCountInTotalBars > 1 && stageAutoScrollCountInBar !== null
        ? `Cont. ${stageAutoScrollCountInBar}/${stageAutoScrollCountInTotalBars} · ${stageAutoScrollCountInBeat}`
        : `Contagem ${stageAutoScrollCountInBeat}`
      : `${stageLineScrollMode === 'adaptive' ? '~' : ''}${Math.round(safeBpm)} BPM`
    : null;

  return (
    <footer
      data-testid="stage-mini-player"
      aria-label="Player reduzido do modo visualização"
      className="relative z-20 shrink-0 mx-auto w-full max-w-[920px] rounded-2xl bg-[#2f2f2f]/95 px-3 sm:px-4 py-1.5 sm:py-2 text-neutral-100 shadow-2xl ring-1 ring-white/10 backdrop-blur"
    >
      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-2 sm:gap-x-2.5 gap-y-1.5">
        {/* Transport controls (always comfortably spaced with >=40px touch targets on mobile) */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Restart button on the left of Play/Pause */}
          <button
            type="button"
            disabled={!canRestart}
            onClick={handleRestart}
            title="Voltar ao começo"
            aria-label="Voltar ao começo"
            className="flex h-8 w-8 [@media(hover:none)]:h-10 [@media(hover:none)]:w-10 shrink-0 items-center justify-center rounded-xl bg-[#232323] text-neutral-200 hover:bg-[#424242] disabled:opacity-35 transition cursor-pointer disabled:cursor-not-allowed"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>

          {/* Audio Play / Pause button (disabled when song has no audio linked) */}
          <button
            type="button"
            data-testid="stage-audio-play-btn"
            disabled={!canControlAudio}
            onClick={handleToggleAudioPlayPause}
            title={
              !hasAudioLinked
                ? 'Esta música não possui áudio vinculado'
                : audioRuntime.isPlaying
                  ? 'Pausar áudio (Espaço)'
                  : 'Tocar áudio (Espaço)'
            }
            aria-label={audioRuntime.isPlaying ? 'Pausar áudio' : 'Tocar áudio'}
            className={`flex h-8 w-8 [@media(hover:none)]:h-10 [@media(hover:none)]:w-10 shrink-0 items-center justify-center rounded-xl transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-35 ${
              audioRuntime.isPlaying
                ? 'bg-amber-400 text-neutral-950 hover:bg-amber-300 shadow-sm'
                : 'bg-[#232323] text-amber-300 hover:bg-[#424242]'
            }`}
          >
            {audioRuntime.isPlaying ? (
              <Pause className="h-4 w-4 fill-current" />
            ) : (
              <Play className="h-4 w-4 fill-current ml-0.5" />
            )}
          </button>

          {/* Dedicated Auto-Scroll button (always enabled in "Em linha" mode; never plays audio!) */}
          {isLineMode && (
            <button
              type="button"
              data-testid="stage-autoscroll-btn"
              aria-pressed={stageAutoScrollActive}
              aria-label={
                stageAutoScrollActive
                  ? 'Pausar auto-scroll sem áudio'
                  : 'Iniciar auto-scroll sem áudio'
              }
              title={
                stageAutoScrollActive
                  ? 'Pausar Auto-Scroll (sem áudio)'
                  : `Iniciar Auto-Scroll sem áudio (${
                      stageLineScrollMode === 'adaptive' ? 'Adaptativo' : 'Por BPM'
                    })`
              }
              onClick={handleToggleAutoScroll}
              className={`flex h-8 [@media(hover:none)]:h-10 shrink-0 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold transition cursor-pointer ${
                stageAutoScrollActive
                  ? 'bg-emerald-400 text-neutral-950 hover:bg-emerald-300 shadow-sm'
                  : 'bg-[#232323] text-emerald-300 ring-1 ring-emerald-400/35 hover:bg-[#383838]'
              }`}
            >
              {stageAutoScrollActive ? (
                <Pause className="h-3.5 w-3.5 fill-current shrink-0" />
              ) : (
                <ChevronsRight className="h-4 w-4 shrink-0" />
              )}
              <span className="sm:hidden">Auto</span>
              <span className="hidden sm:inline">Auto-scroll</span>
            </button>
          )}
        </div>

        {/* Right controls: Badges + Volume popover button (Row 1 right in Em linha on <sm; right end on all other modes/sizes) */}
        <div
          className={`flex items-center gap-1.5 shrink-0 ${
            isLineMode ? 'sm:order-last' : 'order-last'
          }`}
        >
          {useVirtualTimeline && autoScrollBpmBadge && (
            <span
              data-testid="stage-autoscroll-bpm-badge"
              title={
                stageLineScrollMode === 'adaptive'
                  ? 'Velocidade adaptativa (calculada pelos últimos 4 arrastes)'
                  : 'Velocidade baseada no BPM da música'
              }
              className="shrink-0 rounded-md bg-emerald-400/15 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-300 ring-1 ring-emerald-400/30 tabular-nums whitespace-nowrap"
            >
              {autoScrollBpmBadge}
            </span>
          )}

          {pitchBadge && (
            <span
              data-testid="stage-audio-pitch-badge"
              title={`Áudio transposto automaticamente em ${pitchBadge} para acompanhar a cifra`}
              className="shrink-0 rounded-md bg-amber-400/15 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-amber-300 ring-1 ring-amber-400/30"
            >
              {pitchBadge}
            </span>
          )}

          {ytStageBadge && (
            <span
              data-testid={ytStageBadge.testId}
              title={ytStageBadge.title}
              className="shrink-0 rounded-md bg-white/8 px-1.5 py-0.5 text-[10px] font-medium text-neutral-300 ring-1 ring-white/15 whitespace-nowrap"
            >
              {ytStageBadge.label}
            </span>
          )}

          <VolumePopoverButton
            audioController={audioController}
            testIdPrefix="stage"
            size="stage"
          />
        </div>

        {/* Full-width progress bar row on narrow phones (<sm), inline flex-1 on tablets/desktop (sm:+) */}
        <div
          className={`flex items-center gap-2 min-w-0 ${
            isLineMode ? 'order-last w-full sm:order-none sm:w-auto sm:flex-1' : 'flex-1'
          }`}
        >
          {/* Elapsed time */}
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-neutral-300 w-[36px] text-right">
            {useVirtualTimeline ? formatTime(virtualCurrentMs) : formatTime(currentMs)}
          </span>

          {/* Progress Slider (Audio timeline or Virtual Teleprompter timeline) */}
          <div className="flex-1 min-w-0">
            {useVirtualTimeline ? (
              <AppSlider
                ariaLabel="Progresso do auto-scroll"
                min={0}
                max={Math.max(10, Math.round(safeTotalBeats * 10))}
                step={1}
                value={Math.min(
                  Math.max(10, Math.round(safeTotalBeats * 10)),
                  Math.round(stageAutoScrollBeat * 10),
                )}
                onChange={handleVirtualSliderChange}
              />
            ) : (
              <AppSlider
                ariaLabel="Progresso do áudio"
                min={0}
                max={Math.max(1000, durationMs)}
                step={100}
                value={Math.min(Math.max(1000, durationMs), currentMs)}
                disabled={!canControlAudio || durationMs <= 0}
                onChange={handleAudioSliderChange}
              />
            )}
          </div>

          {/* Duration / Status */}
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-neutral-400 min-w-[36px]">
            {useVirtualTimeline
              ? formatTime(virtualDurationMs)
              : hasAudioLinked
                ? formatTime(durationMs)
                : '--:--'}
          </span>
        </div>
      </div>

      {!useVirtualTimeline && audioRuntime.error && (
        <div
          data-testid="stage-audio-error"
          className="mt-1 truncate text-[11px] text-rose-300"
          title={audioRuntime.error}
        >
          {audioRuntime.error}
        </div>
      )}
    </footer>
  );
};
