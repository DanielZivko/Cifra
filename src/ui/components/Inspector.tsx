import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useCifraStore } from '../../store/useCifraStore';
import { GENRE_TEMPLATES, getSetlistEntries } from '../../core/model/defaults';
import {
  detectSongKey,
  getSongWrittenKey,
  KEY_OPTIONS,
  MINOR_KEY_OPTIONS,
} from '../../core/chord/chordEngine';
import { layoutSongScene } from '../../core/render/layoutEngine';
import { recordTapTempoClick } from '../../core/sync/tapTempo';
import type { ChordStyle, TimeSignature } from '../../core/model/types';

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

/** Authentic musical Coda vector icon (crosshairs extending cleanly outside oval) */
const CodaIcon: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <ellipse cx="10" cy="10" rx="5.2" ry="6.2" stroke="currentColor" strokeWidth="1.7" />
    <line x1="10" y1="1.6" x2="10" y2="18.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <line x1="2.2" y1="10" x2="17.8" y2="10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

/** Authentic musical Segno vector icon (calligraphic S + diagonal slash + two side dots) */
const SegnoIcon: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <path
      d="M13.3 5.2C12.3 3.4 9.0 3.2 7.6 4.9C6.4 6.3 7.2 8.2 9.7 9.4C12.3 10.6 13.6 12.2 12.6 14.4C11.7 16.4 8.2 16.8 6.7 14.8"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
    <circle cx="13.5" cy="5.5" r="1.0" fill="currentColor" />
    <circle cx="6.5" cy="14.5" r="1.0" fill="currentColor" />
    <line x1="4.2" y1="16.4" x2="15.8" y2="3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="4.8" cy="9.4" r="1.35" fill="currentColor" />
    <circle cx="15.2" cy="10.6" r="1.35" fill="currentColor" />
  </svg>
);

/** Authentic musical Fermata vector icon (clean arch + centered dot) */
const FermataIcon: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <path
      d="M3 13.5C4.5 6.8 15.5 6.8 17 13.5"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
    <circle cx="10" cy="12.6" r="1.5" fill="currentColor" />
  </svg>
);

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
  const appendCharToCurrentSlot = useCifraStore((s) => s.appendCharToCurrentSlot);

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );

  const mIdx = cursor.measureIndex;
  const currentMeasure = song.measures[mIdx];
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
    () =>
      activeSetlist
        ? getSetlistEntries(activeSetlist, songs).find((e) => e.song.id === song.id)?.entry
        : undefined,
    [activeSetlist, songs, song.id],
  );
  const [keyChangeMode, setKeyChangeMode] = useState<'nominal' | 'transpose'>('transpose');

  // Tap Tempo state (average of last 4 clicks; resets after 2s idle) + subtle visual beat blinker
  const tapTimestampsRef = useRef<number[]>([]);
  const [blinkEnabled, setBlinkEnabled] = useState(true);
  const [beatFlash, setBeatFlash] = useState(false);
  const [blinkEpoch, setBlinkEpoch] = useState(0);
  const bpm = song.meta.bpm;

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

  // Reset tap history when switching songs
  useEffect(() => {
    tapTimestampsRef.current = [];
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
    'flex h-7 items-center justify-center rounded-[5px] bg-[#5a5a5a] text-[11px] font-semibold text-neutral-100 hover:bg-amber-500 hover:text-neutral-950 active:scale-95 transition select-none';

  return (
    <aside className="flex h-full w-[256px] shrink-0 flex-col justify-between rounded-2xl bg-[#383838] p-4 text-neutral-200 shadow-inner overflow-y-auto">
      {/* Top Metadata Fields matching the sketch */}
      <div className="space-y-3">
        <div>
          <label className="mb-1 block text-xs text-neutral-300">Título</label>
          <input
            type="text"
            value={song.meta.title}
            onChange={(e) => updateMeta({ title: e.target.value })}
            placeholder="Nome da música"
            className="w-full rounded-lg bg-[#272727] px-3 py-1.5 text-[13px] text-neutral-100 outline-none ring-1 ring-white/5 focus:ring-amber-400/60"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs text-neutral-300">Autor</label>
          <input
            type="text"
            value={song.meta.composer}
            onChange={(e) => updateMeta({ composer: e.target.value })}
            placeholder="Compositor / Intérprete"
            className="w-full rounded-lg bg-[#272727] px-3 py-1.5 text-[13px] text-neutral-100 outline-none ring-1 ring-white/5 focus:ring-amber-400/60"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs text-neutral-300">Arranjador</label>
          <input
            type="text"
            value={song.meta.arranger}
            onChange={(e) => updateMeta({ arranger: e.target.value })}
            placeholder="Ex: Daniel Zivko"
            className="w-full rounded-lg bg-[#272727] px-3 py-1.5 text-[13px] text-neutral-100 outline-none ring-1 ring-white/5 focus:ring-amber-400/60"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs text-neutral-300">Gênero</label>
          <input
            type="text"
            list="cifra-genres"
            value={song.meta.genre}
            onChange={(e) => updateMeta({ genre: e.target.value })}
            placeholder="Samba, Jazz, MPB..."
            className="w-full rounded-lg bg-[#272727] px-3 py-1.5 text-[13px] text-neutral-100 outline-none ring-1 ring-white/5 focus:ring-amber-400/60"
          />
          <datalist id="cifra-genres">
            {GENRE_TEMPLATES.map((g) => (
              <option key={g.genre} value={g.genre} />
            ))}
          </datalist>
        </div>

        {/* BPM + subtle visual pulse LED + 4-click Tap Tempo (2s auto-reset) */}
        <div className="flex items-center justify-between pt-0.5">
          <span className="text-xs text-neutral-300">BPM</span>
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
                className="flex h-6 w-6 items-center justify-center rounded-full bg-[#272727] ring-1 ring-white/5 hover:ring-amber-400/40 transition"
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
              value={bpm ? String(bpm) : ''}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, '');
                if (!digits) {
                  updateMeta({ bpm: undefined });
                  return;
                }
                const parsed = Math.min(320, Number(digits));
                updateMeta({ bpm: parsed > 0 ? parsed : undefined });
              }}
              placeholder="---"
              aria-label="BPM"
              className="w-[56px] rounded-lg bg-[#272727] px-2 py-1 text-center font-mono text-xs font-semibold text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/10 focus:ring-amber-400/60"
            />
            <button
              type="button"
              onClick={handleTapTempo}
              title="Tap Tempo (média dos últimos 4 cliques · reinicia após 2s sem clicar)"
              className="rounded-lg bg-[#2a2a2a] px-2.5 py-1 text-[11px] font-semibold text-neutral-200 ring-1 ring-white/10 hover:bg-amber-400 hover:text-neutral-950 active:scale-95 transition select-none"
            >
              Tap
            </button>
          </div>
        </div>

        {/* Tonalidade da cifra (Auto / Nominal / Transpor) + Tom na Setlist */}
        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between gap-1">
            <span
              className="text-xs text-neutral-300"
              title="Tonalidade escrita na cifra (C padrão se vazia; selecione Nominal para só renomear ou Transpor para transpor os acordes)"
            >
              Tom{' '}
              <span className="text-[10px] text-neutral-400">
                ({writtenKey.isAuto ? 'Auto' : 'Manual'})
              </span>
            </span>
            <div className="flex items-center gap-1">
              <div
                className="flex rounded-md bg-[#232323] p-0.5 text-[9.5px]"
                role="group"
                aria-label="Modo de alteração da tonalidade"
              >
                <button
                  type="button"
                  title="Altera apenas o rótulo da tonalidade sem mudar os acordes escritos"
                  onClick={() => setKeyChangeMode('nominal')}
                  className={`rounded px-1.5 py-0.5 font-medium transition ${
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
                  className={`rounded px-1.5 py-0.5 font-medium transition ${
                    keyChangeMode === 'transpose'
                      ? 'bg-amber-400 text-neutral-950 font-semibold'
                      : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  Transpor
                </button>
              </div>
              <select
                aria-label="Tonalidade da música"
                value={writtenKey.isAuto ? '__auto__' : writtenKey.label}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '__auto__') {
                    setSongWrittenKey(undefined, 'nominal');
                  } else {
                    setSongWrittenKey(val, keyChangeMode);
                  }
                }}
                className="rounded-lg bg-[#272727] px-2 py-1 text-xs font-semibold text-neutral-100 outline-none ring-1 ring-white/10 focus:ring-amber-400/60 cursor-pointer"
              >
                <option value="__auto__">Auto ({autoKey.label})</option>
                <optgroup label="Maiores">
                  {KEY_OPTIONS.map((k) => (
                    <option key={k.label} value={k.label}>
                      {k.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Menores">
                  {MINOR_KEY_OPTIONS.map((k) => (
                    <option key={k.label} value={k.label}>
                      {k.label}
                    </option>
                  ))}
                </optgroup>
              </select>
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
              <select
                aria-label="Tonalidade na playlist"
                value={activePlaylistEntry.targetKey ?? ''}
                onChange={(e) =>
                  setPlaylistEntryKey(activeSetlist.id, song.id, e.target.value || undefined)
                }
                className={`rounded px-2 py-0.5 text-[11px] font-bold outline-none cursor-pointer transition ${
                  activePlaylistEntry.targetKey && activePlaylistEntry.targetKey !== writtenKey.label
                    ? 'bg-amber-400 text-neutral-950'
                    : 'bg-[#202020] text-neutral-200'
                }`}
              >
                <option value="">Original ({writtenKey.label})</option>
                <optgroup label="Maiores">
                  {KEY_OPTIONS.map((k) => (
                    <option key={k.label} value={k.label}>
                      {k.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Menores">
                  {MINOR_KEY_OPTIONS.map((k) => (
                    <option key={k.label} value={k.label}>
                      {k.label}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
          )}
        </div>

        {/* Compasso row (matching sketch pill!) */}
        <div className="flex items-center justify-between pt-1">
          <span className="text-xs text-neutral-300">Compasso</span>
          <select
            value={currentTsLabel}
            onChange={(e) => {
              const found = TIME_SIGNATURES.find((t) => t.label === e.target.value);
              if (found) changeTimeSignature(found.value);
            }}
            className="rounded-lg bg-[#272727] px-3 py-1 text-xs font-semibold text-neutral-100 outline-none ring-1 ring-white/10 focus:ring-amber-400/60 cursor-pointer"
          >
            {TIME_SIGNATURES.map((t) => (
              <option key={t.label} value={t.label}>
                {t.label}
              </option>
            ))}
          </select>
        </div>

        {/* Bars per system + Visual Chord Dialect */}
        <div className="flex items-center justify-between">
          <span className="text-xs text-neutral-300">Comp./linha</span>
          <div className="flex gap-1">
            {[4, 6, 8].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => updateMeta({ barsPerSystem: n })}
                className={`rounded-md px-2 py-0.5 text-xs font-semibold transition ${
                  song.meta.barsPerSystem === n
                    ? 'bg-amber-400 text-neutral-950'
                    : 'bg-[#272727] text-neutral-300 hover:bg-white/10'
                }`}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        {/* Global horizontal measure width slider */}
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span
              className="text-xs text-neutral-300"
              title="Largura horizontal geral dos compassos (você também pode arrastar qualquer barra na folha!)"
            >
              Largura
            </span>
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[11px] text-neutral-300">
                {Math.round((song.meta.measureWidthScale ?? 1.0) * 100)}%
              </span>
              {((song.meta.measureWidthScale ?? 1.0) !== 1.0 ||
                song.measures.some((m) => m.widthScale !== undefined)) && (
                <button
                  type="button"
                  onClick={resetAllMeasureWidths}
                  title="Restaurar largura padrão de todos os compassos"
                  className="rounded bg-[#272727] px-1.5 py-0.5 text-[10px] text-amber-300 hover:bg-white/15"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
          <input
            type="range"
            min={55}
            max={160}
            step={5}
            value={Math.round((song.meta.measureWidthScale ?? 1.0) * 100)}
            onChange={(e) => updateMeta({ measureWidthScale: Number(e.target.value) / 100 })}
            className="h-1.5 w-full cursor-pointer accent-amber-400"
          />
        </div>

        <div className="flex items-center justify-between">
          <span className="text-xs text-neutral-300">Estilo</span>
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
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                  song.meta.chordStyle === st.id
                    ? 'bg-amber-400 text-neutral-950 font-semibold'
                    : 'bg-[#272727] text-neutral-300 hover:bg-white/10'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom 4x8 iReal Pro Symbol Palette — faithful to the user's sketch! */}
      <div className="mt-4 pt-3 border-t border-white/10">
        <div className="mb-2 flex items-center justify-between gap-1 text-[10.5px] text-neutral-400">
          <span className="truncate">
            {selection ? (
              meterStartIdx === meterEndIdx ? (
                <>
                  Comp. <strong className="text-sky-300">{meterStartIdx + 1}</strong> (sel.)
                </>
              ) : (
                <>
                  Comps.{' '}
                  <strong className="text-sky-300">
                    {meterStartIdx + 1}–{(meterEndIdx ?? meterStartIdx) + 1}
                  </strong>
                </>
              )
            ) : (
              <>
                Comp. <strong className="text-neutral-200">{mIdx + 1}</strong> · T.
                <strong className="text-neutral-200">{cursor.slotIndex + 1}</strong>
              </>
            )}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <select
              aria-label="Mudança de compasso neste compasso"
              title={
                selection
                  ? 'Alterar fórmula de compasso somente na seleção (volta automaticamente ao original no próximo compasso)'
                  : mIdx === 0
                    ? 'Fórmula de compasso inicial'
                    : 'Inserir mudança de fórmula de compasso a partir deste compasso'
              }
              value={
                meterStartMeasure?.timeSignature
                  ? `${meterStartMeasure.timeSignature.beats}/${meterStartMeasure.timeSignature.beatType}`
                  : ''
              }
              onChange={(e) => {
                const val = e.target.value;
                if (!val) {
                  setMeasureTimeSignature(meterStartIdx, undefined, meterEndIdx);
                  return;
                }
                const found = TIME_SIGNATURES.find((t) => t.label === val);
                if (found) setMeasureTimeSignature(meterStartIdx, found.value, meterEndIdx);
              }}
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold outline-none cursor-pointer transition ${
                meterStartMeasure?.timeSignature
                  ? 'bg-amber-400 text-neutral-950'
                  : 'bg-[#2a2a2a] text-neutral-300 hover:bg-white/15'
              }`}
            >
              <option value="">{!selection && mIdx === 0 ? currentTsLabel : 'Meter —'}</option>
              {TIME_SIGNATURES.map((t) => (
                <option key={t.label} value={t.label}>
                  {t.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              title="Forçar quebra de linha após este compasso"
              onClick={() => toggleLineBreakAfter(mIdx)}
              className={`rounded px-1.5 py-0.5 text-[10px] transition ${
                currentMeasure?.lineBreakAfter
                  ? 'bg-amber-400 text-neutral-950 font-semibold'
                  : 'bg-[#2a2a2a] text-neutral-300 hover:bg-white/15'
              }`}
            >
              ↵ Quebra
            </button>
          </div>
        </div>

        <div className="space-y-1">
          {/* Row 1: %, //, N.C., Fermata, Diamond, ↓, ↓↓, ↓↓↓ */}
          <div className="grid grid-cols-8 gap-1">
            <button
              type="button"
              title="Repetir 1 compasso (Atalho: %)"
              aria-label="Repetir 1 compasso"
              aria-pressed={isOneBarRepeat}
              onClick={applyQuickOneBarRepeat}
              className={`${palBtn} ${isOneBarRepeat ? '!bg-amber-400 !text-neutral-950' : ''}`}
            >
              %
            </button>
            <button
              type="button"
              title="Repetir 2 compassos (Atalho: x)"
              aria-label="Repetir 2 compassos"
              aria-pressed={isTwoBarRepeat}
              onClick={applyQuickTwoBarRepeat}
              className={`${palBtn} ${isTwoBarRepeat ? '!bg-amber-400 !text-neutral-950' : ''}`}
            >
              //
            </button>
            <button
              type="button"
              title="Sem acorde — N.C. (Atalho: n)"
              aria-label="Sem acorde N.C."
              aria-pressed={isNoChord}
              onClick={applyQuickNoChord}
              className={`${palBtn} text-[9px] ${isNoChord ? '!bg-amber-400 !text-neutral-950' : ''}`}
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
              <FermataIcon className="h-4 w-4" />
            </button>
            <button
              type="button"
              title="Nota longa / Diamond"
              aria-label="Nota longa"
              aria-pressed={isDiamond}
              onClick={() => toggleSlotCue('diamond')}
              className={`${palBtn} ${isDiamond ? '!bg-amber-400 !text-neutral-950' : ''}`}
            >
              ◇
            </button>
            <button
              type="button"
              title="Adicionar espaçamento pequeno acima desta linha (↓)"
              onClick={() => setRowSpaceAbove(1)}
              className={`${palBtn} ${
                currentRowSpaceAbove === 1 ? '!bg-amber-400 !text-neutral-950' : ''
              }`}
            >
              ↓
            </button>
            <button
              type="button"
              title="Adicionar espaçamento médio acima desta linha (↓↓)"
              onClick={() => setRowSpaceAbove(2)}
              className={`${palBtn} text-[9px] tracking-tighter ${
                currentRowSpaceAbove === 2 ? '!bg-amber-400 !text-neutral-950' : ''
              }`}
            >
              ↓↓
            </button>
            <button
              type="button"
              title="Adicionar espaçamento grande acima desta linha (↓↓↓)"
              onClick={() => setRowSpaceAbove(3)}
              className={`${palBtn} text-[8px] tracking-tighter ${
                currentRowSpaceAbove === 3 ? '!bg-amber-400 !text-neutral-950' : ''
              }`}
            >
              ↓↓↓
            </button>
          </div>

          {/* Row 2: Barlines — |, || (esq), || (dir), |], {:, :}, D.S., D.C. */}
          <div ref={navPopoverRef} className="relative">
            <div className="grid grid-cols-8 gap-1">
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
                |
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
                ‖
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
                ‖·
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
                |]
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
                &#123;:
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
                :&#125;
              </button>
              <button
                type="button"
                title="D.S. (Dal Segno: al Fine, al Coda, 2x–4x)"
                aria-label="D.S."
                aria-expanded={navJumpPopover === 'ds'}
                onClick={() => openNavJumpPopover('ds')}
                className={`${palBtn} text-[9px] ${
                  activeDsMarker || navJumpPopover === 'ds'
                    ? '!bg-amber-400 !text-neutral-950'
                    : ''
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
                className={`${palBtn} text-[9px] ${
                  activeDcMarker || navJumpPopover === 'dc'
                    ? '!bg-amber-400 !text-neutral-950'
                    : ''
                }`}
              >
                D.C.
              </button>
            </div>

            {navJumpPopover === 'repeat-end' && (
              <div
                role="dialog"
                aria-label="Repetições do retornello final"
                className="absolute bottom-[calc(100%+8px)] right-0 z-50 w-[216px] rounded-xl bg-[#252525] p-2.5 text-neutral-100 shadow-2xl ring-1 ring-white/15"
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-amber-300">
                    Retornello final (:&#125;)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setMeasureRepeatEnd(mIdx, null);
                      setNavJumpPopover(null);
                    }}
                    className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-rose-500/80 hover:text-white transition"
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
                      className={`rounded-md py-1.5 text-[11px] font-semibold transition ${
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
                    className="flex-1 rounded-md bg-[#1d1d1d] px-2 py-1 text-[11px] text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/10 focus:ring-amber-400"
                  />
                  <button
                    type="submit"
                    className="rounded-md bg-amber-400 px-2 py-1 text-[11px] font-semibold text-neutral-950 hover:bg-amber-300 transition"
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
                className="absolute bottom-[calc(100%+8px)] right-0 z-50 w-[216px] rounded-xl bg-[#252525] p-2.5 text-neutral-100 shadow-2xl ring-1 ring-white/15"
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
                      className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-rose-500/80 hover:text-white transition"
                    >
                      Remover
                    </button>
                  )}
                </div>

                {/* Complemento: al Fine / al Coda / Apenas D.S. ou D.C. */}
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
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium transition ${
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

                {/* Repetições: 1x (padrão), 2x, 3x, 4x */}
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
                        className={`rounded-md py-1 text-[11px] font-semibold transition ${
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

          {/* Row 3: Volta brackets 1., 2., 3., 4. (2 cols each = 4 wide buttons matching sketch!) */}
          <div className="grid grid-cols-4 gap-1">
            {([1, 2, 3, 4] as const).map((v) => {
              const active = currentMeasure?.volta === v;
              return (
                <button
                  key={v}
                  type="button"
                  title={`Casa ${v}`}
                  onClick={() => setMeasureVolta(mIdx, v)}
                  className={`flex h-7 items-center justify-start rounded-[5px] px-1.5 text-[10px] font-semibold transition ${
                    active
                      ? 'bg-amber-400 text-neutral-950'
                      : 'bg-[#5a5a5a] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950'
                  }`}
                >
                  <span className="border-l border-t border-current pl-1 pr-2 leading-none pt-0.5">
                    {v}.
                  </span>
                </button>
              );
            })}
          </div>

          {/* Row 4: Section badges & Navigation — [A] [B] [C] [D] [In] [V] [⊕] [𝄋] */}
          {/* Row 4: All Section badges unified together — [A] [B] [C] [D] [E] [In] [V] */}
          <div className="grid grid-cols-7 gap-1">
            {(['A', 'B', 'C', 'D', 'E', 'In', 'V'] as const).map((sec) => {
              const isActive =
                currentMeasure?.section?.toUpperCase() === sec.toUpperCase();
              const shortcutKey = sec === 'In' ? 'I' : sec;
              return (
                <button
                  key={sec}
                  type="button"
                  aria-label={`Seção ${sec}`}
                  aria-pressed={isActive}
                  title={`Seção ${sec} (Atalho: Alt+${shortcutKey} · clique novamente para remover)`}
                  onClick={() => triggerSectionMarker(sec)}
                  className={`flex h-7 items-center justify-center rounded-[5px] text-[11px] font-bold ring-1 transition ${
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

          {/* Row 5: Navigation & Extra symbols — Coda, Segno, To Coda, Fine, END, Sec., ø */}
          <div className="grid grid-cols-7 gap-1 pt-0.5">
            <button
              type="button"
              title="Coda"
              aria-label="Coda"
              onClick={() => toggleMeasureNavMarker(mIdx, 'coda')}
              className={`flex h-6 items-center justify-center rounded-[5px] transition ${
                currentMeasure?.navMarkers?.includes('coda')
                  ? 'bg-amber-400 text-neutral-950'
                  : 'bg-[#2a2a2a] text-neutral-200 hover:bg-white/15'
              }`}
            >
              <CodaIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Segno"
              aria-label="Segno"
              onClick={() => toggleMeasureNavMarker(mIdx, 'segno')}
              className={`flex h-6 items-center justify-center rounded-[5px] transition ${
                currentMeasure?.navMarkers?.includes('segno')
                  ? 'bg-amber-400 text-neutral-950'
                  : 'bg-[#2a2a2a] text-neutral-200 hover:bg-white/15'
              }`}
            >
              <SegnoIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="To Coda"
              onClick={() => toggleMeasureNavMarker(mIdx, 'to-coda')}
              className={`flex h-6 items-center justify-center gap-0.5 rounded-[5px] text-[9.5px] transition ${
                currentMeasure?.navMarkers?.includes('to-coda')
                  ? 'bg-amber-400 text-neutral-950 font-semibold'
                  : 'bg-[#2a2a2a] text-neutral-300 hover:bg-white/15'
              }`}
            >
              <span>To</span>
              <CodaIcon className="h-3 w-3" />
            </button>
            <button
              type="button"
              title="Fine"
              onClick={() => toggleMeasureNavMarker(mIdx, 'fine')}
              className={`h-6 rounded-[5px] text-[9.5px] transition ${
                currentMeasure?.navMarkers?.includes('fine')
                  ? 'bg-amber-400 text-neutral-950 font-semibold'
                  : 'bg-[#2a2a2a] text-neutral-300 hover:bg-white/15'
              }`}
            >
              Fine
            </button>
            <button
              type="button"
              title="END / Final"
              onClick={() => toggleMeasureNavMarker(mIdx, 'end')}
              className={`h-6 rounded-[5px] text-[9px] transition ${
                currentMeasure?.navMarkers?.includes('end')
                  ? 'bg-amber-400 text-neutral-950 font-semibold'
                  : 'bg-[#2a2a2a] text-neutral-300 hover:bg-white/15'
              }`}
            >
              END
            </button>
            <button
              type="button"
              title="Acorde secundário acima do compasso (Atalho: Ctrl+K)"
              onClick={() => startSecondaryChordEdit()}
              className={`h-6 rounded-[5px] text-[9.5px] transition ${
                currentMeasure?.slots[cursor.slotIndex]?.secondaryChord
                  ? 'bg-amber-400 text-neutral-950 font-semibold'
                  : 'bg-[#2a2a2a] text-neutral-300 hover:bg-white/15'
              }`}
            >
              Sec.
            </button>
            <button
              type="button"
              title="Meio-diminuto ø (Atalho: Option+O)"
              onClick={() => appendCharToCurrentSlot('ø')}
              className="h-6 rounded-[5px] bg-[#2a2a2a] text-[11px] font-semibold text-neutral-200 transition hover:bg-white/15"
            >
              ø
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
};
