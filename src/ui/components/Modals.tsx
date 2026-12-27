import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  CopyPlus,
  CornerDownLeft,
  MoreHorizontal,
  RefreshCw,
  Search,
  SeparatorHorizontal,
  ShieldCheck,
  Sparkles,
  Type,
  X,
} from 'lucide-react';
import { useCifraStore } from '../../store/useCifraStore';
import { getSongWrittenKey } from '../../core/chord/chordEngine';
import { getMeasureVoltas } from '../../core/patterns/formUnroller';
import {
  exportSongsToPdfBytes,
  sanitizeExportFilename,
  triggerDownload,
} from '../../core/pdf/pdfExporter';
import { exportToMusicXml } from '../../core/musicxml/musicXmlCodec';
import {
  BarlineDoubleLeftIcon,
  BarlineDoubleRightIcon,
  BarlineFinalIcon,
  BarlineSingleIcon,
  CodaIcon,
  DiamondIcon,
  FermataIcon,
  FlatIcon,
  OneBarRepeatIcon,
  RepeatContextualIcon,
  RepeatEndIcon,
  RepeatStartIcon,
  SecondaryChordIcon,
  SegnoIcon,
  SharpIcon,
  SpaceAboveIcon,
  TwoBarRepeatIcon,
  VoltaIcon,
} from './MusicalIcons';

/** Non-intrusive floating pill at the top of the sheet when a repeating pattern is detected */
export const LivePatternPill: React.FC = () => {
  const liveSuggestions = useCifraStore((s) => s.liveSuggestions);
  const applySuggestion = useCifraStore((s) => s.applySuggestion);
  const dismissSuggestion = useCifraStore((s) => s.dismissSuggestion);
  const setPatternModalOpen = useCifraStore((s) => s.setPatternModalOpen);

  // Prioritize macro patterns (volta, repeat, segno-coda) in the live pill
  const top = useMemo(() => {
    if (liveSuggestions.length === 0) return null;
    const macro = liveSuggestions.find(
      (s) => s.kind === 'volta-repeat' || s.kind === 'simple-repeat' || s.kind === 'segno-coda',
    );
    return macro ?? liveSuggestions[0];
  }, [liveSuggestions]);

  if (!top) return null;

  return (
    <div className="mx-auto mb-1 flex max-w-[780px] items-center justify-between gap-2 rounded-xl bg-[#2a2a2a]/95 px-3 py-1.5 text-xs text-neutral-200 ring-1 ring-amber-400/35 shadow-md">
      <div className="flex items-center gap-2 min-w-0">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span className="truncate">
          <strong className="text-amber-300">{top.title}:</strong> {top.description}
        </span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => applySuggestion(top)}
          className="rounded-lg bg-amber-400 px-2.5 py-0.5 font-semibold text-neutral-950 hover:bg-amber-300 transition"
        >
          Aplicar
        </button>
        {liveSuggestions.length > 1 && (
          <button
            type="button"
            onClick={() => setPatternModalOpen(true)}
            className="rounded-lg bg-white/10 px-2 py-0.5 text-neutral-200 hover:bg-white/20"
          >
            Ver todas ({liveSuggestions.length})
          </button>
        )}
        <button
          type="button"
          title="Ignorar sugestão"
          onClick={() => dismissSuggestion(top.id)}
          className="rounded p-0.5 text-neutral-400 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};

/** Pattern Recognition & Compaction Modal (✦) */
export const PatternCompactorModal: React.FC = () => {
  const open = useCifraStore((s) => s.patternModalOpen);
  const setOpen = useCifraStore((s) => s.setPatternModalOpen);
  const liveSuggestions = useCifraStore((s) => s.liveSuggestions);
  const dismissedSuggestionIds = useCifraStore((s) => s.dismissedSuggestionIds);
  const applySuggestion = useCifraStore((s) => s.applySuggestion);
  const dismissSuggestion = useCifraStore((s) => s.dismissSuggestion);
  const restoreDismissedSuggestions = useCifraStore((s) => s.restoreDismissedSuggestions);
  const runAutoCompact = useCifraStore((s) => s.runAutoCompact);

  const [opts, setOpts] = useState({
    oneBar: true,
    twoBar: true,
    repeats: true,
    voltas: true,
    segnoCoda: true,
  });

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 safe-area-screen backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-[#323232] p-5 text-neutral-100 shadow-2xl ring-1 ring-white/15"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold">Reconhecimento Automático de Padrões (✦)</h2>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-lg p-1 text-neutral-400 hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-3 text-xs text-neutral-400">
          O Cifra analisa sua escrita sequencial e detecta repetições locais (`%`, `//`), retornellos
          (`&#123;: :&#125;`), Casas 1–4 e macro-forma (Segno 𝄋 / Coda ⊕) preservando Ctrl+Z e a sincronia.
        </p>

        {/* Detected patterns list */}
        <div className="mb-4 max-h-56 overflow-y-auto space-y-1.5">
          {liveSuggestions.length === 0 ? (
            <div className="rounded-xl bg-[#272727] p-4 text-center text-xs text-neutral-400">
              Nenhum padrão repetitivo pendente nesta música — a cifra já está super enxuta!
            </div>
          ) : (
            liveSuggestions.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between gap-2 rounded-xl bg-[#272727] px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-amber-300">{s.title}</div>
                  <div className="text-[11px] text-neutral-400">{s.description}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => applySuggestion(s)}
                    className="rounded-lg bg-amber-400 px-2.5 py-1 text-[11px] font-semibold text-neutral-950 hover:bg-amber-300"
                  >
                    Aplicar
                  </button>
                  <button
                    type="button"
                    title="Ignorar sugestão"
                    aria-label={`Ignorar sugestão no modal: ${s.title}`}
                    onClick={() => dismissSuggestion(s.id)}
                    className="rounded-lg p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {dismissedSuggestionIds.length > 0 && (
          <div className="mb-3 flex items-center justify-between gap-2 rounded-xl bg-[#272727]/80 px-3 py-2 text-[11px] text-neutral-400">
            <span>
              {dismissedSuggestionIds.length}{' '}
              {dismissedSuggestionIds.length === 1
                ? 'sugestão ignorada'
                : 'sugestões ignoradas'}{' '}
              nesta cifra
            </span>
            <button
              type="button"
              onClick={restoreDismissedSuggestions}
              className="rounded-md bg-white/10 px-2 py-0.5 font-medium text-amber-300 hover:bg-white/20 transition cursor-pointer"
            >
              Restaurar
            </button>
          </div>
        )}

        {/* One-click Auto-compact toggles */}
        <div className="mb-4 grid grid-cols-2 gap-2 rounded-xl bg-[#272727] p-3 text-xs">
          {(
            [
              ['oneBar', 'Repetição 1 compasso (%)'],
              ['twoBar', 'Repetição 2 compassos (//)'],
              ['repeats', 'Retornellos ({: :})'],
              ['voltas', 'Casas 1, 2, 3 e 4'],
              ['segnoCoda', 'Segno (𝄋) & Coda (⊕)'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={opts[key]}
                onChange={(e) => setOpts((o) => ({ ...o, [key]: e.target.checked }))}
                className="accent-amber-400"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-xl bg-[#262626] px-3.5 py-1.5 text-xs text-neutral-300 hover:bg-white/10"
          >
            Fechar
          </button>
          <button
            type="button"
            disabled={liveSuggestions.length === 0}
            onClick={() => runAutoCompact(opts)}
            className="flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-amber-300 disabled:opacity-40 transition"
          >
            <Check className="h-3.5 w-3.5" />
            <span>Enxugar Tudo Automaticamente</span>
          </button>
        </div>
      </div>
    </div>
  );
};

/** Global Command Palette (Ctrl/Cmd + K) */
export const CommandPaletteModal: React.FC = () => {
  const open = useCifraStore((s) => s.commandPaletteOpen);
  if (!open) return null;
  return <CommandPaletteModalInner />;
};

const MAX_COMMAND_PALETTE_RESULTS = 60;

const CommandPaletteModalInner: React.FC = () => {
  const setOpen = useCifraStore((s) => s.setCommandPaletteOpen);
  const songs = useCifraStore((s) => s.songs);
  const selectSong = useCifraStore((s) => s.selectSong);
  const addSong = useCifraStore((s) => s.addSong);
  const transpose = useCifraStore((s) => s.transpose);
  const setPatternModalOpen = useCifraStore((s) => s.setPatternModalOpen);
  const toggleFocusMode = useCifraStore((s) => s.toggleFocusMode);
  const toggleLinearView = useCifraStore((s) => s.toggleLinearView);
  const linearView = useCifraStore((s) => s.linearView);
  const cursor = useCifraStore((s) => s.cursor);
  const selection = useCifraStore((s) => s.selection);
  const setMeasureTimeSignature = useCifraStore((s) => s.setMeasureTimeSignature);
  const getActiveSong = useCifraStore((s) => s.getActiveSong);
  const showToast = useCifraStore((s) => s.showToast);

  const [q, setQ] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setQ('');
    const t = setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(t);
  }, []);

  const actions = [
    {
      id: 'new-song',
      label: 'Nova Música (Samba 2/4)',
      hint: 'Biblioteca',
      run: () => addSong(undefined, 'Nova Música', 'Samba'),
    },
    {
      id: 'new-song-44',
      label: 'Nova Música (MPB / Jazz 4/4)',
      hint: 'Biblioteca',
      run: () => addSong(undefined, 'Nova Música', 'MPB'),
    },
    {
      id: 'compact',
      label: 'Enxugar Cifra Automaticamente (✦)',
      hint: 'Padrões',
      run: () => setPatternModalOpen(true),
    },
    {
      id: 'tr-up',
      label: 'Transpor +1 semitom',
      hint: 'Harmonia',
      run: () => transpose(1, false),
    },
    {
      id: 'tr-down',
      label: 'Transpor -1 semitom',
      hint: 'Harmonia',
      run: () => transpose(-1, true),
    },
    {
      id: 'pdf',
      label: 'Exportar PDF Vetorial (1:1 iReal)',
      hint: 'Exportar',
      run: async () => {
        const s = getActiveSong();
        const bytes = await exportSongsToPdfBytes([s]);
        const name = sanitizeExportFilename(s.meta.title || 'cifra', 'cifra');
        triggerDownload(bytes, `${name}.pdf`, 'application/pdf');
        showToast('PDF exportado!');
      },
    },
    {
      id: 'mxml',
      label: 'Exportar MusicXML 4.0',
      hint: 'Exportar',
      run: () => {
        const s = getActiveSong();
        triggerDownload(
          exportToMusicXml(s),
          `${s.meta.title || 'cifra'}.musicxml`,
          'application/vnd.recordare.musicxml+xml',
        );
        showToast('MusicXML exportado!');
      },
    },
    {
      id: 'focus',
      label: 'Entrar no Modo de Visualização (Palco)',
      hint: 'Visualização',
      run: () => toggleFocusMode(),
    },
    {
      id: 'linear-view',
      label: linearView
        ? 'Voltar para Visão Normal (com retornellos e símbolos)'
        : 'Alternar para Visão Linear (desdobrar repetições sem alterar símbolos)',
      hint: 'Visualização',
      run: () => toggleLinearView(),
    },
    ...(() => {
      const meterStart = selection
        ? Math.min(selection.startMeasure, selection.endMeasure)
        : cursor.measureIndex;
      const meterEnd = selection
        ? Math.max(selection.startMeasure, selection.endMeasure)
        : undefined;
      const totalMeasures = getActiveSong().measures.length;
      const scopeDesc = selection
        ? meterStart === meterEnd
          ? `c.${meterStart + 1}${meterEnd! + 1 < totalMeasures ? `, volta no c.${meterEnd! + 2}` : ''}`
          : `c.${meterStart + 1}–${meterEnd! + 1}${meterEnd! + 1 < totalMeasures ? `, volta no c.${meterEnd! + 2}` : ''}`
        : `c.${meterStart + 1}`;

      return [
        ...(
          [
            ['2/4', 2, 4],
            ['3/4', 3, 4],
            ['4/4', 4, 4],
            ['5/4', 5, 4],
            ['6/8', 6, 8],
            ['7/8', 7, 8],
          ] as const
        ).map(([label, beats, beatType]) => ({
          id: `meter_${label}`,
          label: `Mudar fórmula de compasso (${scopeDesc}) para ${label}`,
          hint: 'Compasso',
          run: () => setMeasureTimeSignature(meterStart, { beats, beatType }, meterEnd),
        })),
        {
          id: 'meter_clear',
          label: `Remover mudança de compasso (${selection ? (meterStart === meterEnd ? `c.${meterStart + 1}` : `c.${meterStart + 1}–${meterEnd! + 1}`) : `c.${meterStart + 1}`})`,
          hint: 'Compasso',
          run: () => setMeasureTimeSignature(meterStart, undefined, meterEnd),
        },
      ];
    })(),
    ...songs.map((s) => ({
      id: `song_${s.id}`,
      label: `Abrir: ${s.meta.title || 'Sem Título'}${s.meta.composer ? ` — ${s.meta.composer}` : ''}`,
      hint: s.meta.genre || 'Música',
      run: () => selectSong(s.id),
    })),
  ];

  const lower = q.trim().toLowerCase();
  const filtered = actions.filter(
    (a) =>
      !lower || a.label.toLowerCase().includes(lower) || a.hint.toLowerCase().includes(lower),
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-20 pb-4 safe-area-screen backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl bg-[#2f2f2f] shadow-2xl ring-1 ring-white/15"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-white/10 px-4 py-3">
          <Search className="h-4 w-4 text-neutral-400" />
          <input
            ref={inputRef}
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && filtered[0]) {
                e.preventDefault();
                void filtered[0].run();
                setOpen(false);
              }
            }}
            placeholder="Ir para música ou executar comando..."
            className="w-full bg-transparent text-sm text-white placeholder-neutral-500 outline-none"
          />
          <kbd className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-neutral-400">Esc</kbd>
        </div>

        <div className="max-h-72 overflow-y-auto p-1.5">
          {filtered.slice(0, MAX_COMMAND_PALETTE_RESULTS).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                void item.run();
                setOpen(false);
              }}
              className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs text-neutral-200 hover:bg-amber-400 hover:text-neutral-950 transition"
            >
              <span className="font-medium">{item.label}</span>
              <span className="text-[10px] opacity-70">{item.hint}</span>
            </button>
          ))}
          {filtered.length > MAX_COMMAND_PALETTE_RESULTS && (
            <div className="px-3 py-1.5 text-center text-[10.5px] text-neutral-400">
              Mostrando {MAX_COMMAND_PALETTE_RESULTS} de {filtered.length} resultados — digite para filtrar
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

interface MobileChordBarProps {
  /** Collapse by default on short landscape phone screens so the chord sheet keeps maximum vertical room */
  defaultCollapsed?: boolean;
  /** Optional sibling pill rendered beside "Teclado de acordes" when collapsed (e.g. Audio toggle on landscape phones) */
  collapsedTrailingAction?: React.ReactNode;
}

/** Compact Touch Musical Keyboard for Android / Mobile / Tablet portrait viewports */
export const MobileChordBar: React.FC<MobileChordBarProps> = ({
  defaultCollapsed = false,
  collapsedTrailingAction,
}) => {
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const cursor = useCifraStore((s) => s.cursor);
  const appendChar = useCifraStore((s) => s.appendCharToCurrentSlot);
  const backspace = useCifraStore((s) => s.backspaceCurrentSlot);
  const advanceBeat = useCifraStore((s) => s.advanceBeat);
  const advanceMeasure = useCifraStore((s) => s.advanceMeasure);
  const applyOneBar = useCifraStore((s) => s.applyQuickOneBarRepeat);
  const applyTwoBar = useCifraStore((s) => s.applyQuickTwoBarRepeat);
  const applyNoChord = useCifraStore((s) => s.applyQuickNoChord);
  const toggleRepeat = useCifraStore((s) => s.toggleContextualRepeatBarline);
  const setMeasureLeftBarline = useCifraStore((s) => s.setMeasureLeftBarline);
  const setMeasureRightBarline = useCifraStore((s) => s.setMeasureRightBarline);
  const toggleSlotCue = useCifraStore((s) => s.toggleSlotCue);
  const startSecondaryChordEdit = useCifraStore((s) => s.startSecondaryChordEdit);
  const toggleMeasureNavMarker = useCifraStore((s) => s.toggleMeasureNavMarker);
  const setMeasureVolta = useCifraStore((s) => s.setMeasureVolta);
  const triggerSectionMarker = useCifraStore((s) => s.triggerSectionMarker);
  const setRowSpaceAbove = useCifraStore((s) => s.setRowSpaceAbove);
  const toggleLineBreakAfter = useCifraStore((s) => s.toggleLineBreakAfter);
  const togglePageBreakAfter = useCifraStore((s) => s.togglePageBreakAfter);
  const startInlineTextEdit = useCifraStore((s) => s.startInlineTextEdit);
  const staffEdit = useCifraStore((s) => s.staffEdit);
  const rhythmEdit = useCifraStore((s) => s.rhythmEdit);
  const inlineTextEdit = useCifraStore((s) => s.inlineTextEdit);
  const secondaryChordEdit = useCifraStore((s) => s.secondaryChordEdit);

  const [openPopover, setOpenPopover] = useState<'ext' | 'other' | null>(null);
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const barRef = useRef<HTMLDivElement | null>(null);

  // Auto-collapse when rotating a phone into short landscape mode, and auto-expand when returning to portrait
  useEffect(() => {
    setCollapsed(defaultCollapsed);
  }, [defaultCollapsed]);

  const song = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );
  const mIdx = cursor.measureIndex;
  const currentMeasure = song?.measures[mIdx];

  useEffect(() => {
    if (!openPopover) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenPopover(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
    };
  }, [openPopover]);

  const appendToken = (token: string) => {
    for (const ch of token) appendChar(ch);
  };

  const keyCls =
    'flex h-9 items-center justify-center rounded-lg bg-[#272727] text-xs font-semibold text-neutral-100 active:bg-amber-400 active:text-neutral-950 transition select-none cursor-pointer';
  const popBtnCls =
    'flex h-9 items-center justify-center rounded-lg bg-[#2c2c2c] text-xs font-semibold text-neutral-100 hover:bg-amber-400 hover:text-neutral-950 active:bg-amber-400 active:text-neutral-950 ring-1 ring-white/8 transition select-none cursor-pointer';

  const PRIMARY_EXTENSIONS = ['2', '4', '6', '9', '11', '13'] as const;
  const EXTRA_EXTENSIONS = ['b5', '#5', 'b9', '#9', '#11', 'b13', 'add9', '6/9', '°', '°7', '+', 'alt', 'W/'] as const;

  // Hide the chord touch keyboard automatically when a specialized editor (Staff, Rhythm, Inline Text or Secondary Chord) is active
  if (staffEdit !== null || rhythmEdit !== null || inlineTextEdit !== null || secondaryChordEdit !== null) {
    return null;
  }

  if (collapsed) {
    return (
      <div
        data-testid="mobile-chord-bar-collapsed"
        className="lg:hidden shrink-0 flex items-center justify-center gap-2"
      >
        <button
          type="button"
          data-testid="mobile-chord-bar-expand"
          aria-label="Mostrar teclado de acordes"
          onClick={() => setCollapsed(false)}
          className="flex h-8 items-center gap-1.5 rounded-xl bg-[#383838] px-3.5 text-xs font-semibold text-neutral-200 ring-1 ring-white/10 active:bg-[#444444] transition cursor-pointer"
        >
          <ChevronUp className="h-3.5 w-3.5 text-amber-300" />
          <span>Teclado de acordes</span>
        </button>
        {collapsedTrailingAction}
      </div>
    );
  }

  return (
    <div
      ref={barRef}
      data-testid="mobile-chord-bar"
      className="relative lg:hidden shrink-0 rounded-2xl bg-[#383838] p-2 pt-1 space-y-1.5"
    >
      {/* Slim collapse strip so mobile/tablet users can tuck the keyboard away while reading or scrolling */}
      <div className="flex items-center justify-between px-0.5">
        <span className="text-[10px] font-medium text-neutral-400">
          Compasso {mIdx + 1}
        </span>
        <button
          type="button"
          data-testid="mobile-chord-bar-collapse"
          aria-label="Recolher teclado de acordes"
          onClick={() => {
            setOpenPopover(null);
            setCollapsed(true);
          }}
          className="flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-neutral-400 hover:bg-white/10 hover:text-neutral-200 transition cursor-pointer"
        >
          <span>Ocultar</span>
          <ChevronDown className="h-3 w-3" />
        </button>
      </div>
      {/* Chord Extensions Popover */}
      {openPopover === 'ext' && (
        <div
          role="dialog"
          aria-label="Extensões de acorde"
          className="absolute bottom-[calc(100%+8px)] left-0 right-0 z-40 max-h-[min(58dvh,calc(100dvh-185px))] [@media(max-height:520px)]:fixed [@media(max-height:520px)]:inset-x-2 [@media(max-height:520px)]:bottom-2 [@media(max-height:520px)]:z-50 [@media(max-height:520px)]:max-h-[calc(100dvh-16px)] overflow-y-auto rounded-2xl bg-[#222222]/98 p-2.5 text-neutral-100 shadow-2xl ring-1 ring-white/15 backdrop-blur-md space-y-2"
        >
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11px] font-semibold text-amber-300">
              Extensões e alterações
            </span>
            <button
              type="button"
              aria-label="Fechar extensões"
              onClick={() => setOpenPopover(null)}
              className="flex h-6 w-6 items-center justify-center rounded-md bg-white/8 text-neutral-300 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-6 gap-1.5">
            {PRIMARY_EXTENSIONS.map((ext) => (
              <button
                key={ext}
                type="button"
                onClick={() => {
                  appendToken(ext);
                  setOpenPopover(null);
                }}
                className="flex h-10 items-center justify-center rounded-lg bg-[#2e2e2e] text-sm font-bold text-amber-200 ring-1 ring-amber-400/25 hover:bg-amber-400 hover:text-neutral-950 active:bg-amber-400 active:text-neutral-950 transition cursor-pointer"
              >
                {ext}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {EXTRA_EXTENSIONS.map((ext) => (
              <button
                key={ext}
                type="button"
                onClick={() => {
                  appendToken(ext);
                  setOpenPopover(null);
                }}
                className={`${popBtnCls} h-8 text-[11px]`}
              >
                {ext}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* "Outros" Popover — all desktop Inspector musical symbols not shown directly on portrait keyboard */}
      {openPopover === 'other' && (
        <div
          role="dialog"
          aria-label="Outros símbolos musicais"
          className="absolute bottom-[calc(100%+8px)] left-0 right-0 z-40 max-h-[min(58dvh,calc(100dvh-185px))] [@media(max-height:520px)]:fixed [@media(max-height:520px)]:inset-x-2 [@media(max-height:520px)]:bottom-2 [@media(max-height:520px)]:z-50 [@media(max-height:520px)]:max-h-[calc(100dvh-16px)] overflow-y-auto rounded-2xl bg-[#222222]/98 p-2.5 text-neutral-100 shadow-2xl ring-1 ring-white/15 backdrop-blur-md space-y-2.5"
        >
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11px] font-semibold text-amber-300">
              Outros símbolos (Compasso {mIdx + 1})
            </span>
            <button
              type="button"
              aria-label="Fechar outros símbolos"
              onClick={() => setOpenPopover(null)}
              className="flex h-6 w-6 items-center justify-center rounded-md bg-white/8 text-neutral-300 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Barras & Retornellos */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium uppercase tracking-wider text-neutral-400">
              Barras e Retornellos
            </div>
            <div className="grid grid-cols-6 gap-1.5">
              <button
                type="button"
                aria-label="Barra simples"
                title="Barra simples esquerda"
                onClick={() => {
                  setMeasureLeftBarline(mIdx, 'single');
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <BarlineSingleIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="Barra dupla esq."
                title="Barra dupla esquerda"
                onClick={() => {
                  setMeasureLeftBarline(mIdx, 'double');
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <BarlineDoubleLeftIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="Barra dupla dir."
                title="Barra dupla direita"
                onClick={() => {
                  setMeasureRightBarline(mIdx, 'double');
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <BarlineDoubleRightIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="Barra final"
                title="Barra final"
                onClick={() => {
                  setMeasureRightBarline(mIdx, 'final');
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <BarlineFinalIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="Retornello início"
                title="Retornello início"
                onClick={() => {
                  setMeasureLeftBarline(mIdx, 'repeat-start');
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <RepeatStartIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="Retornello fim"
                title="Retornello fim"
                onClick={() => {
                  setMeasureRightBarline(mIdx, 'repeat-end');
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <RepeatEndIcon className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Expressão, Layout & Texto */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium uppercase tracking-wider text-neutral-400">
              Expressão, Texto e Espaçamento
            </div>
            <div className="grid grid-cols-7 gap-1">
              <button
                type="button"
                aria-label="Fermata"
                title="Fermata"
                onClick={() => {
                  toggleSlotCue('fermata');
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <FermataIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="Nota longa"
                title="Nota longa / Diamond"
                onClick={() => {
                  toggleSlotCue('diamond');
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <DiamondIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="Acorde secundário"
                title="Acorde secundário acima do compasso"
                onClick={() => {
                  startSecondaryChordEdit();
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <SecondaryChordIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="Texto na cifra"
                title="Inserir texto acima/abaixo do compasso"
                onClick={() => {
                  startInlineTextEdit();
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <Type className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Quebra de linha"
                title="Quebra de linha"
                onClick={() => {
                  toggleLineBreakAfter(mIdx);
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <CornerDownLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Quebra de página"
                title="Quebra de página"
                onClick={() => {
                  togglePageBreakAfter(mIdx);
                  setOpenPopover(null);
                }}
                className={popBtnCls}
              >
                <SeparatorHorizontal className="h-4 w-4" />
              </button>
              {([1, 2] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  aria-label={`Espaçamento acima nível ${lvl}`}
                  title={`Espaçamento acima nível ${lvl}`}
                  onClick={() => {
                    setRowSpaceAbove(lvl);
                    setOpenPopover(null);
                  }}
                  className={popBtnCls}
                >
                  <SpaceAboveIcon level={lvl} className="h-5 w-5" />
                </button>
              ))}
            </div>
          </div>

          {/* Navegação (Segno, Coda, D.S., D.C., Fine, END) */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium uppercase tracking-wider text-neutral-400">
              Navegação e Forma
            </div>
            <div className="grid grid-cols-5 gap-1">
              <button
                type="button"
                aria-label="Segno"
                onClick={() => {
                  toggleMeasureNavMarker(mIdx, 'segno');
                  setOpenPopover(null);
                }}
                className={`${popBtnCls} ${currentMeasure?.navMarkers?.includes('segno') ? '!bg-amber-400 !text-neutral-950' : ''}`}
              >
                <SegnoIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="Coda"
                onClick={() => {
                  toggleMeasureNavMarker(mIdx, 'coda');
                  setOpenPopover(null);
                }}
                className={`${popBtnCls} ${currentMeasure?.navMarkers?.includes('coda') ? '!bg-amber-400 !text-neutral-950' : ''}`}
              >
                <CodaIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="To Coda"
                onClick={() => {
                  toggleMeasureNavMarker(mIdx, 'to-coda');
                  setOpenPopover(null);
                }}
                className={`${popBtnCls} gap-0.5 text-[10px] font-bold ${currentMeasure?.navMarkers?.includes('to-coda') ? '!bg-amber-400 !text-neutral-950' : ''}`}
              >
                <span>To</span>
                <CodaIcon className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Fine"
                onClick={() => {
                  toggleMeasureNavMarker(mIdx, 'fine');
                  setOpenPopover(null);
                }}
                className={`${popBtnCls} text-[11px] italic ${currentMeasure?.navMarkers?.includes('fine') ? '!bg-amber-400 !text-neutral-950' : ''}`}
              >
                Fine
              </button>
              <button
                type="button"
                aria-label="END"
                onClick={() => {
                  toggleMeasureNavMarker(mIdx, 'end');
                  setOpenPopover(null);
                }}
                className={`${popBtnCls} text-[10.5px] ${currentMeasure?.navMarkers?.includes('end') ? '!bg-amber-400 !text-neutral-950' : ''}`}
              >
                END
              </button>
            </div>
            <div className="grid grid-cols-4 gap-1">
              {(
                [
                  { id: 'ds-al-coda', label: 'D.S. al Coda' },
                  { id: 'ds-al-fine', label: 'D.S. al Fine' },
                  { id: 'dc-al-coda', label: 'D.C. al Coda' },
                  { id: 'dc-al-fine', label: 'D.C. al Fine' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    toggleMeasureNavMarker(mIdx, item.id);
                    setOpenPopover(null);
                  }}
                  className={`${popBtnCls} h-8 text-[10px] italic ${
                    currentMeasure?.navMarkers?.includes(item.id)
                      ? '!bg-amber-400 !text-neutral-950'
                      : ''
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Casas (Voltas 1..6 — multi-seleção para agrupar ex: 1. 2. 3.) */}
          <div className="grid grid-cols-6 gap-1">
            {([1, 2, 3, 4, 5, 6] as const).map((v) => {
              const active = getMeasureVoltas(currentMeasure).includes(v);
              return (
                <button
                  key={v}
                  type="button"
                  aria-label={`Casa ${v}`}
                  aria-pressed={active}
                  onClick={() => setMeasureVolta(mIdx, v)}
                  className={`${popBtnCls} h-8 px-0.5 ${
                    active ? '!bg-amber-400 !text-neutral-950' : ''
                  }`}
                >
                  <VoltaIcon num={v} className="h-4 w-7" />
                </button>
              );
            })}
          </div>

          {/* Seções */}
          <div className="grid grid-cols-7 gap-1">
            {(['In', 'A', 'B', 'C', 'D', 'E', 'V'] as const).map((sec) => {
              const active = currentMeasure?.section?.toUpperCase() === sec.toUpperCase();
              return (
                <button
                  key={sec}
                  type="button"
                  aria-label={`Seção ${sec}`}
                  onClick={() => {
                    triggerSectionMarker(sec);
                    setOpenPopover(null);
                  }}
                  className={`flex h-8 items-center justify-center rounded-lg text-[11.5px] font-bold ring-1 transition cursor-pointer ${
                    active
                      ? 'bg-amber-400 text-neutral-950 ring-amber-300'
                      : 'bg-[#181818] text-white ring-white/15 hover:bg-amber-400 hover:text-neutral-950'
                  }`}
                >
                  {sec}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Row 1: Root notes + Engraved Sharp & Flat icons */}
      <div className="grid grid-cols-9 gap-1">
        {['C', 'D', 'E', 'F', 'G', 'A', 'B'].map((k) => (
          <button key={k} type="button" onClick={() => appendChar(k)} className={keyCls}>
            {k}
          </button>
        ))}
        <button
          type="button"
          aria-label="Sustenido"
          title="Sustenido (#)"
          onClick={() => appendChar('#')}
          className={keyCls}
        >
          <SharpIcon className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label="Bemol"
          title="Bemol (b)"
          onClick={() => appendChar('b')}
          className={keyCls}
        >
          <FlatIcon className="h-4 w-4" />
        </button>
      </div>

      {/* Row 2: Qualities, Extensions Popover, Slash, 1-Bar Repeat Icon, Backspace */}
      <div className="grid grid-cols-9 gap-1">
        {['-', '7', 'Δ7', 'ø', 'sus'].map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => appendToken(k)}
            className={keyCls}
          >
            {k}
          </button>
        ))}
        <button
          type="button"
          aria-label="Extensões de acorde"
          aria-expanded={openPopover === 'ext'}
          title="Extensões (2, 4, 6, 9, 11, 13 e alterações)"
          onClick={() => setOpenPopover((v) => (v === 'ext' ? null : 'ext'))}
          className={`${keyCls} text-[11px] ${
            openPopover === 'ext'
              ? '!bg-amber-400 !text-neutral-950 ring-1 ring-amber-300'
              : 'text-amber-300 ring-1 ring-amber-400/25'
          }`}
        >
          Ext.
        </button>
        <button
          type="button"
          aria-label="Barra de baixo"
          title="Baixo (/)"
          onClick={() => appendChar('/')}
          className={keyCls}
        >
          /
        </button>
        <button
          type="button"
          aria-label="Repetir 1 compasso"
          title="Repetir 1 compasso (%)"
          onClick={applyOneBar}
          className={keyCls}
        >
          <OneBarRepeatIcon className="h-5 w-5" />
        </button>
        <button
          type="button"
          aria-label="Apagar"
          onClick={backspace}
          className={`${keyCls} text-rose-300`}
        >
          ⌫
        </button>
      </div>

      {/* Row 3: 2-Bar Repeat Icon, N.C., Repeat Barline Icon, "Outros" Popover, Advance Beat & Measure */}
      <div className="grid grid-cols-6 gap-1">
        <button
          type="button"
          aria-label="Repetir 2 compassos"
          title="Repetir 2 compassos"
          onClick={applyTwoBar}
          className={keyCls}
        >
          <TwoBarRepeatIcon className="h-5 w-5" />
        </button>
        <button
          type="button"
          title="Sem acorde (N.C.)"
          onClick={applyNoChord}
          className={`${keyCls} text-[11px] font-bold`}
        >
          N.C.
        </button>
        <button
          type="button"
          aria-label="Retornello"
          title="Retornello início/fim"
          onClick={toggleRepeat}
          className={keyCls}
        >
          <RepeatContextualIcon className="h-5 w-6" />
        </button>
        <button
          type="button"
          aria-label="Outros símbolos musicais"
          aria-expanded={openPopover === 'other'}
          title="Outros símbolos (barras, voltas, seções, Segno, Coda, fermata...)"
          onClick={() => setOpenPopover((v) => (v === 'other' ? null : 'other'))}
          className={`${keyCls} gap-1 px-1 text-[11px] ${
            openPopover === 'other'
              ? '!bg-amber-400 !text-neutral-950 ring-1 ring-amber-300'
              : 'text-neutral-200 ring-1 ring-white/10'
          }`}
        >
          <MoreHorizontal className="hidden min-[400px]:inline-block h-3.5 w-3.5 shrink-0" />
          <span>Outros</span>
        </button>
        <button
          type="button"
          onClick={advanceBeat}
          className="h-9 rounded-lg bg-amber-400/90 text-[11.5px] font-bold text-neutral-950 active:bg-amber-300 cursor-pointer"
        >
          Tempo ↵
        </button>
        <button
          type="button"
          onClick={() => advanceMeasure(false)}
          className="h-9 rounded-lg bg-amber-500 text-[11.5px] font-bold text-neutral-950 active:bg-amber-400 cursor-pointer"
        >
          Comp. ⇥
        </button>
      </div>
    </div>
  );
};

/** Modal prompting the user how to handle duplicate song titles during import (single or batch) */
export const ImportConflictModal: React.FC = () => {
  const session = useCifraStore((s) => s.pendingImportConflicts);
  const resolveImportConflict = useCifraStore((s) => s.resolveImportConflict);
  const cancelImportConflict = useCifraStore((s) => s.cancelImportConflict);
  const [applyToAll, setApplyToAll] = useState(false);

  useEffect(() => {
    setApplyToAll(false);
  }, [session?.conflicts.length]);

  if (!session) return null;
  const current = session.conflicts[session.currentConflictIdx];
  if (!current) return null;

  const totalConflicts = session.conflicts.length;
  const remaining = totalConflicts - session.currentConflictIdx;
  const existingKey = getSongWrittenKey(current.existingSong).label;
  const incomingKey = getSongWrittenKey(current.incomingSong).label;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 safe-area-screen backdrop-blur-[2px]"
      onClick={cancelImportConflict}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Resolver música repetida na importação"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[460px] rounded-2xl bg-[#242424] p-5 text-neutral-100 shadow-2xl ring-1 ring-white/15 space-y-4"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold text-white">
                Música repetida encontrada
              </h2>
              {totalConflicts > 1 && (
                <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[10.5px] font-semibold text-amber-300">
                  {session.currentConflictIdx + 1} de {totalConflicts}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-neutral-400">
              Já existe uma música com o título{' '}
              <strong className="text-neutral-100">
                "{current.incomingSong.meta.title || 'Sem Título'}"
              </strong>{' '}
              na sua biblioteca. O que deseja fazer?
            </p>
          </div>
          <button
            type="button"
            aria-label="Cancelar importação"
            onClick={cancelImportConflict}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/5 text-neutral-400 hover:bg-white/10 hover:text-white transition cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Comparison Card */}
        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <div className="rounded-xl bg-[#1c1c1c] p-2.5 ring-1 ring-white/8 space-y-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
              Atual ({current.existingCount > 1 ? `${current.existingCount} versões` : 'na biblioteca'})
            </div>
            <div className="truncate font-medium text-neutral-100">
              {current.existingSong.meta.title}
            </div>
            <div className="truncate text-[11px] text-neutral-400">
              {current.existingSong.meta.composer || 'Sem autor'}
              {current.existingSong.meta.version ? ` · ${current.existingSong.meta.version}` : ''}
            </div>
            <div className="text-[10.5px] text-neutral-500">
              Tom {existingKey} · {current.existingSong.measures.length} comp.
            </div>
          </div>

          <div className="rounded-xl bg-[#1c1c1c] p-2.5 ring-1 ring-amber-400/25 space-y-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              Nova (importada)
            </div>
            <div className="truncate font-medium text-neutral-100">
              {current.incomingSong.meta.title}
            </div>
            <div className="truncate text-[11px] text-neutral-400">
              {current.incomingSong.meta.composer || 'Sem autor'}
              {current.incomingSong.meta.version ? ` · ${current.incomingSong.meta.version}` : ''}
            </div>
            <div className="text-[10.5px] text-neutral-500">
              Tom {incomingKey} · {current.incomingSong.measures.length} comp.
            </div>
          </div>
        </div>

        {/* Apply to all checkbox (for batch imports with multiple conflicts) */}
        {remaining > 1 && (
          <label className="flex items-center gap-2 rounded-xl bg-[#1e1e1e] px-3 py-2 text-xs text-neutral-200 ring-1 ring-white/8 cursor-pointer select-none hover:ring-amber-400/35 transition">
            <input
              type="checkbox"
              aria-label="Aplicar em todos"
              checked={applyToAll}
              onChange={(e) => setApplyToAll(e.target.checked)}
              className="h-4 w-4 rounded accent-amber-400 cursor-pointer"
            />
            <span>
              <strong>Aplicar em todos</strong>{' '}
              <span className="text-neutral-400">
                ({remaining} músicas repetidas restantes)
              </span>
            </span>
          </label>
        )}

        {/* 3 Resolution Buttons */}
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => resolveImportConflict('keep-existing', applyToAll)}
            className="flex w-full items-center gap-2.5 rounded-xl bg-[#2e2e2e] px-3.5 py-2.5 text-left text-xs font-medium text-neutral-100 hover:bg-[#3a3a3a] ring-1 ring-white/8 transition cursor-pointer"
          >
            <ShieldCheck className="h-4 w-4 shrink-0 text-sky-400" />
            <div>
              <div className="font-semibold">Manter o antigo</div>
              <div className="text-[10.5px] text-neutral-400">
                Ignora a cifra importada e preserva sua versão atual intacta
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => resolveImportConflict('replace-existing', applyToAll)}
            className="flex w-full items-center gap-2.5 rounded-xl bg-[#2e2e2e] px-3.5 py-2.5 text-left text-xs font-medium text-neutral-100 hover:bg-[#3a3a3a] ring-1 ring-white/8 transition cursor-pointer"
          >
            <RefreshCw className="h-4 w-4 shrink-0 text-rose-400" />
            <div>
              <div className="font-semibold">Substituir o antigo</div>
              <div className="text-[10.5px] text-neutral-400">
                Atualiza a cifra atual com os acordes e estrutura da importada
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => resolveImportConflict('keep-both', applyToAll)}
            className="flex w-full items-center gap-2.5 rounded-xl bg-amber-400 px-3.5 py-2.5 text-left text-xs font-medium text-neutral-950 hover:bg-amber-300 transition cursor-pointer shadow-sm"
          >
            <CopyPlus className="h-4 w-4 shrink-0 text-neutral-950" />
            <div>
              <div className="font-bold">Manter os 2 (nova versão)</div>
              <div className="text-[10.5px] text-neutral-800">
                Salva como arquivo independente (Versão {current.existingCount + 1}), com áudio e edição próprios
              </div>
            </div>
          </button>
        </div>
      </div>
    </div>
  );
};
