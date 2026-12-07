import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, ListMusic, Minus, PenLine, Plus, RotateCcw } from 'lucide-react';
import { useCifraStore } from '../../store/useCifraStore';
import { getSongWrittenKey, KEY_OPTIONS } from '../../core/chord/chordEngine';
import { getSetlistEntries } from '../../core/model/defaults';
import { getEffectiveSongBpm } from '../../core/sync/beatSyncEngine';
import { AppSelect } from './CustomControls';

interface StageViewBarProps {
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
}

/**
 * Minimalist top bar shown exclusively in Read-Only Visualization / Stage Mode:
 * - Toggleable Músicas / Setlists drawer on the left
 * - Live Key Selector (non-destructive transposition + -1/+1 semitone, synced with audio pitch)
 * - Subtle blinking BPM beat indicator
 * - Previous / Next song in setlist
 * - Exit Visualization Mode (Esc)
 */
export const StageViewBar: React.FC<StageViewBarProps> = ({
  sidebarOpen = false,
  onToggleSidebar,
}) => {
  const songs = useCifraStore((s) => s.songs);
  const setlists = useCifraStore((s) => s.setlists);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const activeSetlistId = useCifraStore((s) => s.activeSetlistId);
  const stageTransposeSemitones = useCifraStore((s) => s.stageTransposeSemitones);

  const setStageTranspose = useCifraStore((s) => s.setStageTranspose);
  const stepActiveSongInSetlist = useCifraStore((s) => s.stepActiveSongInSetlist);
  const toggleFocusMode = useCifraStore((s) => s.toggleFocusMode);

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );

  const setlistSongs = useMemo(() => {
    const sl = activeSetlistId ? setlists.find((item) => item.id === activeSetlistId) : undefined;
    const list = sl ? getSetlistEntries(sl, songs).map((e) => e.song) : songs;
    return list.length > 0 ? list : songs;
  }, [songs, setlists, activeSetlistId]);

  const currentPosInSetlist = useMemo(
    () => Math.max(0, setlistSongs.findIndex((s) => s.id === song.id)),
    [setlistSongs, song.id],
  );

  const baseKey = useMemo(() => getSongWrittenKey(song), [song]);
  const effectiveSemitone = (((baseKey.semitone + stageTransposeSemitones) % 12) + 12) % 12;

  // Subtle BPM pulse LED (automatically uses audio sync average BPM if no manual BPM set)
  const bpm = getEffectiveSongBpm(song).bpm;
  const [blinkEnabled, setBlinkEnabled] = useState(true);
  const [beatFlash, setBeatFlash] = useState(false);

  useEffect(() => {
    if (!bpm || bpm <= 0 || !blinkEnabled) {
      setBeatFlash(false);
      return;
    }
    const intervalMs = Math.max(180, Math.round(60000 / bpm));
    let offTimer: ReturnType<typeof setTimeout> | null = null;
    const triggerFlash = () => {
      setBeatFlash(true);
      if (offTimer) clearTimeout(offTimer);
      offTimer = setTimeout(() => setBeatFlash(false), Math.min(115, Math.floor(intervalMs * 0.35)));
    };
    triggerFlash();
    const id = setInterval(triggerFlash, intervalMs);
    return () => {
      clearInterval(id);
      if (offTimer) clearTimeout(offTimer);
      setBeatFlash(false);
    };
  }, [bpm, blinkEnabled]);

  const handleSelectTargetSemitone = (targetSemitone: number) => {
    const opt = KEY_OPTIONS[targetSemitone] ?? KEY_OPTIONS[0];
    const diff = (((targetSemitone - baseKey.semitone) % 12) + 12) % 12;
    const signed = diff > 6 ? diff - 12 : diff;
    setStageTranspose(signed, opt.preferFlat);
  };

  const handleStepSemitone = (delta: -1 | 1) => {
    const nextSemitone = (((effectiveSemitone + delta) % 12) + 12) % 12;
    handleSelectTargetSemitone(nextSemitone);
  };

  const hasMultipleSongs = setlistSongs.length > 1;

  return (
    <header
      data-testid="stage-top-bar"
      className="relative z-30 shrink-0 mx-auto w-full max-w-[920px] rounded-2xl bg-[#2f2f2f]/95 px-2.5 sm:px-4 py-1.5 sm:py-2 text-neutral-100 shadow-2xl ring-1 ring-white/10 backdrop-blur"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-3">
        {/* Far Left: Expand / Collapse Songs & Setlists Sidebar + Live Key Selection (Tom) */}
        <div className="flex items-center gap-2">
          {onToggleSidebar && (
            <button
              type="button"
              data-testid="stage-sidebar-toggle"
              aria-label="Mostrar ou ocultar lista de músicas"
              aria-expanded={sidebarOpen}
              title={sidebarOpen ? 'Recolher lista de músicas e setlists' : 'Expandir lista de músicas e setlists'}
              onClick={onToggleSidebar}
              className={`flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${
                sidebarOpen
                  ? 'bg-amber-400 text-neutral-950 shadow-sm'
                  : 'bg-[#232323] text-neutral-200 hover:bg-[#424242]'
              }`}
            >
              <ListMusic className="h-3.5 w-3.5" />
              <span>Setlists</span>
            </button>
          )}

          <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-medium text-neutral-400 mr-0.5">Tom</span>
          <button
            type="button"
            title="Meio tom abaixo"
            onClick={() => handleStepSemitone(-1)}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#232323] text-neutral-200 hover:bg-[#424242] transition"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>

          <AppSelect
            ariaLabel="Selecionar tonalidade"
            value={String(effectiveSemitone)}
            onChange={(val) => handleSelectTargetSemitone(Number(val))}
            placement="bottom"
            align="left"
            menuWidthClass="w-[184px]"
            groups={[
              {
                label: 'Tonalidade',
                columns: 4,
                options: KEY_OPTIONS.map((opt) => ({
                  value: String(opt.semitone),
                  label: `${opt.label}${baseKey.isMinor ? 'm' : ''}`,
                })),
              },
            ]}
            triggerClassName="inline-flex h-7 items-center justify-between gap-1.5 rounded-lg bg-[#232323] px-2.5 text-xs font-bold text-amber-300 outline-none ring-1 ring-white/10 hover:bg-[#2f2f2f] hover:ring-amber-400/50 cursor-pointer transition"
          />

          <button
            type="button"
            title="Meio tom acima"
            onClick={() => handleStepSemitone(1)}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#232323] text-neutral-200 hover:bg-[#424242] transition"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          {stageTransposeSemitones !== 0 && (
            <button
              type="button"
              title="Voltar ao tom original"
              onClick={() => setStageTranspose(0, false)}
              className="flex h-7 items-center gap-1 rounded-lg bg-amber-500/15 px-2 text-[10.5px] font-medium text-amber-300 hover:bg-amber-500/25 transition"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Original</span>
            </button>
          )}
          </div>
        </div>

        {/* Center-Left: Subtle Blinking BPM Indicator */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!bpm || bpm <= 0}
            onClick={() => setBlinkEnabled((v) => !v)}
            title={
              bpm && bpm > 0
                ? blinkEnabled
                  ? `Piscando a ${bpm} BPM (clique para pausar)`
                  : `Indicador pausado (${bpm} BPM — clique para ativar)`
                : 'Nenhum BPM definido nesta música'
            }
            aria-label="Indicador de BPM no modo visualização"
            className="flex h-7 items-center gap-2 rounded-full bg-[#232323] px-2.5 ring-1 ring-white/5 hover:ring-amber-400/40 disabled:opacity-45 transition"
          >
            <span
              className={`h-2.5 w-2.5 rounded-full transition-all duration-75 ${
                !bpm || bpm <= 0 || !blinkEnabled
                  ? 'bg-neutral-600'
                  : beatFlash
                    ? 'bg-amber-400 scale-125 shadow-[0_0_9px_rgba(251,191,36,0.9)]'
                    : 'bg-amber-400/25 scale-90'
              }`}
            />
            <span className="font-mono text-[11px] font-semibold text-neutral-300">
              {bpm && bpm > 0 ? `${bpm} BPM` : '--- BPM'}
            </span>
          </button>
        </div>

        {/* Center-Right: Previous / Next Song in Setlist */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!hasMultipleSongs}
            title="Música anterior (←)"
            onClick={() => stepActiveSongInSetlist(-1)}
            className="flex h-8 items-center gap-1 rounded-xl bg-[#232323] px-2.5 text-xs font-medium text-neutral-200 hover:bg-[#424242] disabled:opacity-35 transition"
          >
            <ChevronLeft className="h-4 w-4" />
            <span className="hidden sm:inline">Anterior</span>
          </button>

          <div className="px-2 text-center min-w-[80px] max-w-[180px]">
            <div className="truncate text-[11.5px] font-medium text-neutral-100">
              {song.meta.title || 'Sem Título'}
            </div>
            <div className="text-[10px] text-neutral-400">
              {currentPosInSetlist + 1} / {setlistSongs.length}
            </div>
          </div>

          <button
            type="button"
            disabled={!hasMultipleSongs}
            title="Próxima música (→)"
            onClick={() => stepActiveSongInSetlist(1)}
            className="flex h-8 items-center gap-1 rounded-xl bg-[#232323] px-2.5 text-xs font-medium text-neutral-200 hover:bg-[#424242] disabled:opacity-35 transition"
          >
            <span className="hidden sm:inline">Próxima</span>
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        {/* Right: Switch to Editor Mode */}
        <button
          type="button"
          title="Abrir modo Editor (Esc)"
          aria-label="Abrir modo Editor"
          onClick={toggleFocusMode}
          className="flex h-8 items-center gap-1.5 rounded-xl bg-amber-400 px-3 text-xs font-semibold text-neutral-950 hover:bg-amber-300 transition"
        >
          <PenLine className="h-3.5 w-3.5" />
          <span>Editor</span>
        </button>
      </div>
    </header>
  );
};
