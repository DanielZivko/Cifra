import React, { useMemo, useState } from 'react';
import { Pause, Play, SkipBack } from 'lucide-react';
import { useCifraStore } from '../../store/useCifraStore';
import type { CifraAudioController } from '../../audio/audioController';
import { AppSlider } from './CustomControls';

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
 * - Unified Play / Pause toggle
 * - Progress slider with time display
 * - Automatically plays with pitch transposed to match the live Stage key!
 */
export const StageMiniPlayer: React.FC<StageMiniPlayerProps> = ({ audioController }) => {
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const audioRuntime = useCifraStore((s) => s.audioRuntime);
  const stageTransposeSemitones = useCifraStore((s) => s.stageTransposeSemitones);

  const [scrubMs, setScrubMs] = useState<number | null>(null);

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
  const canControl = Boolean(audioController && hasAudioLinked);

  const handleRestart = () => {
    if (!canControl || !audioController) return;
    setScrubMs(null);
    audioController.seekToMs(0);
  };

  const handleTogglePlayPause = () => {
    if (!canControl || !audioController) return;
    audioController.togglePlayPause();
  };

  const handleSliderChange = (nextMs: number) => {
    if (!canControl || !audioController) return;
    setScrubMs(nextMs);
    audioController.seekToMs(nextMs);
    // Clear scrub override immediately after seeking so live playback updates stay smooth
    setScrubMs(null);
  };

  const pitchBadge =
    hasAudioLinked && stageTransposeSemitones !== 0
      ? `${stageTransposeSemitones > 0 ? '+' : ''}${stageTransposeSemitones} st`
      : null;

  return (
    <footer
      data-testid="stage-mini-player"
      aria-label="Player reduzido do modo visualização"
      className="shrink-0 mx-auto w-full max-w-[920px] rounded-2xl bg-[#2f2f2f]/95 px-3 sm:px-4 py-1.5 sm:py-2 text-neutral-100 shadow-2xl ring-1 ring-white/10 backdrop-blur"
    >
      <div className="flex items-center gap-2.5 sm:gap-3">
        {/* Restart button on the left of Play/Pause */}
        <button
          type="button"
          disabled={!canControl}
          onClick={handleRestart}
          title="Voltar ao começo"
          aria-label="Voltar ao começo"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#232323] text-neutral-200 hover:bg-[#424242] disabled:opacity-35 transition cursor-pointer disabled:cursor-not-allowed"
        >
          <SkipBack className="h-3.5 w-3.5" />
        </button>

        {/* Unified Play / Pause button */}
        <button
          type="button"
          disabled={!canControl}
          onClick={handleTogglePlayPause}
          title={audioRuntime.isPlaying ? 'Pausar (Espaço)' : 'Tocar (Espaço)'}
          aria-label={audioRuntime.isPlaying ? 'Pausar áudio' : 'Tocar áudio'}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-35 ${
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

        {/* Elapsed time */}
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-neutral-300 w-[36px] text-right">
          {formatTime(currentMs)}
        </span>

        {/* Progress Slider */}
        <div className="flex-1 min-w-0">
          <AppSlider
            ariaLabel="Progresso do áudio"
            min={0}
            max={Math.max(1000, durationMs)}
            step={100}
            value={Math.min(Math.max(1000, durationMs), currentMs)}
            disabled={!canControl || durationMs <= 0}
            onChange={handleSliderChange}
          />
        </div>

        {/* Duration / Status */}
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-neutral-400 min-w-[36px]">
          {hasAudioLinked ? formatTime(durationMs) : '--:--'}
        </span>

        {pitchBadge && (
          <span
            data-testid="stage-audio-pitch-badge"
            title={`Áudio transposto automaticamente em ${pitchBadge} para acompanhar a cifra`}
            className="shrink-0 rounded-md bg-amber-400/15 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-amber-300 ring-1 ring-amber-400/30"
          >
            {pitchBadge}
          </span>
        )}
      </div>
    </footer>
  );
};
