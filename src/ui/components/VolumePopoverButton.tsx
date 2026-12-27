import React, { useEffect, useRef, useState } from 'react';
import { Volume1, Volume2, VolumeX } from 'lucide-react';
import type { CifraAudioController } from '../../audio/audioController';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useViewportClamp } from '../hooks/useViewportClamp';
import { AppSlider } from './CustomControls';

interface VolumePopoverButtonProps {
  audioController: CifraAudioController | null;
  /** Distinct test id prefix for Editor (`player`) vs Visualization (`stage`) */
  testIdPrefix: 'player' | 'stage';
  /** Button sizing profile matching PlayerDock (`compact`) vs StageMiniPlayer (`stage`) */
  size?: 'compact' | 'stage';
  /** Controlled open state (optional — lets parent close sibling popovers) */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}

export const VolumePopoverButton: React.FC<VolumePopoverButtonProps> = ({
  audioController,
  testIdPrefix,
  size = 'compact',
  open: controlledOpen,
  onOpenChange,
  disabled = false,
}) => {
  const audioVolume = useSettingsStore((s) => s.audioVolume);
  const setAudioVolume = useSettingsStore((s) => s.setAudioVolume);

  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = controlledOpen !== undefined ? controlledOpen : uncontrolledOpen;
  const setIsOpen = (next: boolean) => {
    if (controlledOpen === undefined) {
      setUncontrolledOpen(next);
    }
    onOpenChange?.(next);
  };

  const lastNonZeroRef = useRef<number>(audioVolume > 0 ? audioVolume : 1);
  useEffect(() => {
    if (audioVolume > 0.01) {
      lastNonZeroRef.current = audioVolume;
    }
  }, [audioVolume]);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useViewportClamp(panelRef, isOpen);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen]);

  const pct = Math.round(audioVolume * 100);
  const isMuted = pct === 0;
  const isReduced = !isMuted && pct < 100;

  const applyVolumePct = (nextPct: number) => {
    const normalized = Math.max(0, Math.min(100, Math.round(nextPct))) / 100;
    setAudioVolume(normalized);
    audioController?.setVolume(normalized);
  };

  const handleToggleMute = () => {
    if (isMuted) {
      const restore = lastNonZeroRef.current > 0.01 ? lastNonZeroRef.current : 1;
      applyVolumePct(Math.round(restore * 100));
    } else {
      lastNonZeroRef.current = audioVolume;
      applyVolumePct(0);
    }
  };

  const VolumeIcon = isMuted ? VolumeX : pct < 50 ? Volume1 : Volume2;

  const sizeClass =
    size === 'stage'
      ? 'h-8 w-8 [@media(hover:none)]:h-10 [@media(hover:none)]:w-10'
      : 'h-8 w-8';

  const toneClass = isOpen
    ? 'bg-amber-400 text-neutral-950 shadow-sm'
    : isMuted
      ? 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-400/45 hover:bg-rose-500/30'
      : isReduced
        ? 'bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/40 hover:bg-amber-400/25'
        : size === 'stage'
          ? 'bg-[#232323] text-neutral-200 hover:bg-[#424242]'
          : 'bg-[#2a2a2a] text-neutral-200 hover:bg-[#444444]';

  return (
    <div ref={wrapperRef} className="relative shrink-0">
      <button
        type="button"
        data-testid={`${testIdPrefix}-volume-btn`}
        disabled={disabled}
        title={`Volume do áudio (${isMuted ? 'Mudo' : `${pct}%`})`}
        aria-label={`Volume do áudio (${isMuted ? 'Mudo' : `${pct}%`})`}
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
        className={`flex ${sizeClass} shrink-0 items-center justify-center rounded-xl transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-35 ${toneClass}`}
      >
        <VolumeIcon className="h-4 w-4 shrink-0" />
      </button>

      {isOpen && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Controle de volume"
          data-testid={`${testIdPrefix}-volume-popover`}
          className="absolute bottom-[calc(100%+10px)] right-0 z-50 w-[204px] max-w-[calc(100vw-24px)] rounded-xl bg-[#252525] p-3 text-neutral-100 shadow-2xl ring-1 ring-white/15"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <button
              type="button"
              data-testid={`${testIdPrefix}-volume-mute-btn`}
              onClick={handleToggleMute}
              title={isMuted ? 'Ativar som' : 'Silenciar áudio'}
              aria-label={isMuted ? 'Ativar som' : 'Silenciar áudio'}
              className={`flex items-center gap-1.5 rounded-lg px-1.5 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                isMuted
                  ? 'bg-rose-500/20 text-rose-300 hover:bg-rose-500/30'
                  : 'text-neutral-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              <VolumeIcon className="h-3.5 w-3.5 shrink-0" />
              <span>Volume</span>
            </button>

            <div className="flex items-center gap-1.5">
              <span
                data-testid={`${testIdPrefix}-volume-value`}
                className={`font-mono text-xs font-bold tabular-nums ${
                  isMuted ? 'text-rose-300' : 'text-amber-300'
                }`}
              >
                {isMuted ? 'Mudo' : `${pct}%`}
              </span>
              {pct !== 100 && (
                <button
                  type="button"
                  data-testid={`${testIdPrefix}-volume-reset-btn`}
                  onClick={() => applyVolumePct(100)}
                  className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-neutral-200 hover:bg-amber-400 hover:text-neutral-950 transition cursor-pointer"
                >
                  100%
                </button>
              )}
            </div>
          </div>

          <AppSlider
            min={0}
            max={100}
            step={1}
            value={pct}
            ariaLabel="Slider de volume do áudio"
            onChange={applyVolumePct}
            className="w-full"
          />

          <div className="mt-1.5 flex items-center justify-between text-[9.5px] font-mono text-neutral-400">
            <button
              type="button"
              onClick={() => applyVolumePct(0)}
              className="hover:text-neutral-200 cursor-pointer"
            >
              0%
            </button>
            <button
              type="button"
              onClick={() => applyVolumePct(50)}
              className="hover:text-neutral-200 cursor-pointer"
            >
              50%
            </button>
            <button
              type="button"
              onClick={() => applyVolumePct(100)}
              className="hover:text-neutral-200 cursor-pointer"
            >
              100%
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
