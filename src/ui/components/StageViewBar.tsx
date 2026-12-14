import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Highlighter,
  ListMusic,
  Minus,
  PenLine,
  Plus,
  RotateCcw,
} from 'lucide-react';
import { useCifraStore } from '../../store/useCifraStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import {
  FORM_HIGHLIGHT_GROUP_ITEMS,
  FORM_HIGHLIGHT_SWATCHES,
  getFormHighlightSwatch,
} from '../../core/render/formHighlight';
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

  const formHighlightColor = useSettingsStore((s) => s.formHighlightColor);
  const formHighlightGroups = useSettingsStore((s) => s.formHighlightGroups);
  const setFormHighlightColor = useSettingsStore((s) => s.setFormHighlightColor);
  const toggleFormHighlightGroup = useSettingsStore((s) => s.toggleFormHighlightGroup);
  const activeSwatch = getFormHighlightSwatch(formHighlightColor);
  const [highlightMenuOpen, setHighlightMenuOpen] = useState(false);
  const highlightMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!highlightMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (highlightMenuRef.current && !highlightMenuRef.current.contains(e.target as Node)) {
        setHighlightMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHighlightMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [highlightMenuOpen]);

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );

  const { totalSongsInScope, currentPosInSetlist } = useMemo(() => {
    const sl = activeSetlistId ? setlists.find((item) => item.id === activeSetlistId) : undefined;
    if (sl?.entries && sl.entries.length > 0) {
      const idx = sl.entries.findIndex((e) => e.songId === song.id);
      return {
        totalSongsInScope: sl.entries.length,
        currentPosInSetlist: Math.max(0, idx),
      };
    }
    const list = sl ? getSetlistEntries(sl, songs).map((e) => e.song) : songs;
    const safeList = list.length > 0 ? list : songs;
    return {
      totalSongsInScope: safeList.length,
      currentPosInSetlist: Math.max(0, safeList.findIndex((s) => s.id === song.id)),
    };
  }, [songs, setlists, activeSetlistId, song.id]);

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

  const hasMultipleSongs = totalSongsInScope > 1;

  return (
    <header
      data-testid="stage-top-bar"
      className="relative z-30 shrink-0 mx-auto w-full max-w-[1060px] rounded-2xl bg-[#2f2f2f]/95 px-2.5 sm:px-3.5 py-1.5 sm:py-2 text-neutral-100 shadow-2xl ring-1 ring-white/10 backdrop-blur"
    >
      <div className="flex flex-wrap md:flex-nowrap items-center justify-between gap-x-2 gap-y-1.5">
        {/* Left Zone (fixed widths so transposing or BPM never shifts neighboring controls) */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {onToggleSidebar && (
            <button
              type="button"
              data-testid="stage-sidebar-toggle"
              aria-label="Mostrar ou ocultar lista de músicas"
              aria-expanded={sidebarOpen}
              title={sidebarOpen ? 'Recolher lista de músicas e setlists' : 'Expandir lista de músicas e setlists'}
              onClick={onToggleSidebar}
              className={`flex h-8 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium transition ${
                sidebarOpen
                  ? 'bg-amber-400 text-neutral-950 shadow-sm'
                  : 'bg-[#232323] text-neutral-200 hover:bg-[#424242]'
              }`}
            >
              <ListMusic className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Setlists</span>
            </button>
          )}

          <div className="flex items-center gap-1 shrink-0">
            <span className="hidden lg:inline text-[11px] font-medium text-neutral-400 mr-0.5">
              Tom
            </span>
            <button
              type="button"
              title="Meio tom abaixo"
              onClick={() => handleStepSemitone(-1)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#232323] text-neutral-200 hover:bg-[#424242] transition"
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
              triggerClassName="inline-flex h-7 w-[54px] shrink-0 items-center justify-between gap-1 rounded-lg bg-[#232323] px-2 text-xs font-bold text-amber-300 outline-none ring-1 ring-white/10 hover:bg-[#2f2f2f] hover:ring-amber-400/50 cursor-pointer transition"
            />

            <button
              type="button"
              title="Meio tom acima"
              onClick={() => handleStepSemitone(1)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#232323] text-neutral-200 hover:bg-[#424242] transition"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>

            {/* Fixed-slot transpose reset icon (never shifts neighboring buttons when transposing) */}
            <button
              type="button"
              title="Voltar ao tom original"
              aria-label="Voltar ao tom original"
              disabled={stageTransposeSemitones === 0}
              onClick={() => setStageTranspose(0, false)}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition ${
                stageTransposeSemitones !== 0
                  ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/40 hover:bg-amber-500/30 cursor-pointer'
                  : 'bg-[#232323]/60 text-neutral-500 opacity-35 cursor-default'
              }`}
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Subtle Blinking BPM Indicator (fixed width so 2 vs 3 digits never jitter) */}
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
            className="flex h-7 w-[84px] shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#232323] px-2 ring-1 ring-white/5 hover:ring-amber-400/40 disabled:opacity-45 transition"
          >
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full transition-all duration-75 ${
                !bpm || bpm <= 0 || !blinkEnabled
                  ? 'bg-neutral-600'
                  : beatFlash
                    ? 'bg-amber-400 scale-125 shadow-[0_0_9px_rgba(251,191,36,0.9)]'
                    : 'bg-amber-400/25 scale-90'
              }`}
            />
            <span className="font-mono text-[11px] font-semibold text-neutral-300 tabular-nums whitespace-nowrap">
              {bpm && bpm > 0 ? `${bpm} BPM` : '--- BPM'}
            </span>
          </button>
        </div>

        {/* Center Zone: Locked-position Previous / Next Song in Setlist with fixed-width truncated title */}
        <div className="flex min-w-0 flex-1 items-center justify-center gap-1.5 order-last md:order-none w-full md:w-auto">
          <button
            type="button"
            disabled={!hasMultipleSongs}
            title="Música anterior (←)"
            aria-label="Música anterior"
            onClick={() => stepActiveSongInSetlist(-1)}
            className="flex h-8 shrink-0 items-center gap-1 rounded-xl bg-[#232323] px-2 xl:px-2.5 text-xs font-medium text-neutral-200 hover:bg-[#424242] disabled:opacity-35 transition"
          >
            <ChevronLeft className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Anterior</span>
          </button>

          <div
            data-testid="stage-title-slot"
            className="w-[150px] sm:w-[190px] md:w-[155px] lg:w-[205px] shrink-0 overflow-hidden px-1 text-center"
            title={song.meta.title || 'Sem Título'}
          >
            <div className="truncate text-[11.5px] font-medium leading-tight text-neutral-100">
              {song.meta.title || 'Sem Título'}
            </div>
            <div className="text-[10px] leading-tight text-neutral-400 tabular-nums">
              {currentPosInSetlist + 1} / {totalSongsInScope}
            </div>
          </div>

          <button
            type="button"
            disabled={!hasMultipleSongs}
            title="Próxima música (→)"
            aria-label="Próxima música"
            onClick={() => stepActiveSongInSetlist(1)}
            className="flex h-8 shrink-0 items-center gap-1 rounded-xl bg-[#232323] px-2 xl:px-2.5 text-xs font-medium text-neutral-200 hover:bg-[#424242] disabled:opacity-35 transition"
          >
            <span className="hidden xl:inline">Próxima</span>
            <ChevronRight className="h-4 w-4 shrink-0" />
          </button>
        </div>

        {/* Right Zone: Form-Symbol Highlighter (icon-only) + Switch to Editor Mode */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div ref={highlightMenuRef} className="relative">
            <button
              type="button"
              data-testid="stage-form-highlight-btn"
              title={
                activeSwatch
                  ? `Destacar símbolos de forma (${activeSwatch.label})`
                  : 'Destacar símbolos de forma'
              }
              aria-label="Destacar símbolos de forma"
              aria-expanded={highlightMenuOpen}
              aria-haspopup="dialog"
              onClick={(e) => {
                e.stopPropagation();
                setHighlightMenuOpen((o) => !o);
              }}
              className={`flex h-8 w-8 items-center justify-center rounded-xl transition cursor-pointer ${
                activeSwatch
                  ? activeSwatch.activeButtonClass
                  : 'bg-[#232323] text-neutral-200 hover:bg-[#424242] hover:text-white'
              }`}
            >
              <Highlighter className="h-4 w-4" />
            </button>

            {highlightMenuOpen && (
              <div
                role="dialog"
                aria-label="Cor do marca-texto de forma"
                data-testid="stage-form-highlight-popover"
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-[calc(100%+8px)] z-50 w-60 rounded-xl bg-[#252525] p-2 shadow-2xl ring-1 ring-white/15 space-y-2"
              >
                <div>
                  <div className="mb-1.5 flex items-center justify-between px-1">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                      Cor do marca-texto
                    </span>
                    <button
                      type="button"
                      data-testid="form-highlight-opt-off"
                      onClick={() => {
                        setFormHighlightColor(null);
                      }}
                      className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium transition cursor-pointer ${
                        formHighlightColor === null
                          ? 'bg-white/15 text-white'
                          : 'text-neutral-400 hover:bg-white/10 hover:text-neutral-100'
                      }`}
                    >
                      Desligado
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1">
                    {FORM_HIGHLIGHT_SWATCHES.map((swatch) => {
                      const selected = formHighlightColor === swatch.id;
                      return (
                        <button
                          key={swatch.id}
                          type="button"
                          data-testid={`form-highlight-opt-${swatch.id}`}
                          onClick={() => {
                            setFormHighlightColor(swatch.id);
                          }}
                          className={`flex min-h-[32px] [@media(hover:none)]:min-h-[40px] items-center justify-between gap-1.5 rounded-lg px-2 py-1 text-xs transition cursor-pointer ${
                            selected
                              ? 'bg-white/15 font-semibold text-white ring-1 ring-amber-400/50'
                              : 'bg-[#2f2f2f] text-neutral-200 hover:bg-white/10'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="h-3.5 w-3.5 rounded-full ring-1 ring-black/25 shrink-0"
                              style={{ backgroundColor: swatch.swatch }}
                            />
                            <span className="truncate">{swatch.label}</span>
                          </span>
                          {selected && <Check className="h-3 w-3 text-amber-300 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="border-t border-white/10 pt-2 space-y-1">
                  <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                    Itens destacados
                  </div>
                  {FORM_HIGHLIGHT_GROUP_ITEMS.map((grp) => {
                    const checked = formHighlightGroups[grp.id];
                    return (
                      <button
                        key={grp.id}
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={checked}
                        data-testid={`form-highlight-group-${grp.id}`}
                        onClick={() => toggleFormHighlightGroup(grp.id)}
                        className={`flex w-full min-h-[36px] [@media(hover:none)]:min-h-[44px] items-start gap-2 rounded-lg px-2 py-1.5 text-left transition cursor-pointer ${
                          checked
                            ? 'bg-white/8 text-neutral-100 hover:bg-white/12'
                            : 'text-neutral-500 hover:bg-white/5 hover:text-neutral-300'
                        }`}
                      >
                        <span
                          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                            checked
                              ? 'border-amber-400 bg-amber-400 text-neutral-950'
                              : 'border-neutral-600 bg-transparent'
                          }`}
                        >
                          {checked && <Check className="h-3 w-3 stroke-[3]" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-xs font-medium leading-tight">
                            {grp.label}
                          </span>
                          <span className="block text-[10px] leading-snug text-neutral-400">
                            {grp.hint}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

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
      </div>
    </header>
  );
};
