import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  FileCode2,
  FileText,
  Highlighter,
  ListMusic,
  Minus,
  MoveHorizontal,
  PenLine,
  Plus,
  RectangleVertical,
  RotateCcw,
  Share2,
  Upload,
  ZoomIn,
} from 'lucide-react';
import { resolveStageNavigationSongs, useCifraStore } from '../../store/useCifraStore';
import { type StagePaperTheme, useSettingsStore } from '../../store/useSettingsStore';
import {
  FORM_HIGHLIGHT_GROUP_ITEMS,
  FORM_HIGHLIGHT_SWATCHES,
  getFormHighlightSwatch,
} from '../../core/render/formHighlight';
import {
  computeKeyTransposition,
  getSongWrittenKey,
  KEY_OPTIONS,
  transposeSongForView,
} from '../../core/chord/chordEngine';
import { getSetlistEntries } from '../../core/model/defaults';
import {
  serializeLibraryBundle,
  serializeSetlistBundle,
  serializeSongBundle,
} from '../../core/export/cifraBundle';
import {
  exportSongsToPdfBytes,
  sanitizeExportFilename,
  triggerDownload,
} from '../../core/pdf/pdfExporter';
import { exportToMusicXml, importFromMusicXml } from '../../core/musicxml/musicXmlCodec';
import { getEffectiveSongBpm } from '../../core/sync/beatSyncEngine';
import { AppSelect, AppSlider } from './CustomControls';
import { useViewportClamp } from '../hooks/useViewportClamp';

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
  const stagePreferFlat = useCifraStore((s) => s.stagePreferFlat);
  const stageZoom = useCifraStore((s) => s.stageZoom);

  const setStageTranspose = useCifraStore((s) => s.setStageTranspose);
  const setStageZoom = useCifraStore((s) => s.setStageZoom);
  const adjustStageZoom = useCifraStore((s) => s.adjustStageZoom);
  const resetStageZoom = useCifraStore((s) => s.resetStageZoom);
  const setStageCurrentPage = useCifraStore((s) => s.setStageCurrentPage);
  const resetStageAutoScroll = useCifraStore((s) => s.resetStageAutoScroll);
  const stepActiveSongInSetlist = useCifraStore((s) => s.stepActiveSongInSetlist);
  const toggleFocusMode = useCifraStore((s) => s.toggleFocusMode);
  const importSongDocument = useCifraStore((s) => s.importSongDocument);
  const importCifraBundle = useCifraStore((s) => s.importCifraBundle);
  const showToast = useCifraStore((s) => s.showToast);

  const formHighlightColor = useSettingsStore((s) => s.formHighlightColor);
  const formHighlightGroups = useSettingsStore((s) => s.formHighlightGroups);
  const setFormHighlightColor = useSettingsStore((s) => s.setFormHighlightColor);
  const toggleFormHighlightGroup = useSettingsStore((s) => s.toggleFormHighlightGroup);
  const stagePageLayout = useSettingsStore((s) => s.stagePageLayout);
  const setStagePageLayout = useSettingsStore((s) => s.setStagePageLayout);
  const stageLineExpandRepeats = useSettingsStore((s) => s.stageLineExpandRepeats);
  const setStageLineExpandRepeats = useSettingsStore((s) => s.setStageLineExpandRepeats);
  const stageLineScrollMode = useSettingsStore((s) => s.stageLineScrollMode);
  const setStageLineScrollMode = useSettingsStore((s) => s.setStageLineScrollMode);
  const stageLineZoom = useSettingsStore((s) => s.stageLineZoom);
  const setStageLineZoom = useSettingsStore((s) => s.setStageLineZoom);
  const adjustStageLineZoom = useSettingsStore((s) => s.adjustStageLineZoom);
  const resetStageLineZoom = useSettingsStore((s) => s.resetStageLineZoom);
  const stageLineCountIn = useSettingsStore((s) => s.stageLineCountIn);
  const setStageLineCountIn = useSettingsStore((s) => s.setStageLineCountIn);
  const stageLineCountInBars = useSettingsStore((s) => s.stageLineCountInBars);
  const setStageLineCountInBars = useSettingsStore((s) => s.setStageLineCountInBars);
  const stageLineShowGuide = useSettingsStore((s) => s.stageLineShowGuide);
  const setStageLineShowGuide = useSettingsStore((s) => s.setStageLineShowGuide);
  const stagePaperTheme = useSettingsStore((s) => s.stagePaperTheme);
  const setStagePaperTheme = useSettingsStore((s) => s.setStagePaperTheme);
  const sidebarAllQuery = useSettingsStore((s) => s.sidebarAllQuery);
  const allSongsFilterArtist = useSettingsStore((s) => s.allSongsFilterArtist);
  const allSongsFilterGenre = useSettingsStore((s) => s.allSongsFilterGenre);
  const allSongsFilterKey = useSettingsStore((s) => s.allSongsFilterKey);
  const allSongsFilterAudio = useSettingsStore((s) => s.allSongsFilterAudio);
  const allSongsFilterOrphan = useSettingsStore((s) => s.allSongsFilterOrphan);
  const allSongsFilterMultiVersion = useSettingsStore((s) => s.allSongsFilterMultiVersion);
  const allSongsSortBy = useSettingsStore((s) => s.allSongsSortBy);
  const allSongsSortDir = useSettingsStore((s) => s.allSongsSortDir);
  const lastViewedBySongId = useSettingsStore((s) => s.lastViewedBySongId);

  const isLineMode = stagePageLayout === 'line';
  const activeSwatch = getFormHighlightSwatch(formHighlightColor);
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const [lineSettingsOpen, setLineSettingsOpen] = useState(false);
  const layoutMenuRef = useRef<HTMLDivElement | null>(null);
  const layoutPopoverRef = useRef<HTMLDivElement | null>(null);
  const [highlightMenuOpen, setHighlightMenuOpen] = useState(false);
  const highlightMenuRef = useRef<HTMLDivElement | null>(null);
  const highlightPopoverRef = useRef<HTMLDivElement | null>(null);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const zoomMenuRef = useRef<HTMLDivElement | null>(null);
  const zoomPopoverRef = useRef<HTMLDivElement | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const exportPopoverRef = useRef<HTMLDivElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useViewportClamp(layoutPopoverRef, layoutMenuOpen);
  useViewportClamp(highlightPopoverRef, highlightMenuOpen);
  useViewportClamp(zoomPopoverRef, zoomMenuOpen);
  useViewportClamp(exportPopoverRef, exportMenuOpen);
  const activeStageZoom = isLineMode ? stageLineZoom : stageZoom;
  const stageZoomPct = Math.round(activeStageZoom * 100);
  const stageLineZoomPct = Math.round(stageLineZoom * 100);
  const isStageZoomed = stageZoomPct !== 100;

  useEffect(() => {
    if (!highlightMenuOpen && !zoomMenuOpen && !layoutMenuOpen && !exportMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        layoutMenuOpen &&
        layoutMenuRef.current &&
        !layoutMenuRef.current.contains(e.target as Node)
      ) {
        setLayoutMenuOpen(false);
      }
      if (
        highlightMenuOpen &&
        highlightMenuRef.current &&
        !highlightMenuRef.current.contains(e.target as Node)
      ) {
        setHighlightMenuOpen(false);
      }
      if (
        zoomMenuOpen &&
        zoomMenuRef.current &&
        !zoomMenuRef.current.contains(e.target as Node)
      ) {
        setZoomMenuOpen(false);
      }
      if (
        exportMenuOpen &&
        exportMenuRef.current &&
        !exportMenuRef.current.contains(e.target as Node)
      ) {
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setLayoutMenuOpen(false);
        setHighlightMenuOpen(false);
        setZoomMenuOpen(false);
        setExportMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [highlightMenuOpen, zoomMenuOpen, layoutMenuOpen, exportMenuOpen]);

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
    const navList = resolveStageNavigationSongs(
      songs,
      setlists,
      sl ? sl.id : null,
      useSettingsStore.getState(),
      { preserveLastViewedSnapshot: true },
    );
    const safeList = navList.length > 0 ? navList : songs;
    return {
      totalSongsInScope: safeList.length,
      currentPosInSetlist: Math.max(0, safeList.findIndex((s) => s.id === song.id)),
    };
  }, [
    songs,
    setlists,
    activeSetlistId,
    song.id,
    sidebarAllQuery,
    allSongsFilterArtist,
    allSongsFilterGenre,
    allSongsFilterKey,
    allSongsFilterAudio,
    allSongsFilterOrphan,
    allSongsFilterMultiVersion,
    allSongsSortBy,
    allSongsSortDir,
    lastViewedBySongId,
  ]);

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

  // Visualized song document (with live Visualization Mode transposition applied, non-destructive)
  const getVisualizedActiveSong = () =>
    stageTransposeSemitones !== 0
      ? transposeSongForView(song, stageTransposeSemitones, stagePreferFlat)
      : song;

  const resolveActiveSetlistForExport = () =>
    (activeSetlistId ? setlists.find((sl) => sl.id === activeSetlistId) : undefined) ??
    setlists.find((sl) => sl.entries?.some((e) => e.songId === song.id)) ??
    setlists[0];

  const pdfExportOptions = {
    formHighlightColor,
    formHighlightGroups,
  };

  const handleExportPdf = async () => {
    const viewSong = getVisualizedActiveSong();
    setExportMenuOpen(false);
    try {
      setExportingPdf(true);
      const bytes = await exportSongsToPdfBytes([viewSong], undefined, pdfExportOptions);
      const name = sanitizeExportFilename(viewSong.meta.title || 'cifra', 'cifra');
      triggerDownload(bytes, `${name}.pdf`, 'application/pdf');
      showToast(`PDF vetorial "${name}.pdf" exportado conforme visualização!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao gerar PDF.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleExportSetlistPdf = async () => {
    const targetSl = resolveActiveSetlistForExport();
    const entries = targetSl
      ? getSetlistEntries(targetSl, songs)
      : [{ entry: { songId: song.id }, song }];
    const listSongs = entries.map(({ entry, song: s }) => {
      // Preserve live Visualization Mode transposition for the active song; apply setlist targetKey for all others
      if (s.id === song.id && stageTransposeSemitones !== 0) {
        return transposeSongForView(s, stageTransposeSemitones, stagePreferFlat);
      }
      if (s.id === song.id && stageTransposeSemitones === 0) {
        return s;
      }
      if (!entry.targetKey) return s;
      const written = getSongWrittenKey(s);
      const { semitones, preferFlat } = computeKeyTransposition(written.label, entry.targetKey);
      return semitones !== 0 ? transposeSongForView(s, semitones, preferFlat) : s;
    });
    const setlistName = sanitizeExportFilename(targetSl?.name || 'Setlist', 'Setlist');
    setExportMenuOpen(false);
    try {
      setExportingPdf(true);
      const bytes = await exportSongsToPdfBytes(listSongs, undefined, pdfExportOptions);
      triggerDownload(bytes, `${setlistName}.pdf`, 'application/pdf');
      showToast(`Setlist PDF exportado (${listSongs.length} músicas conforme visualização)!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao gerar PDF da setlist.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleExportSongCifra = () => {
    const viewSong = getVisualizedActiveSong();
    setExportMenuOpen(false);
    const json = serializeSongBundle(viewSong);
    const name = sanitizeExportFilename(viewSong.meta.title || 'cifra', 'cifra');
    triggerDownload(json, `${name}.cifra`, 'application/json');
    showToast(`Arquivo editável "${name}.cifra" exportado!`);
  };

  const handleExportSetlistCifra = () => {
    const targetSl = resolveActiveSetlistForExport();
    if (!targetSl) {
      showToast('Nenhuma setlist para exportar.');
      return;
    }
    setExportMenuOpen(false);
    const opt = KEY_OPTIONS[effectiveSemitone] ?? KEY_OPTIONS[0];
    const effectiveKeyLabel = `${opt.label}${baseKey.isMinor ? 'm' : ''}`;
    const exportSl =
      targetSl.entries && targetSl.entries.some((e) => e.songId === song.id)
        ? {
            ...targetSl,
            entries: targetSl.entries.map((e) =>
              e.songId === song.id
                ? {
                    ...e,
                    targetKey: stageTransposeSemitones !== 0 ? effectiveKeyLabel : undefined,
                  }
                : e,
            ),
          }
        : targetSl;
    const json = serializeSetlistBundle(exportSl, songs);
    const name = sanitizeExportFilename(targetSl.name || 'Setlist', 'Setlist');
    triggerDownload(json, `${name}.cifra`, 'application/json');
    showToast(`Setlist editável "${name}.cifra" exportada!`);
  };

  const handleExportLibraryCifra = () => {
    setExportMenuOpen(false);
    const json = serializeLibraryBundle(setlists, songs);
    triggerDownload(json, 'Cifra_Biblioteca.cifra', 'application/json');
    showToast(`Biblioteca completa exportada (${songs.length} músicas)!`);
  };

  const handleExportMusicXml = () => {
    const viewSong = getVisualizedActiveSong();
    setExportMenuOpen(false);
    const xml = exportToMusicXml(viewSong);
    const name = sanitizeExportFilename(viewSong.meta.title || 'cifra', 'cifra');
    triggerDownload(xml, `${name}.musicxml`, 'application/vnd.recordare.musicxml+xml');
    showToast(`MusicXML 4.0 "${name}.musicxml" exportado!`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setExportMenuOpen(false);
    try {
      const text = await file.text();
      if (/\.(cifra|json)$/i.test(file.name) || text.trim().startsWith('{')) {
        importCifraBundle(text);
      } else {
        const imported = importFromMusicXml(text, file.name);
        importSongDocument(imported);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao importar arquivo.');
    }
    e.target.value = '';
  };

  const hasMultipleSongs = totalSongsInScope > 1;

  return (
    <header
      data-testid="stage-top-bar"
      className="relative z-40 shrink-0 mx-auto w-full max-w-[1060px] rounded-2xl bg-[#2f2f2f]/95 px-2 sm:px-3.5 py-1.5 sm:py-2 [@media(max-height:520px)]:py-1 text-neutral-100 shadow-2xl ring-1 ring-white/10 backdrop-blur"
    >
      <div
        data-testid="stage-top-bar-grid"
        className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-1.5 [@media(max-height:520px)]:gap-y-1 min-[820px]:flex min-[820px]:flex-nowrap min-[820px]:items-center min-[820px]:justify-between min-[820px]:gap-x-2"
      >
        {/* Row 1 Left (< 820px) / Left Edge (>= 820px): Setlists Drawer Toggle */}
        {onToggleSidebar && (
          <button
            type="button"
            data-testid="stage-sidebar-toggle"
            aria-label="Mostrar ou ocultar lista de músicas"
            aria-expanded={sidebarOpen}
            title={sidebarOpen ? 'Recolher lista de músicas e setlists' : 'Expandir lista de músicas e setlists'}
            onClick={onToggleSidebar}
            className={`col-start-1 row-start-1 min-[820px]:order-1 flex h-9 [@media(max-height:520px)]:h-8 w-9 sm:w-auto sm:px-2.5 min-[820px]:h-8 shrink-0 items-center justify-center gap-1.5 rounded-xl text-xs font-medium transition ${
              sidebarOpen
                ? 'bg-amber-400 text-neutral-950 shadow-sm'
                : 'bg-[#232323] text-neutral-200 hover:bg-[#424242]'
            }`}
          >
            <ListMusic className="h-4 w-4 min-[820px]:h-3.5 min-[820px]:w-3.5 shrink-0" />
            <span className="hidden sm:inline">Setlists</span>
          </button>
        )}

        {/* Row 1 Center (< 820px) / Center Zone (>= 820px): Previous / Fluid Title / Next Song */}
        <div
          data-testid="stage-nav-zone"
          className="col-start-2 row-start-1 min-[820px]:order-3 flex min-w-0 min-[820px]:flex-1 items-center justify-center gap-1 min-[820px]:gap-1.5"
        >
          <button
            type="button"
            disabled={!hasMultipleSongs}
            title="Música anterior (←)"
            aria-label="Música anterior"
            onClick={() => stepActiveSongInSetlist(-1)}
            className="flex h-9 [@media(max-height:520px)]:h-8 w-8 min-[820px]:h-8 min-[820px]:w-auto shrink-0 items-center justify-center gap-1 rounded-xl bg-[#232323] min-[820px]:px-2 xl:px-2.5 text-xs font-medium text-neutral-200 hover:bg-[#424242] disabled:opacity-35 transition"
          >
            <ChevronLeft className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Anterior</span>
          </button>

          <div
            data-testid="stage-title-slot"
            className="min-w-0 flex-1 lg:flex-none lg:w-[205px] overflow-hidden px-0.5 min-[820px]:px-1 text-center"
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
            className="flex h-9 [@media(max-height:520px)]:h-8 w-8 min-[820px]:h-8 min-[820px]:w-auto shrink-0 items-center justify-center gap-1 rounded-xl bg-[#232323] min-[820px]:px-2 xl:px-2.5 text-xs font-medium text-neutral-200 hover:bg-[#424242] disabled:opacity-35 transition"
          >
            <span className="hidden xl:inline">Próxima</span>
            <ChevronRight className="h-4 w-4 shrink-0" />
          </button>
        </div>

        {/* Row 1 Right (< 820px) / Far Right (>= 820px): Switch to Editor Mode */}
        <button
          type="button"
          title="Abrir modo Editor (Esc)"
          aria-label="Abrir modo Editor"
          onClick={toggleFocusMode}
          className="col-start-3 row-start-1 min-[820px]:order-5 flex h-9 [@media(max-height:520px)]:h-8 min-[820px]:h-8 shrink-0 items-center gap-1 sm:gap-1.5 rounded-xl bg-amber-400 px-2.5 sm:px-3 text-[11.5px] sm:text-xs font-semibold text-neutral-950 hover:bg-amber-300 transition"
        >
          <PenLine className="h-3.5 w-3.5 shrink-0" />
          <span>Editor</span>
        </button>

        {/* Row 2 (< 820px, incl. 768px portrait tablets): Musical tools on left, View tools on right.
            On >= 820px (landscape phones 850px, landscape tablets 1024px, desktop), `contents` unwraps into 1 clean row! */}
        <div
          data-testid="stage-mobile-tools-row"
          className="col-span-3 row-start-2 flex items-center justify-between gap-1.5 min-[820px]:contents"
        >
          {/* Transpose + BPM Group */}
          <div className="min-[820px]:order-2 flex items-center gap-1 sm:gap-1.5 shrink-0">
            <div className="flex items-center gap-1 shrink-0">
              <span className="hidden lg:inline text-[11px] font-medium text-neutral-400 mr-0.5">
                Tom
              </span>
              <button
                type="button"
                title="Meio tom abaixo"
                onClick={() => handleStepSemitone(-1)}
                className="flex h-8 min-[410px]:h-9 [@media(max-height:520px)]:h-8 w-7 min-[410px]:w-8 sm:w-9 min-[820px]:h-7 min-[820px]:w-7 min-[820px]:[@media(hover:none)]:h-9 min-[820px]:[@media(hover:none)]:w-9 [@media(max-height:520px)]:[@media(hover:none)]:h-8 [@media(max-height:520px)]:[@media(hover:none)]:w-8 shrink-0 items-center justify-center rounded-lg bg-[#232323] text-neutral-200 hover:bg-[#424242] transition"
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
                triggerClassName="inline-flex h-8 min-[410px]:h-9 [@media(max-height:520px)]:h-8 min-[820px]:h-7 min-[820px]:[@media(hover:none)]:h-9 [@media(max-height:520px)]:[@media(hover:none)]:h-8 w-[44px] min-[410px]:w-[48px] sm:w-[54px] shrink-0 items-center justify-between gap-0.5 sm:gap-1 rounded-lg bg-[#232323] px-1.5 sm:px-2 text-xs font-bold text-amber-300 outline-none ring-1 ring-white/10 hover:bg-[#2f2f2f] hover:ring-amber-400/50 cursor-pointer transition"
              />

              <button
                type="button"
                title="Meio tom acima"
                onClick={() => handleStepSemitone(1)}
                className="flex h-8 min-[410px]:h-9 [@media(max-height:520px)]:h-8 w-7 min-[410px]:w-8 sm:w-9 min-[820px]:h-7 min-[820px]:w-7 min-[820px]:[@media(hover:none)]:h-9 min-[820px]:[@media(hover:none)]:w-9 [@media(max-height:520px)]:[@media(hover:none)]:h-8 [@media(max-height:520px)]:[@media(hover:none)]:w-8 shrink-0 items-center justify-center rounded-lg bg-[#232323] text-neutral-200 hover:bg-[#424242] transition"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>

              {/* Fixed-slot transpose reset icon (hidden on narrow phones when 0 to save row width) */}
              <button
                type="button"
                title="Voltar ao tom original"
                aria-label="Voltar ao tom original"
                disabled={stageTransposeSemitones === 0}
                onClick={() => setStageTranspose(0, false)}
                className={`${
                  stageTransposeSemitones !== 0
                    ? 'flex bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/40 hover:bg-amber-500/30 cursor-pointer'
                    : 'hidden sm:flex bg-[#232323]/60 text-neutral-500 opacity-35 cursor-default'
                } h-8 min-[410px]:h-9 [@media(max-height:520px)]:h-8 w-7 min-[410px]:w-8 sm:w-9 min-[820px]:h-7 min-[820px]:w-7 min-[820px]:[@media(hover:none)]:h-9 min-[820px]:[@media(hover:none)]:w-9 [@media(max-height:520px)]:[@media(hover:none)]:h-8 [@media(max-height:520px)]:[@media(hover:none)]:w-8 shrink-0 items-center justify-center rounded-lg transition`}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Subtle Blinking BPM Indicator */}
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
              className="flex h-8 min-[410px]:h-9 [@media(max-height:520px)]:h-8 min-[820px]:h-7 min-[820px]:[@media(hover:none)]:h-9 [@media(max-height:520px)]:[@media(hover:none)]:h-8 min-w-[46px] min-[410px]:min-w-[52px] sm:w-[80px] lg:w-[84px] shrink-0 items-center justify-center gap-1 sm:gap-1.5 rounded-full bg-[#232323] px-1.5 min-[410px]:px-2 ring-1 ring-white/5 hover:ring-amber-400/40 disabled:opacity-45 transition"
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
                {bpm && bpm > 0 ? (
                  <>
                    {bpm}
                    <span className="hidden sm:inline"> BPM</span>
                  </>
                ) : (
                  <>
                    ---
                    <span className="hidden sm:inline"> BPM</span>
                  </>
                )}
              </span>
            </button>
          </div>

          {/* Right Tools Group: View Mode + Zoom + Highlighter */}
          <div className="min-[820px]:order-4 flex items-center gap-1 sm:gap-1.5 shrink-0">
          <div ref={layoutMenuRef} className="sm:relative">
            <button
              type="button"
              data-testid="stage-page-layout-btn"
              aria-label="Modo de visualização da cifra"
              aria-expanded={layoutMenuOpen}
              aria-haspopup="dialog"
              title={
                stagePageLayout === 'line'
                  ? 'Modo de visualização: Em linha (clique para alterar ou configurar)'
                  : stagePageLayout === 'single'
                    ? 'Modo de visualização: 1 página por vez (clique para alterar)'
                    : 'Modo de visualização: Todas as páginas (clique para alterar)'
              }
              onClick={(e) => {
                e.stopPropagation();
                setZoomMenuOpen(false);
                setHighlightMenuOpen(false);
                setExportMenuOpen(false);
                setLayoutMenuOpen((o) => !o);
              }}
              className={`flex h-8 w-8 min-[410px]:h-9 min-[410px]:w-9 [@media(max-height:520px)]:h-8 [@media(max-height:520px)]:w-8 min-[820px]:h-8 min-[820px]:w-8 min-[820px]:[@media(hover:none)]:h-9 min-[820px]:[@media(hover:none)]:w-9 items-center justify-center rounded-xl transition cursor-pointer ${
                stagePageLayout !== 'all'
                  ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/50 hover:bg-amber-500/30'
                  : 'bg-[#232323] text-neutral-200 hover:bg-[#424242] hover:text-white'
              }`}
            >
              {stagePageLayout === 'line' ? (
                <MoveHorizontal className="h-4 w-4" />
              ) : stagePageLayout === 'single' ? (
                <RectangleVertical className="h-4 w-4" />
              ) : (
                <Columns2 className="h-4 w-4" />
              )}
            </button>

            {layoutMenuOpen && (
              <div
                ref={layoutPopoverRef}
                role="dialog"
                aria-label="Modo de visualização"
                data-testid="stage-layout-popover"
                onClick={(e) => e.stopPropagation()}
                className="absolute inset-x-0 top-[calc(100%+8px)] z-50 mx-auto w-full max-w-[320px] max-h-[calc(100dvh-118px)] overflow-y-auto overscroll-contain sm:inset-x-auto sm:right-0 sm:mx-0 sm:w-72 sm:max-w-none min-[820px]:max-h-[calc(100dvh-84px)] rounded-xl bg-[#252525] p-2 shadow-2xl ring-1 ring-white/15 space-y-1.5"
              >
                <div className="px-1.5 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                  Modo de visualização
                </div>

                {/* Option 1: All pages */}
                <button
                  type="button"
                  data-testid="stage-layout-opt-all"
                  onClick={() => {
                    resetStageAutoScroll();
                    setStagePageLayout('all');
                    setLayoutMenuOpen(false);
                  }}
                  className={`flex w-full [@media(hover:none)]:min-h-[44px] items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                    stagePageLayout === 'all'
                      ? 'bg-white/14 font-semibold text-white ring-1 ring-amber-400/50'
                      : 'bg-[#2f2f2f] text-neutral-200 hover:bg-white/10'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Columns2 className="h-4 w-4 shrink-0 text-amber-300/90" />
                    <span className="min-w-0">
                      <span className="block leading-tight">Todas as páginas</span>
                      <span className="block text-[10px] font-normal text-neutral-400">
                        Exibe todas as páginas lado a lado
                      </span>
                    </span>
                  </span>
                  {stagePageLayout === 'all' && <Check className="h-3.5 w-3.5 text-amber-300 shrink-0" />}
                </button>

                {/* Option 2: Single page */}
                <button
                  type="button"
                  data-testid="stage-layout-opt-single"
                  onClick={() => {
                    resetStageAutoScroll();
                    setStageCurrentPage(0);
                    setStagePageLayout('single');
                    setLayoutMenuOpen(false);
                  }}
                  className={`flex w-full [@media(hover:none)]:min-h-[44px] items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                    stagePageLayout === 'single'
                      ? 'bg-white/14 font-semibold text-white ring-1 ring-amber-400/50'
                      : 'bg-[#2f2f2f] text-neutral-200 hover:bg-white/10'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <RectangleVertical className="h-4 w-4 shrink-0 text-amber-300/90" />
                    <span className="min-w-0">
                      <span className="block leading-tight">1 página por vez</span>
                      <span className="block text-[10px] font-normal text-neutral-400">
                        Toque nas laterais ou arraste para trocar
                      </span>
                    </span>
                  </span>
                  {stagePageLayout === 'single' && <Check className="h-3.5 w-3.5 text-amber-300 shrink-0" />}
                </button>

                {/* Option 3: Single Line ("Em linha") + dedicated side arrow for its settings */}
                <div
                  className={`flex items-stretch gap-1 rounded-lg p-0.5 transition ${
                    stagePageLayout === 'line'
                      ? 'bg-white/14 ring-1 ring-amber-400/50'
                      : 'bg-[#2f2f2f]'
                  }`}
                >
                  <button
                    type="button"
                    data-testid="stage-layout-opt-line"
                    onClick={() => {
                      setStagePageLayout('line');
                    }}
                    className={`flex flex-1 [@media(hover:none)]:min-h-[44px] items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition cursor-pointer ${
                      stagePageLayout === 'line'
                        ? 'font-semibold text-white'
                        : 'text-neutral-200 hover:bg-white/8'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <MoveHorizontal className="h-4 w-4 shrink-0 text-amber-300/90" />
                      <span className="min-w-0">
                        <span className="block leading-tight">Em linha</span>
                        <span className="block text-[10px] font-normal text-neutral-400">
                          Faixa contínua ampliada com scroll
                        </span>
                      </span>
                    </span>
                    {stagePageLayout === 'line' && <Check className="h-3.5 w-3.5 text-amber-300 shrink-0" />}
                  </button>

                  <button
                    type="button"
                    data-testid="stage-line-settings-toggle"
                    aria-label="Configurações do modo Em linha"
                    aria-expanded={lineSettingsOpen}
                    title="Configurações do modo Em linha"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLineSettingsOpen((open) => !open);
                    }}
                    className={`flex w-8 [@media(hover:none)]:w-11 shrink-0 items-center justify-center rounded-md border-l border-white/10 transition cursor-pointer ${
                      lineSettingsOpen
                        ? 'bg-amber-400/20 text-amber-300'
                        : 'text-neutral-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {lineSettingsOpen ? (
                      <ChevronDown className="h-4 w-4" />
                    ) : (
                      <ChevronRight className="h-4 w-4" />
                    )}
                  </button>
                </div>

                {/* Expandable settings panel for "Em linha" mode */}
                {lineSettingsOpen && (
                  <div
                    data-testid="stage-line-settings-panel"
                    className="mt-1 space-y-2.5 rounded-lg bg-[#1d1d1d] p-2.5 ring-1 ring-white/10"
                  >
                    {/* 1. Repeats behavior */}
                    <div className="space-y-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                        Retornellos e voltas
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          data-testid="stage-line-repeats-keep"
                          aria-pressed={!stageLineExpandRepeats}
                          onClick={() => setStageLineExpandRepeats(false)}
                          className={`[@media(hover:none)]:min-h-[40px] rounded-md px-2 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                            !stageLineExpandRepeats
                              ? 'bg-amber-400 text-neutral-950 font-semibold'
                              : 'bg-[#2c2c2c] text-neutral-300 hover:bg-white/10'
                          }`}
                        >
                          Manter símbolos
                        </button>
                        <button
                          type="button"
                          data-testid="stage-line-repeats-expand"
                          aria-pressed={stageLineExpandRepeats}
                          onClick={() => setStageLineExpandRepeats(true)}
                          className={`[@media(hover:none)]:min-h-[40px] rounded-md px-2 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                            stageLineExpandRepeats
                              ? 'bg-amber-400 text-neutral-950 font-semibold'
                              : 'bg-[#2c2c2c] text-neutral-300 hover:bg-white/10'
                          }`}
                        >
                          Expandir linear
                        </button>
                      </div>
                    </div>

                    {/* 2. Scroll speed mode */}
                    <div className="space-y-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                        Velocidade do auto-scroll
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          data-testid="stage-line-scroll-bpm"
                          aria-pressed={stageLineScrollMode === 'bpm'}
                          onClick={() => setStageLineScrollMode('bpm')}
                          className={`[@media(hover:none)]:min-h-[40px] rounded-md px-2 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                            stageLineScrollMode === 'bpm'
                              ? 'bg-amber-400 text-neutral-950 font-semibold'
                              : 'bg-[#2c2c2c] text-neutral-300 hover:bg-white/10'
                          }`}
                        >
                          Scroll por BPM
                        </button>
                        <button
                          type="button"
                          data-testid="stage-line-scroll-adaptive"
                          aria-pressed={stageLineScrollMode === 'adaptive'}
                          onClick={() => setStageLineScrollMode('adaptive')}
                          className={`[@media(hover:none)]:min-h-[40px] rounded-md px-2 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                            stageLineScrollMode === 'adaptive'
                              ? 'bg-amber-400 text-neutral-950 font-semibold'
                              : 'bg-[#2c2c2c] text-neutral-300 hover:bg-white/10'
                          }`}
                        >
                          Scroll adaptativo
                        </button>
                      </div>
                      {stageLineScrollMode === 'adaptive' && (
                        <div className="text-[10px] text-neutral-400 leading-snug">
                          Ajusta o andamento pelos últimos 4 arrastes na tela
                        </div>
                      )}
                    </div>

                    {/* 3. Strip size / zoom */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                          Tamanho da faixa
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span
                            data-testid="stage-line-zoom-value"
                            className="font-mono text-[11px] font-bold text-amber-300 tabular-nums"
                          >
                            {stageLineZoomPct}%
                          </span>
                          {stageLineZoomPct !== 100 && (
                            <button
                              type="button"
                              onClick={() => resetStageLineZoom()}
                              className="rounded bg-white/10 px-2 py-1 text-[10px] font-medium text-neutral-200 hover:bg-white/20 transition cursor-pointer"
                            >
                              100%
                            </button>
                          )}
                        </div>
                      </div>
                      <AppSlider
                        ariaLabel="Tamanho da faixa em linha"
                        min={60}
                        max={220}
                        step={5}
                        value={stageLineZoomPct}
                        onChange={(pct) => setStageLineZoom(pct / 100)}
                      />
                    </div>

                    {/* 4. Visual count-in (1..4 bars) & Guide arrow toggles */}
                    <div className="space-y-1 border-t border-white/10 pt-2">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={stageLineCountIn}
                        data-testid="stage-line-countin-toggle"
                        onClick={() => setStageLineCountIn(!stageLineCountIn)}
                        className="flex w-full [@media(hover:none)]:min-h-[40px] items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-[11.5px] text-neutral-200 hover:bg-white/8 transition cursor-pointer"
                      >
                        <span>
                          Pré-contagem
                          {stageLineCountIn
                            ? ` (${stageLineCountInBars} ${stageLineCountInBars === 1 ? 'compasso' : 'compassos'})`
                            : ''}
                        </span>
                        <span
                          className={`inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition ${
                            stageLineCountIn ? 'bg-amber-400 justify-end' : 'bg-neutral-600 justify-start'
                          }`}
                        >
                          <span className="h-3 w-3 rounded-full bg-white shadow" />
                        </span>
                      </button>

                      {stageLineCountIn && (
                        <div
                          data-testid="stage-line-countin-bars-selector"
                          className="grid grid-cols-4 gap-1 px-1 pb-1"
                        >
                          {([1, 2, 3, 4] as const).map((bars) => {
                            const active = stageLineCountInBars === bars;
                            return (
                              <button
                                key={bars}
                                type="button"
                                data-testid={`stage-line-countin-bars-${bars}`}
                                aria-pressed={active}
                                onClick={() => setStageLineCountInBars(bars)}
                                className={`rounded-md py-1 [@media(hover:none)]:min-h-[34px] text-[10.5px] font-medium transition cursor-pointer ${
                                  active
                                    ? 'bg-amber-400 text-neutral-950 font-semibold'
                                    : 'bg-[#2c2c2c] text-neutral-300 hover:bg-white/10'
                                }`}
                              >
                                {bars} comp.
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <button
                        type="button"
                        role="switch"
                        aria-checked={stageLineShowGuide}
                        data-testid="stage-line-guide-toggle"
                        onClick={() => setStageLineShowGuide(!stageLineShowGuide)}
                        className="flex w-full [@media(hover:none)]:min-h-[40px] items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-[11.5px] text-neutral-200 hover:bg-white/8 transition cursor-pointer"
                      >
                        <span>Seta guia abaixo da cifra</span>
                        <span
                          className={`inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition ${
                            stageLineShowGuide ? 'bg-amber-400 justify-end' : 'bg-neutral-600 justify-start'
                          }`}
                        >
                          <span className="h-3 w-3 rounded-full bg-white shadow" />
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Stage paper theme (visual-only on stage, never affects PDF export) */}
                <div className="border-t border-white/10 pt-2 space-y-1.5">
                  <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                    Papel no palco
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: 'white', label: 'Branco', dotClass: 'bg-white ring-black/25' },
                        { id: 'warm', label: 'Quente', dotClass: 'bg-[#ecd09c] ring-amber-900/40' },
                        { id: 'dark', label: 'Noturno', dotClass: 'bg-[#171717] ring-white/40' },
                      ] as const satisfies ReadonlyArray<{
                        id: StagePaperTheme;
                        label: string;
                        dotClass: string;
                      }>
                    ).map((opt) => {
                      const active = stagePaperTheme === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`stage-paper-theme-${opt.id}`}
                          aria-pressed={active}
                          onClick={() => setStagePaperTheme(opt.id)}
                          className={`flex [@media(hover:none)]:min-h-[40px] items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                            active
                              ? 'bg-white/15 font-semibold text-white ring-1 ring-amber-400/60'
                              : 'bg-[#2f2f2f] text-neutral-300 hover:bg-white/10'
                          }`}
                        >
                          <span className={`h-3 w-3 rounded-full ring-1 shrink-0 ${opt.dotClass}`} />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div ref={zoomMenuRef} className="sm:relative">
            <button
              type="button"
              data-testid="stage-zoom-btn"
              title={
                isStageZoomed
                  ? `Zoom da visualização (${stageZoomPct}%) · Ctrl + Scroll`
                  : 'Zoom da visualização (Ctrl + Scroll)'
              }
              aria-label="Zoom da visualização"
              aria-expanded={zoomMenuOpen}
              aria-haspopup="dialog"
              onClick={(e) => {
                e.stopPropagation();
                setLayoutMenuOpen(false);
                setHighlightMenuOpen(false);
                setExportMenuOpen(false);
                setZoomMenuOpen((o) => !o);
              }}
              className={`flex h-8 w-8 min-[410px]:h-9 min-[410px]:w-9 [@media(max-height:520px)]:h-8 [@media(max-height:520px)]:w-8 min-[820px]:h-8 min-[820px]:w-8 min-[820px]:[@media(hover:none)]:h-9 min-[820px]:[@media(hover:none)]:w-9 items-center justify-center rounded-xl transition cursor-pointer ${
                isStageZoomed
                  ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/50 hover:bg-amber-500/30'
                  : 'bg-[#232323] text-neutral-200 hover:bg-[#424242] hover:text-white'
              }`}
            >
              <ZoomIn className="h-4 w-4" />
            </button>

            {zoomMenuOpen && (
              <div
                ref={zoomPopoverRef}
                role="dialog"
                aria-label="Controle de zoom"
                data-testid="stage-zoom-popover"
                onClick={(e) => e.stopPropagation()}
                className="absolute inset-x-0 top-[calc(100%+8px)] z-50 mx-auto w-full max-w-[300px] sm:inset-x-auto sm:right-0 sm:mx-0 sm:w-60 sm:max-w-none rounded-xl bg-[#252525] p-3 shadow-2xl ring-1 ring-white/15 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-semibold uppercase tracking-wider text-neutral-400">
                    Zoom
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span
                      data-testid="stage-zoom-value"
                      className="font-mono text-xs font-bold text-amber-300 tabular-nums"
                    >
                      {stageZoomPct}%
                    </span>
                    {isStageZoomed && (
                      <button
                        type="button"
                        onClick={() => (isLineMode ? resetStageLineZoom() : resetStageZoom())}
                        className="rounded-md bg-white/10 px-2 py-1 text-[10px] font-medium text-neutral-200 hover:bg-white/20 transition cursor-pointer"
                      >
                        100%
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Diminuir zoom"
                    onClick={() => (isLineMode ? adjustStageLineZoom(-0.1) : adjustStageZoom(-0.1))}
                    className="flex h-7 w-7 [@media(hover:none)]:h-10 [@media(hover:none)]:w-10 shrink-0 items-center justify-center rounded-lg bg-[#323232] text-neutral-200 hover:bg-white/15 transition cursor-pointer"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <AppSlider
                    ariaLabel="Slider de zoom da visualização"
                    min={isLineMode ? 60 : 50}
                    max={isLineMode ? 220 : 300}
                    step={5}
                    value={stageZoomPct}
                    onChange={(pct) =>
                      isLineMode ? setStageLineZoom(pct / 100) : setStageZoom(pct / 100)
                    }
                  />
                  <button
                    type="button"
                    aria-label="Aumentar zoom"
                    onClick={() => (isLineMode ? adjustStageLineZoom(0.1) : adjustStageZoom(0.1))}
                    className="flex h-7 w-7 [@media(hover:none)]:h-10 [@media(hover:none)]:w-10 shrink-0 items-center justify-center rounded-lg bg-[#323232] text-neutral-200 hover:bg-white/15 transition cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="text-[10px] text-neutral-400 text-center">
                  Ctrl + Scroll · Ctrl+0 (100%) · Pinçar
                </div>
              </div>
            )}
          </div>

          <div ref={highlightMenuRef} className="sm:relative">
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
                setLayoutMenuOpen(false);
                setZoomMenuOpen(false);
                setExportMenuOpen(false);
                setHighlightMenuOpen((o) => !o);
              }}
              className={`flex h-8 w-8 min-[410px]:h-9 min-[410px]:w-9 [@media(max-height:520px)]:h-8 [@media(max-height:520px)]:w-8 min-[820px]:h-8 min-[820px]:w-8 min-[820px]:[@media(hover:none)]:h-9 min-[820px]:[@media(hover:none)]:w-9 items-center justify-center rounded-xl transition cursor-pointer ${
                activeSwatch
                  ? activeSwatch.activeButtonClass
                  : 'bg-[#232323] text-neutral-200 hover:bg-[#424242] hover:text-white'
              }`}
            >
              <Highlighter className="h-4 w-4" />
            </button>

            {highlightMenuOpen && (
              <div
                ref={highlightPopoverRef}
                role="dialog"
                aria-label="Cor do marca-texto de forma"
                data-testid="stage-form-highlight-popover"
                onClick={(e) => e.stopPropagation()}
                className="absolute inset-x-0 top-[calc(100%+8px)] z-50 mx-auto w-full max-w-[300px] max-h-[calc(100dvh-118px)] overflow-y-auto overscroll-contain sm:inset-x-auto sm:right-0 sm:mx-0 sm:w-60 sm:max-w-none min-[820px]:max-h-[calc(100dvh-84px)] rounded-xl bg-[#252525] p-2 shadow-2xl ring-1 ring-white/15 space-y-2"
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

          {/* Export / Import menu (mirrors Editor toolbar, exporting visualized key & active form highlighter!) */}
          <div ref={exportMenuRef} className="sm:relative">
            <button
              type="button"
              data-testid="stage-export-btn"
              title="Exportar / Importar (PDF com tom e marca-texto do visualizador, .cifra, MusicXML)"
              aria-label="Exportar e importar"
              aria-expanded={exportMenuOpen}
              aria-haspopup="menu"
              disabled={exportingPdf}
              onClick={(e) => {
                e.stopPropagation();
                setLayoutMenuOpen(false);
                setZoomMenuOpen(false);
                setHighlightMenuOpen(false);
                setExportMenuOpen((o) => !o);
              }}
              className={`flex h-8 w-8 min-[410px]:h-9 min-[410px]:w-9 [@media(max-height:520px)]:h-8 [@media(max-height:520px)]:w-8 min-[820px]:h-8 min-[820px]:w-8 min-[820px]:[@media(hover:none)]:h-9 min-[820px]:[@media(hover:none)]:w-9 items-center justify-center rounded-xl transition cursor-pointer disabled:opacity-45 ${
                exportMenuOpen
                  ? 'bg-amber-400 text-neutral-950 shadow-sm'
                  : 'bg-[#232323] text-neutral-200 hover:bg-[#424242] hover:text-white'
              }`}
            >
              <Download className="h-4 w-4" />
            </button>

            {exportMenuOpen && (
              <div
                ref={exportPopoverRef}
                role="menu"
                aria-label="Exportar e importar no modo visualização"
                data-testid="stage-export-popover"
                onClick={(e) => e.stopPropagation()}
                className="absolute inset-x-0 top-[calc(100%+8px)] z-50 mx-auto w-full max-w-[300px] max-h-[calc(100dvh-118px)] overflow-y-auto overscroll-contain sm:inset-x-auto sm:right-0 sm:mx-0 sm:w-60 sm:max-w-none min-[820px]:max-h-[calc(100dvh-84px)] rounded-xl bg-[#252525] p-1.5 shadow-2xl ring-1 ring-white/15 text-xs"
              >
                <button
                  type="button"
                  role="menuitem"
                  data-testid="stage-export-pdf-btn"
                  onClick={() => void handleExportPdf()}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-amber-500/20 hover:text-amber-200 transition cursor-pointer"
                >
                  <FileText className="h-4 w-4 shrink-0 text-amber-400" />
                  <div>
                    <div className="font-medium">Exportar PDF (1:1 iReal)</div>
                    <div className="text-[10px] text-neutral-400">
                      {stageTransposeSemitones !== 0 || activeSwatch
                        ? 'Com tom e marca-texto ativos'
                        : 'Vetorial idêntico à tela'}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="stage-export-setlist-pdf-btn"
                  onClick={() => void handleExportSetlistPdf()}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition cursor-pointer"
                >
                  <FileText className="h-4 w-4 shrink-0 text-neutral-300" />
                  <div>
                    <div className="font-medium">Exportar Setlist PDF</div>
                    <div className="text-[10px] text-neutral-400">
                      {activeSwatch
                        ? 'Caderno com tons e marca-texto'
                        : 'Caderno completo do show'}
                    </div>
                  </div>
                </button>
                <div className="my-1 border-t border-white/10" />
                <button
                  type="button"
                  role="menuitem"
                  data-testid="stage-export-cifra-btn"
                  onClick={handleExportSongCifra}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition cursor-pointer"
                >
                  <Share2 className="h-4 w-4 shrink-0 text-amber-300" />
                  <div>
                    <div className="font-medium">Exportar Cifra (.cifra)</div>
                    <div className="text-[10px] text-neutral-400">
                      {stageTransposeSemitones !== 0
                        ? 'Editável no tom atual'
                        : 'Arquivo editável da música'}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="stage-export-setlist-cifra-btn"
                  onClick={handleExportSetlistCifra}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition cursor-pointer"
                >
                  <Share2 className="h-4 w-4 shrink-0 text-emerald-300" />
                  <div>
                    <div className="font-medium">Exportar Setlist (.cifra)</div>
                    <div className="text-[10px] text-neutral-400">Setlist + músicas + tons</div>
                  </div>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleExportLibraryCifra}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition cursor-pointer"
                >
                  <Share2 className="h-4 w-4 shrink-0 text-neutral-300" />
                  <div>
                    <div className="font-medium">Exportar Biblioteca (.cifra)</div>
                    <div className="text-[10px] text-neutral-400">Backup completo editável</div>
                  </div>
                </button>
                <div className="my-1 border-t border-white/10" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleExportMusicXml}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition cursor-pointer"
                >
                  <FileCode2 className="h-4 w-4 shrink-0 text-sky-400" />
                  <div>
                    <div className="font-medium">Exportar MusicXML 4.0</div>
                    <div className="text-[10px] text-neutral-400">MuseScore, Dorico, Finale</div>
                  </div>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => importInputRef.current?.click()}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition cursor-pointer"
                >
                  <Upload className="h-4 w-4 shrink-0 text-emerald-400" />
                  <div>
                    <div className="font-medium">Importar (.cifra / MusicXML)</div>
                    <div className="text-[10px] text-neutral-400">Abrir .cifra, .musicxml, .xml</div>
                  </div>
                </button>
              </div>
            )}

            <input
              ref={importInputRef}
              type="file"
              accept=".cifra,.json,.musicxml,.xml"
              className="hidden"
              onChange={(e) => void handleImportFile(e)}
            />
          </div>
          </div>
        </div>
      </div>
    </header>
  );
};
