import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, SeparatorHorizontal } from 'lucide-react';
import { useCifraStore } from '../../store/useCifraStore';
import {
  GENRE_TEMPLATES,
  getMeasureLineBreakState,
} from '../../core/model/defaults';
import {
  detectSongKey,
  getSongWrittenKey,
  KEY_OPTIONS,
  MINOR_KEY_OPTIONS,
} from '../../core/chord/chordEngine';
import { layoutSongScene } from '../../core/render/layoutEngine';
import { getMeasureVoltas } from '../../core/patterns/formUnroller';
import { getEffectiveSongBpm } from '../../core/sync/beatSyncEngine';
import { recordTapTempoClick } from '../../core/sync/tapTempo';
import type { ChordStyle, TimeSignature } from '../../core/model/types';
import { AppSelect, AppSlider } from './CustomControls';
import {
  BarlineDoubleLeftIcon,
  BarlineDoubleRightIcon,
  BarlineFinalIcon,
  BarlineSingleIcon,
  CodaIcon,
  DiamondIcon,
  FermataIcon,
  OneBarRepeatIcon,
  RepeatEndIcon,
  RepeatStartIcon,
  SecondaryChordIcon,
  SegnoIcon,
  SpaceAboveIcon,
  TimeSigIcon,
  TwoBarRepeatIcon,
  VoltaIcon,
} from './MusicalIcons';

const TIME_SIGNATURES: Array<{ label: string; value: TimeSignature }> = [
  { label: '2/4', value: { beats: 2, beatType: 4 } },
  { label: '3/4', value: { beats: 3, beatType: 4 } },
  { label: '4/4', value: { beats: 4, beatType: 4 } },
  { label: '5/4', value: { beats: 5, beatType: 4 } },
  { label: '6/4', value: { beats: 6, beatType: 4 } },
  { label: '6/8', value: { beats: 6, beatType: 8 } },
  { label: '7/8', value: { beats: 7, beatType: 8 } },
  { label: '9/8', value: { beats: 9, beatType: 8 } },
  { label: '12/8', value: { beats: 12, beatType: 8 } },
];

export const Inspector: React.FC = () => {
  const songs = useCifraStore((s) => s.songs);
  const setlists = useCifraStore((s) => s.setlists);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const activeSetlistId = useCifraStore((s) => s.activeSetlistId);
  const cursor = useCifraStore((s) => s.cursor);
  const selection = useCifraStore((s) => s.selection);

  const updateMeta = useCifraStore((s) => s.updateMeta);
  const setSongWrittenKey = useCifraStore((s) => s.setSongWrittenKey);
  const setPlaylistEntryKey = useCifraStore((s) => s.setPlaylistEntryKey);
  const changeTimeSignature = useCifraStore((s) => s.changeTimeSignature);
  const setMeasureTimeSignature = useCifraStore((s) => s.setMeasureTimeSignature);
  const setMeasureWidthScales = useCifraStore((s) => s.setMeasureWidthScales);
  const resetAllMeasureWidths = useCifraStore((s) => s.resetAllMeasureWidths);

  // Palette actions
  const applyQuickOneBarRepeat = useCifraStore((s) => s.applyQuickOneBarRepeat);
  const applyQuickTwoBarRepeat = useCifraStore((s) => s.applyQuickTwoBarRepeat);
  const applyQuickNoChord = useCifraStore((s) => s.applyQuickNoChord);
  const toggleSlotCue = useCifraStore((s) => s.toggleSlotCue);
  const setRowSpaceAbove = useCifraStore((s) => s.setRowSpaceAbove);
  const setMeasureLeftBarline = useCifraStore((s) => s.setMeasureLeftBarline);
  const setMeasureRightBarline = useCifraStore((s) => s.setMeasureRightBarline);
  const setMeasureRepeatEnd = useCifraStore((s) => s.setMeasureRepeatEnd);
  const setMeasureVolta = useCifraStore((s) => s.setMeasureVolta);
  const toggleMeasureNavMarker = useCifraStore((s) => s.toggleMeasureNavMarker);
  const setMeasureNavJump = useCifraStore((s) => s.setMeasureNavJump);
  const startSecondaryChordEdit = useCifraStore((s) => s.startSecondaryChordEdit);
  const triggerSectionMarker = useCifraStore((s) => s.triggerSectionMarker);
  const toggleLineBreakAfter = useCifraStore((s) => s.toggleLineBreakAfter);
  const togglePageBreakAfter = useCifraStore((s) => s.togglePageBreakAfter);
  const appendCharToCurrentSlot = useCifraStore((s) => s.appendCharToCurrentSlot);

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );

  const mIdx = cursor.measureIndex;
  const currentMeasure = song.measures[mIdx];
  const lineBreakState = useMemo(() => getMeasureLineBreakState(song, mIdx), [song, mIdx]);
  const meterStartIdx = selection ? Math.min(selection.startMeasure, selection.endMeasure) : mIdx;
  const meterEndIdx = selection ? Math.max(selection.startMeasure, selection.endMeasure) : undefined;
  const meterStartMeasure = song.measures[meterStartIdx];
  const currentTsLabel = `${song.meta.timeSignature.beats}/${song.meta.timeSignature.beatType}`;
  const writtenKey = useMemo(() => getSongWrittenKey(song), [song]);
  const autoKey = useMemo(() => detectSongKey(song.measures), [song.measures]);
  const activeSetlist = useMemo(
    () => (activeSetlistId ? setlists.find((sl) => sl.id === activeSetlistId) : undefined),
    [setlists, activeSetlistId],
  );
  const activePlaylistEntry = useMemo(
    () => activeSetlist?.entries?.find((e) => e.songId === song.id),
    [activeSetlist, song.id],
  );
  const [keyChangeMode, setKeyChangeMode] = useState<'nominal' | 'transpose'>('transpose');

  // Effective BPM: manual song.meta.bpm when set, otherwise auto average BPM from synced audio!
  const { bpm, fromSync: bpmFromSync } = useMemo(() => getEffectiveSongBpm(song), [song]);
  const [bpmEditing, setBpmEditing] = useState(false);
  const [bpmDraft, setBpmDraft] = useState('');

  // Tap Tempo state (average of last 4 clicks; resets after 2s idle) + subtle visual beat blinker
  const tapTimestampsRef = useRef<number[]>([]);
  const [blinkEnabled, setBlinkEnabled] = useState(true);
  const [beatFlash, setBeatFlash] = useState(false);
  const [blinkEpoch, setBlinkEpoch] = useState(0);

  // D.S. / D.C. / Repeat-End popover state
  const [navJumpPopover, setNavJumpPopover] = useState<'ds' | 'dc' | 'repeat-end' | null>(null);
  const [navJumpRepeat, setNavJumpRepeat] = useState<number>(1);
  const [customRepeatInput, setCustomRepeatInput] = useState('');
  const navPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!navJumpPopover) return;
    const onPointerDown = (e: PointerEvent) => {
      if (navPopoverRef.current && !navPopoverRef.current.contains(e.target as Node)) {
        setNavJumpPopover(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNavJumpPopover(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [navJumpPopover]);

  const activeDsMarker = currentMeasure?.navMarkers?.find(
    (x) => x === 'ds' || x === 'ds-al-coda' || x === 'ds-al-fine',
  );
  const activeDcMarker = currentMeasure?.navMarkers?.find(
    (x) => x === 'dc' || x === 'dc-al-coda' || x === 'dc-al-fine',
  );

  const openNavJumpPopover = (family: 'ds' | 'dc') => {
    if (navJumpPopover === family) {
      setNavJumpPopover(null);
      return;
    }
    setNavJumpRepeat(currentMeasure?.navRepeatCount ?? 1);
    setNavJumpPopover(family);
  };

  const openRepeatEndPopover = () => {
    if (navJumpPopover === 'repeat-end') {
      setNavJumpPopover(null);
      return;
    }
    if (currentMeasure?.rightBarline !== 'repeat-end') {
      setMeasureRightBarline(mIdx, 'repeat-end');
    }
    setCustomRepeatInput(
      currentMeasure?.repeatCount && currentMeasure.repeatCount > 4
        ? String(currentMeasure.repeatCount)
        : '',
    );
    setNavJumpPopover('repeat-end');
  };

  const currentSlot = currentMeasure?.slots[cursor.slotIndex];
  const isOneBarRepeat = currentMeasure?.repeatSymbol === 'one-bar';
  const isTwoBarRepeat = currentMeasure?.repeatSymbol === 'two-bar';
  const isNoChord = currentSlot?.rawText.trim().toUpperCase() === 'N.C.';
  const isFermata = Boolean(currentSlot?.fermata);
  const isDiamond = Boolean(currentSlot?.diamond);
  const effectiveLeftBarline = currentMeasure?.leftBarline ?? 'single';
  const effectiveRightBarline = currentMeasure?.rightBarline ?? 'single';

  // Reset tap history & BPM draft when switching songs
  useEffect(() => {
    tapTimestampsRef.current = [];
    setBpmEditing(false);
  }, [song.id]);

  // Subtle LED blink synced to exact BPM (60000 / bpm ms)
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
  }, [bpm, blinkEnabled, blinkEpoch]);

  const handleTapTempo = () => {
    const res = recordTapTempoClick(tapTimestampsRef.current, performance.now(), {
      resetAfterMs: 2000,
      maxTaps: 4,
    });
    tapTimestampsRef.current = res.taps;
    setBlinkEnabled(true);
    setBlinkEpoch((n) => n + 1);
    if (res.bpm !== null) {
      setBpmEditing(false);
      updateMeta({ bpm: res.bpm });
    }
  };

  // Detect active vertical spacing above the currently selected visual row (↓=1, ↓↓=2, ↓↓↓=3)
  const currentRowSpaceAbove = useMemo(() => {
    const scene = layoutSongScene(song);
    for (const page of scene.pages) {
      const box = page.measureBoxes.find((mb) => mb.measureIndex === mIdx);
      if (box) {
        const rowIds = page.measureBoxes
          .filter((mb) => mb.systemIndex === box.systemIndex)
          .map((mb) => mb.measureIndex);
        return Math.max(0, ...rowIds.map((idx) => song.measures[idx]?.spaceAbove ?? 0));
      }
    }
    return currentMeasure?.spaceAbove ?? 0;
  }, [song, mIdx, currentMeasure?.spaceAbove]);

  const palBtn =
    'flex h-9 items-center justify-center rounded-lg bg-[#4d4d4d] text-neutral-100 ring-1 ring-white/5 hover:bg-amber-400 hover:text-neutral-950 active:scale-95 transition select-none cursor-pointer';

  const navBtn =
    'flex h-9 items-center justify-center rounded-lg bg-[#2a2a2a] text-neutral-200 ring-1 ring-white/8 hover:bg-amber-400 hover:text-neutral-950 active:scale-95 transition select-none cursor-pointer';

  const meterOverrideLabel = meterStartMeasure?.timeSignature
    ? `${meterStartMeasure.timeSignature.beats}/${meterStartMeasure.timeSignature.beatType}`
    : '';

  return (
    <aside className="flex h-full w-[268px] shrink-0 flex-col justify-between rounded-2xl bg-[#383838] p-3 text-neutral-200 shadow-inner overflow-y-auto">
      {/* Compact Top Metadata Section — frees generous vertical space for the 6-col symbol palette */}
      <div className="space-y-1.5">
        <div>
          <label className="mb-0.5 block text-[10.5px] font-medium text-neutral-400">Título</label>
          <input
            type="text"
            value={song.meta.title}
            onChange={(e) => updateMeta({ title: e.target.value })}
            placeholder="Nome da música"
            className="w-full rounded-lg bg-[#262626] px-2.5 py-1 text-[12.5px] text-neutral-100 outline-none ring-1 ring-white/8 focus:ring-amber-400/70 transition"
          />
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className="mb-0.5 block text-[10.5px] font-medium text-neutral-400">Autor</label>
            <input
              type="text"
              value={song.meta.composer}
              onChange={(e) => updateMeta({ composer: e.target.value })}
              placeholder="Compositor"
              className="w-full rounded-lg bg-[#262626] px-2.5 py-1 text-[12px] text-neutral-100 outline-none ring-1 ring-white/8 focus:ring-amber-400/70 transition"
            />
          </div>
          <div>
            <label className="mb-0.5 block text-[10.5px] font-medium text-neutral-400">
              Versão
            </label>
            <input
              type="text"
              aria-label="Versão da música"
              value={song.meta.version ?? ''}
              onChange={(e) =>
                updateMeta({ version: e.target.value.length > 0 ? e.target.value : undefined })
              }
              placeholder="ex: Versão 1"
              className="w-full rounded-lg bg-[#262626] px-2.5 py-1 text-[12px] text-neutral-100 outline-none ring-1 ring-white/8 focus:ring-amber-400/70 transition"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className="mb-0.5 block text-[10.5px] font-medium text-neutral-400">
              Arranjador
            </label>
            <input
              type="text"
              value={song.meta.arranger}
              onChange={(e) => updateMeta({ arranger: e.target.value })}
              placeholder="Arranjador"
              className="w-full rounded-lg bg-[#262626] px-2.5 py-1 text-[12px] text-neutral-100 outline-none ring-1 ring-white/8 focus:ring-amber-400/70 transition"
            />
          </div>
          <div>
            <label className="mb-0.5 block text-[10.5px] font-medium text-neutral-400">
              Gênero
            </label>
            <input
              type="text"
              list="cifra-genres"
              value={song.meta.genre}
              onChange={(e) => updateMeta({ genre: e.target.value })}
              placeholder="Samba, Jazz..."
              className="w-full rounded-lg bg-[#262626] px-2.5 py-1 text-[12px] text-neutral-100 outline-none ring-1 ring-white/8 focus:ring-amber-400/70 transition"
            />
            <datalist id="cifra-genres">
              {GENRE_TEMPLATES.map((g) => (
                <option key={g.genre} value={g.genre} />
              ))}
            </datalist>
          </div>
        </div>

        {/* BPM + auto-sync badge + pulse LED + 4-click Tap Tempo */}
        <div className="flex items-center justify-between pt-0.5">
          <div className="flex items-center gap-1.5">
            <span className="text-[11.5px] text-neutral-300">BPM</span>
            {bpmFromSync && (
              <span
                data-testid="bpm-sync-badge"
                title="BPM médio preenchido automaticamente pela sincronia do áudio (você pode alterar manualmente se quiser)"
                className="rounded bg-emerald-500/20 px-1.5 py-[1px] text-[9.5px] font-semibold text-emerald-300 ring-1 ring-emerald-400/30"
              >
                Sync
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {bpm && bpm > 0 && (
              <button
                type="button"
                onClick={() => setBlinkEnabled((v) => !v)}
                title={
                  blinkEnabled
                    ? `Piscando a ${bpm} BPM (clique para pausar o indicador)`
                    : `Indicador pausado (${bpm} BPM — clique para ativar)`
                }
                aria-label="Indicador visual de BPM"
                className="flex h-6 w-6 items-center justify-center rounded-full bg-[#262626] ring-1 ring-white/8 hover:ring-amber-400/50 transition cursor-pointer"
              >
                <span
                  className={`h-2.5 w-2.5 rounded-full transition-all duration-75 ${
                    !blinkEnabled
                      ? 'bg-neutral-600'
                      : beatFlash
                        ? 'bg-amber-400 scale-115 shadow-[0_0_8px_rgba(251,191,36,0.85)]'
                        : 'bg-amber-400/25 scale-90'
                  }`}
                />
              </button>
            )}
            <input
              type="text"
              inputMode="numeric"
              value={bpmEditing ? bpmDraft : bpm ? String(bpm) : ''}
              onFocus={() => {
                setBpmEditing(true);
                setBpmDraft(bpm ? String(bpm) : '');
              }}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, '');
                setBpmDraft(digits);
                if (!digits) {
                  updateMeta({ bpm: undefined });
                  return;
                }
                const parsed = Math.min(320, Number(digits));
                updateMeta({ bpm: parsed > 0 ? parsed : undefined });
              }}
              onBlur={() => setBpmEditing(false)}
              placeholder="---"
              aria-label="BPM"
              className="w-[54px] rounded-lg bg-[#262626] px-2 py-1 text-center font-mono text-xs font-semibold text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/10 focus:ring-amber-400/70 transition"
            />
            <button
              type="button"
              onClick={handleTapTempo}
              title="Tap Tempo (média dos últimos 4 cliques · reinicia após 2s sem clicar)"
              className="rounded-lg bg-[#2a2a2a] px-2.5 py-1 text-[11px] font-semibold text-neutral-200 ring-1 ring-white/10 hover:bg-amber-400 hover:text-neutral-950 active:scale-95 transition select-none cursor-pointer"
            >
              Tap
            </button>
          </div>
        </div>

        {/* Tonalidade (custom AppSelect, zero native OS dropdown!) + Tom na Setlist */}
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-1">
            <span
              className="text-[11.5px] text-neutral-300"
              title="Tonalidade escrita na cifra (selecione Nominal para só renomear ou Transpor para transpor os acordes)"
            >
              Tom{' '}
              <span className="text-[9.5px] text-neutral-400">
                ({writtenKey.isAuto ? 'Auto' : 'Manual'})
              </span>
            </span>
            <div className="flex items-center gap-1">
              <div
                className="flex rounded-lg bg-[#232323] p-0.5 text-[9.5px] ring-1 ring-white/5"
                role="group"
                aria-label="Modo de alteração da tonalidade"
              >
                <button
                  type="button"
                  title="Altera apenas o rótulo da tonalidade sem mudar os acordes escritos"
                  onClick={() => setKeyChangeMode('nominal')}
                  className={`rounded-md px-1.5 py-0.5 font-medium transition cursor-pointer ${
                    keyChangeMode === 'nominal'
                      ? 'bg-amber-400 text-neutral-950 font-semibold'
                      : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  Nominal
                </button>
                <button
                  type="button"
                  title="Transpõe todos os acordes escritos da cifra para a nova tonalidade"
                  onClick={() => setKeyChangeMode('transpose')}
                  className={`rounded-md px-1.5 py-0.5 font-medium transition cursor-pointer ${
                    keyChangeMode === 'transpose'
                      ? 'bg-amber-400 text-neutral-950 font-semibold'
                      : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  Transpor
                </button>
              </div>
              <AppSelect
                ariaLabel="Tonalidade da música"
                value={writtenKey.isAuto ? '__auto__' : writtenKey.label}
                displayLabel={writtenKey.isAuto ? autoKey.label : writtenKey.label}
                onChange={(val) => {
                  if (val === '__auto__') {
                    setSongWrittenKey(undefined, 'nominal');
                  } else {
                    setSongWrittenKey(val, keyChangeMode);
                  }
                }}
                menuWidthClass="w-[196px]"
                groups={[
                  {
                    columns: 1,
                    options: [{ value: '__auto__', label: `Auto (${autoKey.label})` }],
                  },
                  {
                    label: 'Maiores',
                    columns: 4,
                    options: KEY_OPTIONS.map((k) => ({ value: k.label, label: k.label })),
                  },
                  {
                    label: 'Menores',
                    columns: 4,
                    options: MINOR_KEY_OPTIONS.map((k) => ({ value: k.label, label: k.label })),
                  },
                ]}
              />
            </div>
          </div>

          {activeSetlist && activePlaylistEntry && (
            <div className="flex items-center justify-between gap-1 rounded-lg bg-[#282828] px-2 py-1 ring-1 ring-white/5">
              <span
                className="truncate text-[11px] text-neutral-300"
                title={`Tom exclusivo na playlist "${activeSetlist.name}" no modo visualização (não altera a cifra original)`}
              >
                Tom na Setlist
              </span>
              <AppSelect
                ariaLabel="Tonalidade na playlist"
                value={activePlaylistEntry.targetKey ?? ''}
                displayLabel={
                  activePlaylistEntry.targetKey
                    ? activePlaylistEntry.targetKey
                    : `Original (${writtenKey.label})`
                }
                highlighted={Boolean(
                  activePlaylistEntry.targetKey &&
                    activePlaylistEntry.targetKey !== writtenKey.label,
                )}
                onChange={(val) => setPlaylistEntryKey(activeSetlist.id, song.id, val || undefined)}
                menuWidthClass="w-[196px]"
                groups={[
                  {
                    columns: 1,
                    options: [{ value: '', label: `Original (${writtenKey.label})` }],
                  },
                  {
                    label: 'Maiores',
                    columns: 4,
                    options: KEY_OPTIONS.map((k) => ({ value: k.label, label: k.label })),
                  },
                  {
                    label: 'Menores',
                    columns: 4,
                    options: MINOR_KEY_OPTIONS.map((k) => ({ value: k.label, label: k.label })),
                  },
                ]}
              />
            </div>
          )}
        </div>

        {/* Compasso inicial + Comp./linha */}
        <div className="flex items-center justify-between">
          <span className="text-[11.5px] text-neutral-300">Compasso</span>
          <AppSelect
            ariaLabel="Compasso inicial da música"
            value={currentTsLabel}
            onChange={(val) => {
              const found = TIME_SIGNATURES.find((t) => t.label === val);
              if (found) changeTimeSignature(found.value);
            }}
            menuWidthClass="w-[172px]"
            groups={[
              {
                label: 'Fórmula inicial',
                columns: 3,
                options: TIME_SIGNATURES.map((t) => ({ value: t.label, label: t.label })),
              },
            ]}
          />
        </div>

        <div className="flex items-center justify-between">
          <span
            className="inline-flex items-center gap-1 text-[11.5px] text-neutral-300"
            title={
              selection
                ? 'Ajusta a proporção de compassos por linha apenas nos compassos selecionados'
                : 'Quantidade padrão de compassos por linha na partitura inteira'
            }
          >
            <span>Comp./linha</span>
            {selection && (
              <span className="rounded bg-sky-500/20 px-1 py-[1px] text-[9px] font-semibold text-sky-300 ring-1 ring-sky-400/30">
                Sel.
              </span>
            )}
          </span>
          <div className="flex gap-1">
            {[4, 6, 8].map((n) => {
              const isSelectedBarsActive = selection
                ? (() => {
                    const start = meterStartIdx;
                    const end = meterEndIdx ?? meterStartIdx;
                    const targetScale = song.meta.barsPerSystem / n;
                    for (let i = start; i <= end; i++) {
                      const ws = song.measures[i]?.widthScale ?? 1.0;
                      if (Math.abs(ws - targetScale) > 0.05) return false;
                    }
                    return true;
                  })()
                : song.meta.barsPerSystem === n;
              return (
                <button
                  key={n}
                  type="button"
                  onClick={() => {
                    if (selection) {
                      const start = meterStartIdx;
                      const end = meterEndIdx ?? meterStartIdx;
                      const targetScale = song.meta.barsPerSystem / n;
                      const updates: Array<{ measureIndex: number; widthScale: number }> = [];
                      for (let i = start; i <= end; i++) {
                        updates.push({ measureIndex: i, widthScale: targetScale });
                      }
                      setMeasureWidthScales(updates, true);
                    } else {
                      updateMeta({ barsPerSystem: n });
                    }
                  }}
                  className={`rounded-md px-2 py-0.5 text-[11.5px] font-semibold transition cursor-pointer ${
                    isSelectedBarsActive
                      ? 'bg-amber-400 text-neutral-950'
                      : 'bg-[#262626] text-neutral-300 ring-1 ring-white/8 hover:bg-white/10'
                  }`}
                >
                  {n}
                </button>
              );
            })}
          </div>
        </div>

        {/* Horizontal measure width custom AppSlider (applies only to selection when active!) */}
        {(() => {
          const selStart = meterStartIdx;
          const selEnd = meterEndIdx ?? meterStartIdx;
          const widthPct = selection
            ? Math.round((song.measures[selStart]?.widthScale ?? 1.0) * 100)
            : Math.round((song.meta.measureWidthScale ?? 1.0) * 100);
          const hasCustomWidth = selection
            ? song.measures
                .slice(selStart, selEnd + 1)
                .some((m) => m.widthScale !== undefined)
            : (song.meta.measureWidthScale ?? 1.0) !== 1.0 ||
              song.measures.some((m) => m.widthScale !== undefined);
          return (
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span
                  className="inline-flex items-center gap-1 text-[11.5px] text-neutral-300"
                  title={
                    selection
                      ? 'Largura horizontal apenas dos compassos selecionados'
                      : 'Largura horizontal geral dos compassos (você também pode arrastar qualquer barra na folha!)'
                  }
                >
                  <span>Largura</span>
                  {selection && (
                    <span className="rounded bg-sky-500/20 px-1 py-[1px] text-[9px] font-semibold text-sky-300 ring-1 ring-sky-400/30">
                      Sel.
                    </span>
                  )}
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[10.5px] text-neutral-300">{widthPct}%</span>
                  {hasCustomWidth && (
                    <button
                      type="button"
                      onClick={() => {
                        if (selection) {
                          const updates: Array<{ measureIndex: number; widthScale: number }> = [];
                          for (let i = selStart; i <= selEnd; i++) {
                            updates.push({ measureIndex: i, widthScale: 1.0 });
                          }
                          setMeasureWidthScales(updates, true);
                        } else {
                          resetAllMeasureWidths();
                        }
                      }}
                      title={
                        selection
                          ? 'Restaurar largura padrão apenas dos compassos selecionados'
                          : 'Restaurar largura padrão de todos os compassos'
                      }
                      className="rounded bg-[#262626] px-1.5 py-0.5 text-[10px] text-amber-300 ring-1 ring-white/10 hover:bg-white/15 cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
              <AppSlider
                ariaLabel="Largura horizontal dos compassos"
                min={selection ? 40 : 55}
                max={selection ? 200 : 160}
                step={5}
                value={Math.max(selection ? 40 : 55, Math.min(selection ? 200 : 160, widthPct))}
                onChange={(val) => {
                  if (selection) {
                    const updates: Array<{ measureIndex: number; widthScale: number }> = [];
                    for (let i = selStart; i <= selEnd; i++) {
                      updates.push({ measureIndex: i, widthScale: val / 100 });
                    }
                    setMeasureWidthScales(updates, true);
                  } else {
                    updateMeta({ measureWidthScale: val / 100 });
                  }
                }}
              />
            </div>
          );
        })()}

        <div className="flex items-center justify-between">
          <span className="text-[11.5px] text-neutral-300">Estilo</span>
          <div className="flex gap-1">
            {(
              [
                { id: 'ireal', label: 'iReal' },
                { id: 'mpb', label: 'MPB' },
                { id: 'literal', label: 'Lit.' },
              ] as Array<{ id: ChordStyle; label: string }>
            ).map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => updateMeta({ chordStyle: st.id })}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                  song.meta.chordStyle === st.id
                    ? 'bg-amber-400 text-neutral-950 font-semibold'
                    : 'bg-[#262626] text-neutral-300 ring-1 ring-white/8 hover:bg-white/10'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Musical Symbol Palette — larger 6-per-row engraving buttons + descriptive actions */}
      <div className="mt-2.5 pt-2.5 border-t border-white/10">
        {/* Current target indicator */}
        <div className="mb-1.5 flex items-center justify-between text-[10.5px] text-neutral-400">
          <span>
            {selection ? (
              meterStartIdx === meterEndIdx ? (
                <>
                  Compasso <strong className="text-sky-300">{meterStartIdx + 1}</strong> selecionado
                </>
              ) : (
                <>
                  Compassos{' '}
                  <strong className="text-sky-300">
                    {meterStartIdx + 1}–{(meterEndIdx ?? meterStartIdx) + 1}
                  </strong>{' '}
                  selecionados
                </>
              )
            ) : (
              <>
                Compasso <strong className="text-neutral-200">{mIdx + 1}</strong> · Tempo{' '}
                <strong className="text-neutral-200">{cursor.slotIndex + 1}</strong>
              </>
            )}
          </span>
        </div>

        {/* Standardized, descriptive action rows: Fórmula de compasso & Quebra de linha */}
        <div className="mb-2.5 space-y-1.5">
          <div className="w-full [&>div]:w-full">
            <AppSelect
              ariaLabel="Mudança de compasso neste compasso"
              title={
                selection
                  ? 'Alterar fórmula de compasso somente na seleção (volta automaticamente ao original no próximo compasso)'
                  : mIdx === 0
                    ? 'Fórmula de compasso inicial'
                    : 'Inserir mudança de fórmula de compasso a partir deste compasso'
              }
              value={meterOverrideLabel}
              displayLabel={
                meterOverrideLabel
                  ? `Fórmula de compasso · ${meterOverrideLabel}`
                  : 'Fórmula de compasso'
              }
              leading={<TimeSigIcon className="h-4 w-4 shrink-0" />}
              highlighted={Boolean(meterOverrideLabel)}
              placement="top"
              align="right"
              menuWidthClass="w-[216px]"
              triggerClassName={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold outline-none transition cursor-pointer select-none ${
                meterOverrideLabel
                  ? 'bg-amber-400 text-neutral-950 ring-1 ring-amber-300/80 hover:bg-amber-300'
                  : 'bg-[#262626] text-neutral-200 ring-1 ring-white/10 hover:bg-[#303030] hover:text-white'
              }`}
              onChange={(val) => {
                if (!val) {
                  setMeasureTimeSignature(meterStartIdx, undefined, meterEndIdx);
                  return;
                }
                const found = TIME_SIGNATURES.find((t) => t.label === val);
                if (found) setMeasureTimeSignature(meterStartIdx, found.value, meterEndIdx);
              }}
              groups={[
                ...(meterOverrideLabel
                  ? [
                      {
                        columns: 1 as const,
                        options: [{ value: '', label: 'Remover mudança (usar padrão)' }],
                      },
                    ]
                  : []),
                {
                  label: selection
                    ? 'Aplicar apenas na seleção'
                    : mIdx === 0
                      ? 'Fórmula inicial'
                      : `A partir do compasso ${mIdx + 1}`,
                  columns: 3,
                  options: TIME_SIGNATURES.map((t) => ({ value: t.label, label: t.label })),
                },
              ]}
            />
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              aria-label="Quebra de linha"
              aria-pressed={lineBreakState.active}
              title={
                lineBreakState.sectionLabel
                  ? lineBreakState.active
                    ? `Quebra de linha automática ${
                        lineBreakState.isBeforeCurrent ? 'antes' : 'para'
                      } a seção [${lineBreakState.sectionLabel}] — clique para desativar`
                    : `Quebra automática da seção [${lineBreakState.sectionLabel}] desativada — clique para reativar`
                  : 'Forçar quebra de linha após este compasso'
              }
              onClick={() => toggleLineBreakAfter(mIdx)}
              className={`flex flex-col gap-1 rounded-lg px-2 py-1.5 text-left transition cursor-pointer select-none ${
                lineBreakState.active
                  ? 'bg-amber-400 text-neutral-950 ring-1 ring-amber-300/80 hover:bg-amber-300'
                  : 'bg-[#262626] text-neutral-200 ring-1 ring-white/10 hover:bg-[#303030] hover:text-white'
              }`}
            >
              <div className="flex w-full items-center justify-between gap-1">
                <CornerDownLeft className="h-3.5 w-3.5 shrink-0" />
                <span
                  className={`rounded px-1.5 py-[1px] text-[9px] font-bold ${
                    lineBreakState.active
                      ? 'bg-neutral-950/20 text-neutral-950'
                      : 'bg-white/8 text-neutral-400'
                  }`}
                >
                  {lineBreakState.active
                    ? lineBreakState.isAutoSectionBreak
                      ? 'Auto'
                      : 'Ativa'
                    : 'Off'}
                </span>
              </div>
              <span className="text-[11px] font-semibold leading-tight">Quebra de linha</span>
            </button>

            <button
              type="button"
              aria-label="Quebra de página"
              aria-pressed={Boolean(currentMeasure?.pageBreakAfter)}
              title="Forçar quebra de página após este compasso"
              onClick={() => togglePageBreakAfter(mIdx)}
              className={`flex flex-col gap-1 rounded-lg px-2 py-1.5 text-left transition cursor-pointer select-none ${
                currentMeasure?.pageBreakAfter
                  ? 'bg-amber-400 text-neutral-950 ring-1 ring-amber-300/80 hover:bg-amber-300'
                  : 'bg-[#262626] text-neutral-200 ring-1 ring-white/10 hover:bg-[#303030] hover:text-white'
              }`}
            >
              <div className="flex w-full items-center justify-between gap-1">
                <SeparatorHorizontal className="h-3.5 w-3.5 shrink-0" />
                <span
                  className={`rounded px-1.5 py-[1px] text-[9px] font-bold ${
                    currentMeasure?.pageBreakAfter
                      ? 'bg-neutral-950/20 text-neutral-950'
                      : 'bg-white/8 text-neutral-400'
                  }`}
                >
                  {currentMeasure?.pageBreakAfter ? 'Ativa' : 'Off'}
                </span>
              </div>
              <span className="text-[11px] font-semibold leading-tight">Quebra de página</span>
            </button>
          </div>
        </div>

        {/* 6-Column Musical Symbol Grid with authentic SVG engraving assets */}
        <div ref={navPopoverRef} className="relative space-y-1.5">
          {/* Row 1 (6 cols): Barlines & Repeats */}
          <div className="grid grid-cols-6 gap-1.5">
            <button
              type="button"
              title="Barra simples esquerda"
              aria-label="Barra simples esquerda"
              aria-pressed={effectiveLeftBarline === 'single'}
              onClick={() => setMeasureLeftBarline(mIdx, 'single')}
              className={`${palBtn} ${
                effectiveLeftBarline === 'single' ? '!bg-amber-400 !text-neutral-950' : ''
              }`}
            >
              <BarlineSingleIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              title="Barra dupla esquerda"
              aria-label="Barra dupla esquerda"
              aria-pressed={effectiveLeftBarline === 'double'}
              onClick={() => setMeasureLeftBarline(mIdx, 'double')}
              className={`${palBtn} ${
                effectiveLeftBarline === 'double' ? '!bg-amber-400 !text-neutral-950' : ''
              }`}
            >
              <BarlineDoubleLeftIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              title="Barra dupla direita"
              aria-label="Barra dupla direita"
              aria-pressed={effectiveRightBarline === 'double'}
              onClick={() => setMeasureRightBarline(mIdx, 'double')}
              className={`${palBtn} ${
                effectiveRightBarline === 'double' ? '!bg-amber-400 !text-neutral-950' : ''
              }`}
            >
              <BarlineDoubleRightIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              title="Barra final"
              aria-label="Barra final"
              aria-pressed={effectiveRightBarline === 'final'}
              onClick={() => setMeasureRightBarline(mIdx, 'final')}
              className={`${palBtn} ${
                effectiveRightBarline === 'final' ? '!bg-amber-400 !text-neutral-950' : ''
              }`}
            >
              <BarlineFinalIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              title="Retornello início (Atalho: : na metade esquerda)"
              aria-label="Retornello início"
              aria-pressed={effectiveLeftBarline === 'repeat-start'}
              onClick={() => setMeasureLeftBarline(mIdx, 'repeat-start')}
              className={`${palBtn} ${
                effectiveLeftBarline === 'repeat-start' ? '!bg-amber-400 !text-neutral-950' : ''
              }`}
            >
              <RepeatStartIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              title="Retornello fim — clique para escolher 2x, 3x, 4x ou mais repetições (Atalho: : na metade direita)"
              aria-label="Retornello fim"
              aria-pressed={effectiveRightBarline === 'repeat-end'}
              aria-expanded={navJumpPopover === 'repeat-end'}
              onClick={openRepeatEndPopover}
              className={`${palBtn} ${
                effectiveRightBarline === 'repeat-end' || navJumpPopover === 'repeat-end'
                  ? '!bg-amber-400 !text-neutral-950'
                  : ''
              }`}
            >
              <RepeatEndIcon className="h-5 w-5" />
            </button>
          </div>

          {/* Row 2 (6 cols): Repeat signs, N.C., Fermata, Diamond, Secondary chord */}
          <div className="grid grid-cols-6 gap-1.5">
            <button
              type="button"
              title="Repetir 1 compasso (Atalho: %)"
              aria-label="Repetir 1 compasso"
              aria-pressed={isOneBarRepeat}
              onClick={applyQuickOneBarRepeat}
              className={`${palBtn} ${isOneBarRepeat ? '!bg-amber-400 !text-neutral-950' : ''}`}
            >
              <OneBarRepeatIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              title="Repetir 2 compassos (Atalho: x)"
              aria-label="Repetir 2 compassos"
              aria-pressed={isTwoBarRepeat}
              onClick={applyQuickTwoBarRepeat}
              className={`${palBtn} ${isTwoBarRepeat ? '!bg-amber-400 !text-neutral-950' : ''}`}
            >
              <TwoBarRepeatIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              title="Sem acorde — N.C. (Atalho: n)"
              aria-label="Sem acorde N.C."
              aria-pressed={isNoChord}
              onClick={applyQuickNoChord}
              className={`${palBtn} text-[11px] font-bold tracking-tight ${
                isNoChord ? '!bg-amber-400 !text-neutral-950' : ''
              }`}
            >
              N.C.
            </button>
            <button
              type="button"
              title="Fermata"
              aria-label="Fermata"
              aria-pressed={isFermata}
              onClick={() => toggleSlotCue('fermata')}
              className={`${palBtn} ${isFermata ? '!bg-amber-400 !text-neutral-950' : ''}`}
            >
              <FermataIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              title="Nota longa / Diamond"
              aria-label="Nota longa"
              aria-pressed={isDiamond}
              onClick={() => toggleSlotCue('diamond')}
              className={`${palBtn} ${isDiamond ? '!bg-amber-400 !text-neutral-950' : ''}`}
            >
              <DiamondIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              title="Acorde secundário acima do compasso (Atalho: Ctrl+K)"
              aria-label="Inserir acorde secundário"
              onClick={() => startSecondaryChordEdit()}
              className={`${palBtn} ${
                currentMeasure?.slots[cursor.slotIndex]?.secondaryChord
                  ? '!bg-amber-400 !text-neutral-950'
                  : ''
              }`}
            >
              <SecondaryChordIcon className="h-5 w-5" />
            </button>
          </div>

          {/* Row 3 (6 cols): Musical Navigation — Segno, Coda, To Coda, D.S., D.C., Fine */}
          <div className="grid grid-cols-6 gap-1.5">
            <button
              type="button"
              title="Segno"
              aria-label="Segno"
              onClick={() => toggleMeasureNavMarker(mIdx, 'segno')}
              className={`${navBtn} ${
                currentMeasure?.navMarkers?.includes('segno')
                  ? '!bg-amber-400 !text-neutral-950'
                  : ''
              }`}
            >
              <SegnoIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              title="Coda"
              aria-label="Coda"
              onClick={() => toggleMeasureNavMarker(mIdx, 'coda')}
              className={`${navBtn} ${
                currentMeasure?.navMarkers?.includes('coda')
                  ? '!bg-amber-400 !text-neutral-950'
                  : ''
              }`}
            >
              <CodaIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              title="To Coda"
              aria-label="To Coda"
              onClick={() => toggleMeasureNavMarker(mIdx, 'to-coda')}
              className={`${navBtn} gap-0.5 text-[10px] font-bold ${
                currentMeasure?.navMarkers?.includes('to-coda')
                  ? '!bg-amber-400 !text-neutral-950'
                  : ''
              }`}
            >
              <span>To</span>
              <CodaIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="D.S. (Dal Segno: al Fine, al Coda, 2x–4x)"
              aria-label="D.S."
              aria-expanded={navJumpPopover === 'ds'}
              onClick={() => openNavJumpPopover('ds')}
              className={`${navBtn} text-[11px] font-bold italic ${
                activeDsMarker || navJumpPopover === 'ds' ? '!bg-amber-400 !text-neutral-950' : ''
              }`}
            >
              D.S.
            </button>
            <button
              type="button"
              title="D.C. (Da Capo: al Fine, al Coda, 2x–4x)"
              aria-label="D.C."
              aria-expanded={navJumpPopover === 'dc'}
              onClick={() => openNavJumpPopover('dc')}
              className={`${navBtn} text-[11px] font-bold italic ${
                activeDcMarker || navJumpPopover === 'dc' ? '!bg-amber-400 !text-neutral-950' : ''
              }`}
            >
              D.C.
            </button>
            <button
              type="button"
              title="Fine"
              aria-label="Fine"
              onClick={() => toggleMeasureNavMarker(mIdx, 'fine')}
              className={`${navBtn} text-[11px] font-bold italic ${
                currentMeasure?.navMarkers?.includes('fine')
                  ? '!bg-amber-400 !text-neutral-950'
                  : ''
              }`}
            >
              Fine
            </button>
          </div>

          {/* Row 4 (6 cols): Volta brackets 1., 2., 3., 4., 5., 6. — multi-toggle for grouped endings (e.g. 1. 2. 3.) */}
          <div className="grid grid-cols-6 gap-1.5">
            {([1, 2, 3, 4, 5, 6] as const).map((v) => {
              const active = getMeasureVoltas(currentMeasure).includes(v);
              return (
                <button
                  key={v}
                  type="button"
                  title={`Casa ${v} (Atalho: Alt+${v} · selecione mais de uma para agrupar, ex: 1. 2. 3.)`}
                  aria-label={`Casa ${v}`}
                  aria-pressed={active}
                  onClick={() => setMeasureVolta(mIdx, v)}
                  className={`${palBtn} px-1 ${
                    active ? '!bg-amber-400 !text-neutral-950' : ''
                  }`}
                >
                  <VoltaIcon num={v} className="h-5 w-8" />
                </button>
              );
            })}
          </div>

          {/* Row 5 (6 cols): Main Section badges — In, A, B, C, D, E */}
          <div className="grid grid-cols-6 gap-1.5">
            {(['In', 'A', 'B', 'C', 'D', 'E'] as const).map((sec) => {
              const isActive = currentMeasure?.section?.toUpperCase() === sec.toUpperCase();
              const shortcutKey = sec === 'In' ? 'I' : sec;
              return (
                <button
                  key={sec}
                  type="button"
                  aria-label={`Seção ${sec}`}
                  aria-pressed={isActive}
                  title={`Seção ${sec} (Atalho: Alt+${shortcutKey} · clique novamente para remover)`}
                  onClick={() => triggerSectionMarker(sec)}
                  className={`flex h-9 items-center justify-center rounded-lg text-[12.5px] font-bold ring-1 transition cursor-pointer select-none ${
                    isActive
                      ? 'bg-amber-400 text-neutral-950 ring-amber-300 shadow-xs'
                      : 'bg-[#1c1c1c] text-white ring-white/15 hover:bg-amber-400 hover:text-neutral-950'
                  }`}
                >
                  {sec}
                </button>
              );
            })}
          </div>

          {/* Row 6 (6 cols): V (Verso), END, ø, and 3 vertical row spacing levels */}
          <div className="grid grid-cols-6 gap-1.5">
            {(() => {
              const isActiveV = currentMeasure?.section?.toUpperCase() === 'V';
              return (
                <button
                  type="button"
                  aria-label="Seção V"
                  aria-pressed={isActiveV}
                  title="Seção V (Atalho: Alt+V · clique novamente para remover)"
                  onClick={() => triggerSectionMarker('V')}
                  className={`flex h-9 items-center justify-center rounded-lg text-[12.5px] font-bold ring-1 transition cursor-pointer select-none ${
                    isActiveV
                      ? 'bg-amber-400 text-neutral-950 ring-amber-300 shadow-xs'
                      : 'bg-[#1c1c1c] text-white ring-white/15 hover:bg-amber-400 hover:text-neutral-950'
                  }`}
                >
                  V
                </button>
              );
            })()}
            <button
              type="button"
              title="END / Final"
              aria-label="END"
              onClick={() => toggleMeasureNavMarker(mIdx, 'end')}
              className={`${navBtn} text-[10.5px] font-bold tracking-tight ${
                currentMeasure?.navMarkers?.includes('end')
                  ? '!bg-amber-400 !text-neutral-950'
                  : ''
              }`}
            >
              END
            </button>
            <button
              type="button"
              title="Meio-diminuto ø (Atalho: Option+O)"
              aria-label="Meio-diminuto"
              onClick={() => appendCharToCurrentSlot('ø')}
              className={`${navBtn} text-[14px] font-semibold`}
            >
              ø
            </button>
            {([1, 2, 3] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                title={
                  lvl === 1
                    ? 'Adicionar espaçamento pequeno acima desta linha'
                    : lvl === 2
                      ? 'Adicionar espaçamento médio acima desta linha'
                      : 'Adicionar espaçamento grande acima desta linha'
                }
                aria-label={`Espaçamento acima nível ${lvl}`}
                onClick={() => setRowSpaceAbove(lvl)}
                className={`${navBtn} ${
                  currentRowSpaceAbove === lvl ? '!bg-amber-400 !text-neutral-950' : ''
                }`}
              >
                <SpaceAboveIcon level={lvl} className="h-5 w-6" />
              </button>
            ))}
          </div>

          {/* Popovers for Repeat-End & D.S. / D.C. */}
          {navJumpPopover === 'repeat-end' && (
            <div
              role="dialog"
              aria-label="Repetições do retornello final"
              className="absolute bottom-[calc(100%+8px)] right-0 z-50 w-[224px] rounded-xl bg-[#222222]/98 p-2.5 text-neutral-100 shadow-2xl ring-1 ring-white/15 backdrop-blur-md"
            >
              <div className="mb-2 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
                  <RepeatEndIcon className="h-4 w-4" />
                  <span>Retornello final</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setMeasureRepeatEnd(mIdx, null);
                    setNavJumpPopover(null);
                  }}
                  className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-rose-500/80 hover:text-white transition cursor-pointer"
                >
                  Remover
                </button>
              </div>

              <div className="mb-1.5 text-[10px] font-medium text-neutral-400">
                Quantidade de vezes
              </div>
              <div className="grid grid-cols-3 gap-1">
                {([2, 3, 4] as const).map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() => {
                      setMeasureRepeatEnd(mIdx, cnt);
                      setNavJumpPopover(null);
                    }}
                    className={`rounded-md py-1.5 text-[11px] font-semibold transition cursor-pointer ${
                      (currentMeasure?.repeatCount ?? 2) === cnt
                        ? 'bg-amber-400 text-neutral-950'
                        : 'bg-[#333333] text-neutral-200 hover:bg-amber-400/20 hover:text-amber-200'
                    }`}
                  >
                    {cnt}x
                  </button>
                ))}
              </div>

              <form
                className="mt-2 flex items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = parseInt(customRepeatInput.replace(/\D/g, ''), 10);
                  if (Number.isFinite(parsed) && parsed >= 2) {
                    setMeasureRepeatEnd(mIdx, parsed);
                    setNavJumpPopover(null);
                  }
                }}
              >
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="Mais repetições"
                  placeholder="Outro (ex: 5)"
                  value={customRepeatInput}
                  onChange={(e) => setCustomRepeatInput(e.target.value.replace(/\D/g, ''))}
                  className="flex-1 rounded-md bg-[#1a1a1a] px-2 py-1 text-[11px] text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/10 focus:ring-amber-400"
                />
                <button
                  type="submit"
                  className="rounded-md bg-amber-400 px-2 py-1 text-[11px] font-semibold text-neutral-950 hover:bg-amber-300 transition cursor-pointer"
                >
                  OK
                </button>
              </form>
            </div>
          )}

          {(navJumpPopover === 'ds' || navJumpPopover === 'dc') && (
            <div
              role="dialog"
              aria-label={navJumpPopover === 'ds' ? 'Opções de D.S.' : 'Opções de D.C.'}
              className="absolute bottom-[calc(100%+8px)] right-0 z-50 w-[224px] rounded-xl bg-[#222222]/98 p-2.5 text-neutral-100 shadow-2xl ring-1 ring-white/15 backdrop-blur-md"
            >
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-amber-300">
                  {navJumpPopover === 'ds' ? 'D.S. (Dal Segno)' : 'D.C. (Da Capo)'}
                </span>
                {((navJumpPopover === 'ds' && activeDsMarker) ||
                  (navJumpPopover === 'dc' && activeDcMarker)) && (
                  <button
                    type="button"
                    onClick={() => {
                      setMeasureNavJump(mIdx, null);
                      setNavJumpPopover(null);
                    }}
                    className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-rose-500/80 hover:text-white transition cursor-pointer"
                  >
                    Remover
                  </button>
                )}
              </div>

              <div className="space-y-1">
                {(
                  [
                    {
                      marker: (navJumpPopover === 'ds' ? 'ds-al-fine' : 'dc-al-fine') as
                        | 'ds-al-fine'
                        | 'dc-al-fine',
                      label: `${navJumpPopover === 'ds' ? 'D.S.' : 'D.C.'} al Fine`,
                    },
                    {
                      marker: (navJumpPopover === 'ds' ? 'ds-al-coda' : 'dc-al-coda') as
                        | 'ds-al-coda'
                        | 'dc-al-coda',
                      label: `${navJumpPopover === 'ds' ? 'D.S.' : 'D.C.'} al Coda`,
                    },
                    {
                      marker: navJumpPopover as 'ds' | 'dc',
                      label:
                        navJumpPopover === 'ds'
                          ? 'D.S. (até este ponto)'
                          : 'D.C. (até este ponto)',
                    },
                  ] as const
                ).map((opt) => {
                  const isSelected = currentMeasure?.navMarkers?.includes(opt.marker);
                  return (
                    <button
                      key={opt.marker}
                      type="button"
                      onClick={() => {
                        setMeasureNavJump(mIdx, opt.marker, navJumpRepeat);
                        setNavJumpPopover(null);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium transition cursor-pointer ${
                        isSelected
                          ? 'bg-amber-400 text-neutral-950 font-semibold'
                          : 'bg-[#333333] text-neutral-100 hover:bg-amber-400/20 hover:text-amber-200'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {navJumpRepeat > 1 && (
                        <span
                          className={`rounded px-1 text-[10px] font-bold ${
                            isSelected
                              ? 'bg-neutral-950/20 text-neutral-950'
                              : 'bg-amber-400/20 text-amber-300'
                          }`}
                        >
                          {navJumpRepeat}x
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="mt-2.5 border-t border-white/10 pt-2">
                <div className="mb-1 text-[10px] font-medium text-neutral-400">
                  Repetições (voltas)
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {([1, 2, 3, 4] as const).map((cnt) => (
                    <button
                      key={cnt}
                      type="button"
                      onClick={() => {
                        setNavJumpRepeat(cnt);
                        const existing =
                          navJumpPopover === 'ds' ? activeDsMarker : activeDcMarker;
                        if (existing) {
                          setMeasureNavJump(
                            mIdx,
                            existing as
                              | 'ds'
                              | 'dc'
                              | 'ds-al-coda'
                              | 'dc-al-coda'
                              | 'ds-al-fine'
                              | 'dc-al-fine',
                            cnt,
                          );
                        }
                      }}
                      className={`rounded-md py-1 text-[11px] font-semibold transition cursor-pointer ${
                        navJumpRepeat === cnt
                          ? 'bg-amber-400 text-neutral-950'
                          : 'bg-[#333333] text-neutral-300 hover:bg-white/15'
                      }`}
                    >
                      {cnt}x
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
