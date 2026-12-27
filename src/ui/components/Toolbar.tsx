import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ClipboardCopy,
  ClipboardPaste,
  Download,
  Eraser,
  Eye,
  FileCode2,
  FileText,
  ListMusic,
  ListTree,
  PlusSquare,
  Redo2,
  Search,
  Settings,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Type,
  Undo2,
  Upload,
  Wrench,
  ZoomIn,
} from 'lucide-react';
import { UpdateCheckButton } from './UpdateCheckButton';
import { GoogleSyncButton } from './GoogleSyncButton';
import { AppSlider } from './CustomControls';
import { useViewportClamp } from '../hooks/useViewportClamp';
import { useCifraStore } from '../../store/useCifraStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import {
  computeKeyTransposition,
  getSongWrittenKey,
  transposeSongForView,
} from '../../core/chord/chordEngine';
import { getEffectiveTimeSignature, getSetlistEntries } from '../../core/model/defaults';
import {
  effectiveEventQuarterBeats,
  measureCapacityInQuarterBeats,
} from '../../core/render/rhythmRenderer';
import {
  serializeLibraryBundle,
  serializeSetlistBundle,
  serializeSongBundle,
} from '../../core/export/cifraBundle';
import { getFormRealBarStats } from '../../core/patterns/formUnroller';
import {
  exportSongsToPdfBytes,
  sanitizeExportFilename,
  triggerDownload,
} from '../../core/pdf/pdfExporter';
import { exportToMusicXml, importFromMusicXml } from '../../core/musicxml/musicXmlCodec';

type ToolbarMenu = 'text' | 'transpose' | 'copy' | 'paste' | 'measures' | 'delete' | 'export' | null;

const ToolbarDivider: React.FC = () => (
  <div className="mx-0.5 h-6 w-px shrink-0 bg-white/10" aria-hidden="true" />
);

interface SplitMenuItem {
  label: string;
  shortcut?: string;
  danger?: boolean;
  onClick: () => void;
}

interface SplitToolButtonProps {
  menuId: Exclude<ToolbarMenu, null>;
  openMenu: ToolbarMenu;
  setOpenMenu: (m: ToolbarMenu) => void;
  title: string;
  moreTitle: string;
  ariaLabel: string;
  moreAriaLabel: string;
  icon: React.ReactNode;
  onPrimaryClick: () => void;
  items: SplitMenuItem[];
  compact?: boolean;
}

const SplitToolButton: React.FC<SplitToolButtonProps> = ({
  menuId,
  openMenu,
  setOpenMenu,
  title,
  moreTitle,
  ariaLabel,
  moreAriaLabel,
  icon,
  onPrimaryClick,
  items,
  compact = false,
}) => {
  const isOpen = openMenu === menuId;
  const menuRef = useRef<HTMLDivElement | null>(null);
  useViewportClamp(menuRef, isOpen);
  return (
    <div className="sm:relative flex items-center rounded-xl bg-[#2a2a2a] ring-1 ring-white/5">
      <button
        type="button"
        title={title}
        aria-label={ariaLabel}
        onClick={() => {
          setOpenMenu(null);
          onPrimaryClick();
        }}
        className={`flex h-8 ${
          compact ? 'w-[25px] min-[740px]:w-7' : 'w-7'
        } items-center justify-center rounded-l-xl text-neutral-200 hover:bg-[#444444] hover:text-white active:scale-95 transition`}
      >
        {icon}
      </button>
      <div className="h-4 w-px bg-white/10" />
      <button
        type="button"
        title={moreTitle}
        aria-label={moreAriaLabel}
        aria-expanded={isOpen}
        onClick={() => setOpenMenu(isOpen ? null : menuId)}
        className={`flex h-8 ${
          compact ? 'w-[17px] min-[740px]:w-5' : 'w-4 [@media(hover:none)]:w-6'
        } items-center justify-center rounded-r-xl transition ${
          isOpen
            ? 'bg-amber-400 text-neutral-950'
            : 'text-neutral-400 hover:bg-[#444444] hover:text-white'
        }`}
      >
        <ChevronDown className="h-3 w-3" />
      </button>

      {isOpen && (
        <div
          ref={menuRef}
          role="menu"
          className="absolute inset-x-1 top-[calc(100%+6px)] z-50 mx-auto max-w-[300px] max-h-[70dvh] overflow-y-auto sm:inset-x-auto sm:left-0 sm:top-10 sm:w-56 rounded-xl bg-[#262626] p-1.5 shadow-2xl ring-1 ring-white/15 text-xs"
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpenMenu(null);
                item.onClick();
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 [@media(hover:none)]:py-2.5 text-left transition ${
                item.danger
                  ? 'text-rose-300 hover:bg-rose-500/20'
                  : 'text-neutral-100 hover:bg-white/10'
              }`}
            >
              <span className="font-medium">{item.label}</span>
              {item.shortcut && (
                <kbd className="shrink-0 rounded bg-[#1a1a1a] px-1.5 py-0.5 text-[10px] text-neutral-400">
                  {item.shortcut}
                </kbd>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

interface ToolbarProps {
  onOpenMobileSidebar?: () => void;
  onOpenMobileInspector?: () => void;
  /** True on portrait phones (< 768px wide) AND short landscape phones (<= 520px tall) */
  compactMode?: boolean;
  /** True specifically on wide-but-short landscape smartphones (shows Google Sync in top row) */
  landscapeCompact?: boolean;
}

export const Toolbar: React.FC<ToolbarProps> = ({
  onOpenMobileSidebar,
  onOpenMobileInspector,
  compactMode = false,
  landscapeCompact = false,
}) => {
  const getActiveSong = useCifraStore((s) => s.getActiveSong);
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const activeSetlistId = useCifraStore((s) => s.activeSetlistId);
  const setlists = useCifraStore((s) => s.setlists);
  const cursor = useCifraStore((s) => s.cursor);
  const liveSuggestions = useCifraStore((s) => s.liveSuggestions);
  const focusMode = useCifraStore((s) => s.focusMode);
  const linearView = useCifraStore((s) => s.linearView);
  const sheetZoom = useCifraStore((s) => s.sheetZoom);
  const undoCount = useCifraStore((s) => s.undoStack.length);
  const redoCount = useCifraStore((s) => s.redoStack.length);

  const startInlineTextEdit = useCifraStore((s) => s.startInlineTextEdit);
  const startSecondaryChordEdit = useCifraStore((s) => s.startSecondaryChordEdit);
  const rhythmEdit = useCifraStore((s) => s.rhythmEdit);
  const startRhythmEdit = useCifraStore((s) => s.startRhythmEdit);
  const closeRhythmEdit = useCifraStore((s) => s.closeRhythmEdit);
  const staffEdit = useCifraStore((s) => s.staffEdit);
  const startStaffEdit = useCifraStore((s) => s.startStaffEdit);
  const closeStaffEdit = useCifraStore((s) => s.closeStaffEdit);
  const appendRhythmFigure = useCifraStore((s) => s.appendRhythmFigure);
  const toggleLastRhythmDot = useCifraStore((s) => s.toggleLastRhythmDot);
  const toggleLastRhythmTie = useCifraStore((s) => s.toggleLastRhythmTie);
  const toggleLastRhythmRest = useCifraStore((s) => s.toggleLastRhythmRest);
  const backspaceRhythmEvent = useCifraStore((s) => s.backspaceRhythmEvent);
  const setRhythmPosition = useCifraStore((s) => s.setRhythmPosition);
  const setRhythmStartOffset = useCifraStore((s) => s.setRhythmStartOffset);
  const deleteRhythmAnnotation = useCifraStore((s) => s.deleteRhythmAnnotation);
  const copySelection = useCifraStore((s) => s.copySelection);
  const selectAllMeasures = useCifraStore((s) => s.selectAllMeasures);
  const pasteAtCursor = useCifraStore((s) => s.pasteAtCursor);
  const pasteInsertAfterSelection = useCifraStore((s) => s.pasteInsertAfterSelection);
  const insertMeasureAfter = useCifraStore((s) => s.insertMeasureAfter);
  const duplicateSelection = useCifraStore((s) => s.duplicateSelection);
  const subdivideCurrentSlot = useCifraStore((s) => s.subdivideCurrentSlot);
  const clearCurrentSlot = useCifraStore((s) => s.clearCurrentSlot);
  const deleteSelectedMeasures = useCifraStore((s) => s.deleteSelectedMeasures);
  const transpose = useCifraStore((s) => s.transpose);
  const toggleEnharmonic = useCifraStore((s) => s.toggleEnharmonic);
  const setPatternModalOpen = useCifraStore((s) => s.setPatternModalOpen);
  const setSettingsModalOpen = useSettingsStore((s) => s.setSettingsModalOpen);
  const toggleLinearView = useCifraStore((s) => s.toggleLinearView);
  const toggleFocusMode = useCifraStore((s) => s.toggleFocusMode);
  const sidebarOpen = useCifraStore((s) => s.sidebarOpen);
  const toggleSidebar = useCifraStore((s) => s.toggleSidebar);
  const setSheetZoom = useCifraStore((s) => s.setSheetZoom);

  const activeSong = useMemo(
    () => songs.find((s) => s.id === activeSongId) ?? songs[0],
    [songs, activeSongId],
  );
  const formStats = useMemo(
    () => getFormRealBarStats(activeSong.measures),
    [activeSong.measures],
  );
  const setCommandPaletteOpen = useCifraStore((s) => s.setCommandPaletteOpen);
  const importSongDocument = useCifraStore((s) => s.importSongDocument);
  const importCifraBundle = useCifraStore((s) => s.importCifraBundle);
  const undo = useCifraStore((s) => s.undo);
  const redo = useCifraStore((s) => s.redo);
  const showToast = useCifraStore((s) => s.showToast);

  const [openMenu, setOpenMenu] = useState<ToolbarMenu>(null);
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const xmlInputRef = useRef<HTMLInputElement | null>(null);
  const toolbarRef = useRef<HTMLElement | null>(null);
  const rhythmPopoverRef = useRef<HTMLDivElement | null>(null);
  const transposePopoverRef = useRef<HTMLDivElement | null>(null);
  const exportPopoverRef = useRef<HTMLDivElement | null>(null);

  useViewportClamp(rhythmPopoverRef, Boolean(rhythmEdit));
  useViewportClamp(transposePopoverRef, openMenu === 'transpose');
  useViewportClamp(exportPopoverRef, openMenu === 'export');

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const handleExportPdf = async () => {
    const song = getActiveSong();
    setOpenMenu(null);
    try {
      setExportingPdf(true);
      const bytes = await exportSongsToPdfBytes([song]);
      const name = sanitizeExportFilename(song.meta.title || 'cifra', 'cifra');
      triggerDownload(bytes, `${name}.pdf`, 'application/pdf');
      showToast(`PDF vetorial "${name}.pdf" exportado (1:1 com a tela)!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao gerar PDF.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleExportSetlistPdf = async () => {
    const song = getActiveSong();
    const targetSl =
      (activeSetlistId ? setlists.find((sl) => sl.id === activeSetlistId) : undefined) ??
      setlists.find((sl) => sl.entries?.some((e) => e.songId === song.id)) ??
      setlists[0];
    const entries = targetSl
      ? getSetlistEntries(targetSl, songs)
      : [{ entry: { songId: song.id }, song }];
    const listSongs = entries.map(({ entry, song: s }) => {
      if (!entry.targetKey) return s;
      const written = getSongWrittenKey(s);
      const { semitones, preferFlat } = computeKeyTransposition(written.label, entry.targetKey);
      return semitones !== 0 ? transposeSongForView(s, semitones, preferFlat) : s;
    });
    const setlistName = sanitizeExportFilename(targetSl?.name || 'Setlist', 'Setlist');
    setOpenMenu(null);
    try {
      setExportingPdf(true);
      const bytes = await exportSongsToPdfBytes(listSongs);
      triggerDownload(bytes, `${setlistName}.pdf`, 'application/pdf');
      showToast(`Setlist PDF exportado (${listSongs.length} músicas)!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao gerar PDF da setlist.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleExportSongCifra = () => {
    const song = getActiveSong();
    setOpenMenu(null);
    const json = serializeSongBundle(song);
    const name = sanitizeExportFilename(song.meta.title || 'cifra', 'cifra');
    triggerDownload(json, `${name}.cifra`, 'application/json');
    showToast(`Arquivo editável "${name}.cifra" exportado!`);
  };

  const handleExportSetlistCifra = () => {
    const song = getActiveSong();
    const targetSl =
      (activeSetlistId ? setlists.find((sl) => sl.id === activeSetlistId) : undefined) ??
      setlists.find((sl) => sl.entries?.some((e) => e.songId === song.id)) ??
      setlists[0];
    if (!targetSl) {
      showToast('Nenhuma setlist para exportar.');
      return;
    }
    setOpenMenu(null);
    const json = serializeSetlistBundle(targetSl, songs);
    const name = sanitizeExportFilename(targetSl.name || 'Setlist', 'Setlist');
    triggerDownload(json, `${name}.cifra`, 'application/json');
    showToast(`Setlist editável "${name}.cifra" exportada!`);
  };

  const handleExportLibraryCifra = () => {
    setOpenMenu(null);
    const json = serializeLibraryBundle(setlists, songs);
    triggerDownload(json, 'Cifra_Biblioteca.cifra', 'application/json');
    showToast(`Biblioteca completa exportada (${songs.length} músicas)!`);
  };

  const handleExportMusicXml = () => {
    const song = getActiveSong();
    setOpenMenu(null);
    const xml = exportToMusicXml(song);
    const name = sanitizeExportFilename(song.meta.title || 'cifra', 'cifra');
    triggerDownload(xml, `${name}.musicxml`, 'application/vnd.recordare.musicxml+xml');
    showToast(`MusicXML 4.0 "${name}.musicxml" exportado!`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      if (file.name.toLowerCase().endsWith('.cifra') || file.name.toLowerCase().endsWith('.json')) {
        importCifraBundle(text);
      } else {
        const active = getActiveSong();
        const imported = importFromMusicXml(text, active.setlistId, songs.length);
        importSongDocument(imported);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao importar arquivo.');
    } finally {
      e.target.value = '';
      setOpenMenu(null);
    }
  };

  const btnCls = `relative flex h-8 ${
    compactMode ? 'w-[30px] min-[740px]:w-8' : 'w-8'
  } items-center justify-center rounded-xl bg-[#2a2a2a] text-neutral-200 ring-1 ring-white/5 hover:bg-[#444444] hover:text-white active:scale-95 transition`;

  return (
    <header
      ref={toolbarRef}
      data-testid="editor-toolbar"
      data-compact-mode={compactMode ? 'true' : 'false'}
      className={`relative z-30 flex ${
        compactMode ? 'min-h-[44px]' : 'min-h-[48px] sm:min-h-[54px]'
      } shrink-0 flex-wrap items-center justify-between gap-1.5 sm:gap-2 rounded-2xl bg-[#383838] px-2 sm:px-3 py-1.5 shadow-inner`}
    >
      {/* Mobile & Landscape-Phone compact header controls (drawers for Músicas, Ferramentas, Símbolos + 1-tap Undo + Ver + Update) */}
      <div
        data-testid="mobile-toolbar-row"
        className={`flex w-full min-w-0 items-center justify-between gap-1 ${
          compactMode ? '' : 'md:hidden'
        }`}
      >
        <div className="flex min-w-0 items-center gap-1">
          {onOpenMobileSidebar && (
            <button
              type="button"
              data-testid="mobile-sidebar-btn"
              aria-label="Abrir lista de músicas e setlists"
              onClick={onOpenMobileSidebar}
              className="flex h-8 shrink-0 items-center gap-1 rounded-xl bg-[#2a2a2a] px-2 text-xs font-medium text-neutral-200 ring-1 ring-white/5 hover:bg-[#444444]"
            >
              <ListMusic className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden min-[440px]:inline">Setlists</span>
            </button>
          )}
          <button
            type="button"
            data-testid="mobile-tools-toggle"
            aria-label="Expandir ou recolher barra de ferramentas"
            aria-expanded={mobileToolsOpen}
            onClick={() => setMobileToolsOpen((v) => !v)}
            className={`flex h-8 shrink-0 items-center gap-1 rounded-xl px-2 text-xs font-medium ring-1 ring-white/5 transition ${
              mobileToolsOpen
                ? 'bg-amber-400 text-neutral-950'
                : 'bg-[#2a2a2a] text-neutral-200 hover:bg-[#444444]'
            }`}
          >
            <Wrench className="h-3.5 w-3.5 shrink-0" />
            <span className="min-[410px]:hidden">Ferram.</span>
            <span className="hidden min-[410px]:inline">Ferramentas</span>
          </button>
          {onOpenMobileInspector && (
            <button
              type="button"
              data-testid="mobile-inspector-btn"
              aria-label="Abrir painel de símbolos e metadados"
              onClick={onOpenMobileInspector}
              className="flex h-8 shrink-0 items-center gap-1 rounded-xl bg-[#2a2a2a] px-2 text-xs font-medium text-neutral-200 ring-1 ring-white/5 hover:bg-[#444444]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
              <span className="min-[410px]:hidden">Símb.</span>
              <span className="hidden min-[410px]:inline">Símbolos</span>
            </button>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="mobile-undo-btn"
            title="Desfazer (Ctrl/Cmd + Z)"
            aria-label="Desfazer"
            disabled={undoCount === 0}
            onClick={undo}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#2a2a2a] text-neutral-200 ring-1 ring-white/5 hover:bg-[#444444] disabled:opacity-30 transition"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="mobile-redo-btn"
            title="Refazer (Ctrl/Cmd + Shift + Z)"
            aria-label="Refazer"
            disabled={redoCount === 0}
            onClick={redo}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#2a2a2a] text-neutral-200 ring-1 ring-white/5 hover:bg-[#444444] disabled:opacity-30 transition"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Modo de Visualização"
            onClick={toggleFocusMode}
            className="flex h-8 shrink-0 items-center gap-1 rounded-xl bg-amber-400 px-2 sm:px-2.5 text-xs font-bold text-neutral-950 shadow-sm"
          >
            <Eye className="h-3.5 w-3.5 shrink-0" />
            <span>Ver</span>
          </button>
        </div>
      </div>

      {/* Unified collapsible tools tray on phones (2 clean rows in portrait, 1 single row in landscape); normal split groups on desktop/tablets */}
      <div
        data-testid="editor-tools-tray"
        className={
          compactMode
            ? mobileToolsOpen
              ? 'flex w-full flex-wrap items-center gap-[3px] min-[740px]:gap-1 pt-1 border-t border-white/10'
              : 'hidden'
            : 'contents'
        }
      >
        {/* Left/Center grouped tools with dividers and split menus */}
        <div
          className={
            compactMode
              ? 'contents'
              : `${mobileToolsOpen ? 'flex' : 'hidden'} md:flex flex-wrap items-center gap-1.5`
          }
        >
        {/* Group 1: Text, Tablature Rhythm & Harmony */}
        <SplitToolButton
          compact={compactMode}
          menuId="text"
          openMenu={openMenu}
          setOpenMenu={setOpenMenu}
          title="Escrever texto na pauta (Ctrl/Cmd + T)"
          moreTitle="Mais opções de texto e acorde"
          ariaLabel="Escrever texto na pauta"
          moreAriaLabel="Mais opções de texto"
          icon={<Type className="h-[16px] w-[16px]" />}
          onPrimaryClick={() => startInlineTextEdit()}
          items={[
            {
              label: 'Texto na pauta',
              shortcut: 'Ctrl+T',
              onClick: () => startInlineTextEdit(),
            },
            {
              label: 'Acorde secundário acima',
              shortcut: 'Ctrl+K',
              onClick: () => startSecondaryChordEdit(),
            },
          ]}
        />

        {/* Tablature Rhythm Notation (Ctrl+R) */}
        {(() => {
          const activeRhythmAnn = rhythmEdit?.rhythmId
            ? activeSong.measures[rhythmEdit.measureIndex]?.rhythmAnnotations?.find(
                (r) => r.id === rhythmEdit.rhythmId,
              )
            : undefined;
          const lastEv = activeRhythmAnn?.events[activeRhythmAnn.events.length - 1];
          const rhythmOpen = Boolean(rhythmEdit);
          const rhythmTs = rhythmEdit
            ? getEffectiveTimeSignature(
                activeSong.measures,
                activeSong.meta.timeSignature,
                rhythmEdit.measureIndex,
              )
            : activeSong.meta.timeSignature;
          const rhythmCapQ = measureCapacityInQuarterBeats(rhythmTs);
          const rhythmStartOffsetQ = activeRhythmAnn
            ? Math.max(0, activeRhythmAnn.startBeatOffset ?? 0)
            : Math.max(0, rhythmEdit?.startBeatOffset ?? 0);
          const rhythmStartBeatDisplay =
            1 + rhythmStartOffsetQ * (Math.max(1, rhythmTs.beatType || 4) / 4);
          const rhythmUsedQ = activeRhythmAnn
            ? activeRhythmAnn.events.reduce(
                (acc, ev) => acc + effectiveEventQuarterBeats(ev.duration, ev.dotted, rhythmCapQ),
                0,
              )
            : 0;
          const rhythmEndQ = rhythmStartOffsetQ + rhythmUsedQ;
          const rhythmStepQ = 0.5 * (4 / Math.max(1, rhythmTs.beatType || 4));
          const formatQ = (v: number) =>
            Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
          const figBtnCls =
            'flex flex-col items-center justify-center gap-0.5 rounded-lg px-1.5 py-1.5 text-[10px] font-medium transition ring-1 ring-white/5';

          return (
            <div className="sm:relative">
              <button
                type="button"
                data-testid="rhythm-toolbar-btn"
                title="Escrita rítmica tipo tablatura (Ctrl + R)"
                aria-label="Escrita rítmica"
                aria-expanded={rhythmOpen}
                onClick={() => {
                  setOpenMenu(null);
                  if (rhythmOpen) closeRhythmEdit();
                  else startRhythmEdit();
                }}
                className={`${btnCls} ${
                  rhythmOpen
                    ? '!bg-amber-500 !text-neutral-950 !ring-amber-300/80 shadow-[0_0_10px_rgba(245,158,11,0.35)]'
                    : ''
                }`}
              >
                {/* Tablature beamed-stems icon (no noteheads) */}
                <svg viewBox="0 0 20 20" className="h-[16px] w-[16px]" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                  <line x1="4" y1="4.5" x2="16" y2="4.5" strokeWidth="2.3" />
                  <line x1="4" y1="8" x2="10" y2="8" strokeWidth="1.8" />
                  <line x1="4" y1="4.5" x2="4" y2="16" />
                  <line x1="10" y1="4.5" x2="10" y2="16" />
                  <line x1="16" y1="4.5" x2="16" y2="16" />
                </svg>
              </button>

              {rhythmOpen && rhythmEdit && (
                <div
                  ref={rhythmPopoverRef}
                  data-testid="rhythm-popover"
                  className="absolute inset-x-1 top-[calc(100%+6px)] z-50 mx-auto max-w-[310px] max-h-[70dvh] overflow-y-auto sm:inset-x-auto sm:left-0 sm:top-10 sm:w-[276px] rounded-xl bg-[#2b2b2b] p-2.5 shadow-2xl ring-1 ring-white/15"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <div className="mb-2 flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-neutral-300">
                        Ritmo · C.{rhythmEdit.measureIndex + 1} · T.{formatQ(rhythmStartBeatDisplay)}
                      </span>
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-300">
                        {formatQ(rhythmEndQ)}/{formatQ(rhythmCapQ)}t
                      </span>
                    </div>
                    <button
                      type="button"
                      data-testid="rhythm-close-btn"
                      title="Fechar menu de ritmo (Esc)"
                      aria-label="Fechar menu de ritmo"
                      onClick={closeRhythmEdit}
                      className="flex h-5 w-5 items-center justify-center rounded-md text-xs text-neutral-400 hover:bg-white/10 hover:text-white transition"
                    >
                      ×
                    </button>
                  </div>

                  {/* Start position stepper (works on any beat or subdivision inside the measure) */}
                  <div className="mb-2 flex items-center justify-between gap-1.5 rounded-lg bg-[#232323] px-2 py-1 ring-1 ring-white/5">
                    <span className="text-[10px] font-medium text-neutral-400">
                      Início no compasso
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="rhythm-start-prev-btn"
                        title="Recuar início (-0.5 tempo · Shift para -0.25)"
                        aria-label="Recuar início do ritmo no compasso"
                        disabled={rhythmStartOffsetQ <= 1e-4}
                        onClick={(e) =>
                          setRhythmStartOffset(
                            rhythmStartOffsetQ - (e.shiftKey ? rhythmStepQ / 2 : rhythmStepQ),
                          )
                        }
                        className="flex h-5 w-6 items-center justify-center rounded bg-[#343434] text-xs font-bold text-neutral-200 hover:bg-amber-500 hover:text-neutral-950 disabled:opacity-35 transition"
                      >
                        −
                      </button>
                      <span
                        data-testid="rhythm-start-beat-label"
                        className="min-w-[38px] text-center font-mono text-[10.5px] font-semibold text-amber-300"
                      >
                        T.{formatQ(rhythmStartBeatDisplay)}
                      </span>
                      <button
                        type="button"
                        data-testid="rhythm-start-next-btn"
                        title="Avançar início (+0.5 tempo · Shift para +0.25)"
                        aria-label="Avançar início do ritmo no compasso"
                        disabled={rhythmStartOffsetQ >= Math.max(0, rhythmCapQ - 0.25) - 1e-4}
                        onClick={(e) =>
                          setRhythmStartOffset(
                            rhythmStartOffsetQ + (e.shiftKey ? rhythmStepQ / 2 : rhythmStepQ),
                          )
                        }
                        className="flex h-5 w-6 items-center justify-center rounded bg-[#343434] text-xs font-bold text-neutral-200 hover:bg-amber-500 hover:text-neutral-950 disabled:opacity-35 transition"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {/* 8 rhythmic figure & modifier buttons */}
                  <div className="grid grid-cols-4 gap-1.5">
                    {/* 1. Breve / Semibreve */}
                    <button
                      type="button"
                      data-testid="rhythm-btn-whole"
                      title="Breve / Semibreve (4 tempos)"
                      onClick={() => appendRhythmFigure('whole')}
                      className={`${figBtnCls} bg-[#383838] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950`}
                    >
                      <svg viewBox="0 0 22 20" className="h-4 w-5" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <ellipse cx="11" cy="10" rx="5.2" ry="3.4" />
                      </svg>
                      <span>Breve</span>
                    </button>

                    {/* 2. Mínima */}
                    <button
                      type="button"
                      data-testid="rhythm-btn-half"
                      title="Mínima (2 tempos — haste curta)"
                      onClick={() => appendRhythmFigure('half')}
                      className={`${figBtnCls} bg-[#383838] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950`}
                    >
                      <svg viewBox="0 0 22 20" className="h-4 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                        <line x1="11" y1="8.5" x2="11" y2="17" />
                      </svg>
                      <span>Mínima</span>
                    </button>

                    {/* 3. Semínima */}
                    <button
                      type="button"
                      data-testid="rhythm-btn-quarter"
                      title="Semínima (1 tempo — haste inteira)"
                      onClick={() => appendRhythmFigure('quarter')}
                      className={`${figBtnCls} bg-[#383838] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950`}
                    >
                      <svg viewBox="0 0 22 20" className="h-4 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                        <line x1="11" y1="3" x2="11" y2="17" />
                      </svg>
                      <span>Semín.</span>
                    </button>

                    {/* 4. Colcheia */}
                    <button
                      type="button"
                      data-testid="rhythm-btn-eighth"
                      title="Colcheia (1/2 tempo — 1 colchete)"
                      onClick={() => appendRhythmFigure('eighth')}
                      className={`${figBtnCls} bg-[#383838] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950`}
                    >
                      <svg viewBox="0 0 22 20" className="h-4 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                        <line x1="9" y1="3.5" x2="9" y2="17" />
                        <path d="M 9 3.5 Q 14.5 5 15.5 9.5" />
                      </svg>
                      <span>Colch.</span>
                    </button>

                    {/* 5. Semicolcheia */}
                    <button
                      type="button"
                      data-testid="rhythm-btn-sixteenth"
                      title="Semicolcheia (1/4 tempo — 2 colchetes)"
                      onClick={() => appendRhythmFigure('sixteenth')}
                      className={`${figBtnCls} bg-[#383838] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950`}
                    >
                      <svg viewBox="0 0 22 20" className="h-4 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                        <line x1="9" y1="3" x2="9" y2="17" />
                        <path d="M 9 3 Q 14.5 4.5 15.5 8.5" />
                        <path d="M 9 7.2 Q 14.5 8.7 15.5 12.7" />
                      </svg>
                      <span>Semic.</span>
                    </button>

                    {/* 6. Ponto de aumento */}
                    <button
                      type="button"
                      data-testid="rhythm-btn-dot"
                      title="Ponto de aumento (na última figura)"
                      disabled={!lastEv}
                      onClick={toggleLastRhythmDot}
                      className={`${figBtnCls} ${
                        lastEv?.dotted
                          ? 'bg-amber-500 text-neutral-950'
                          : 'bg-[#383838] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950'
                      } disabled:opacity-40`}
                    >
                      <svg viewBox="0 0 22 20" className="h-4 w-5" fill="currentColor">
                        <circle cx="11" cy="10" r="2.6" />
                      </svg>
                      <span>Ponto</span>
                    </button>

                    {/* 7. Ligadura */}
                    <button
                      type="button"
                      data-testid="rhythm-btn-tie"
                      title="Ligadura (liga última figura à próxima)"
                      disabled={!lastEv || Boolean(lastEv.isRest)}
                      onClick={toggleLastRhythmTie}
                      className={`${figBtnCls} ${
                        lastEv?.tieToNext
                          ? 'bg-amber-500 text-neutral-950'
                          : 'bg-[#383838] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950'
                      } disabled:opacity-40`}
                    >
                      <svg viewBox="0 0 22 20" className="h-4 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                        <path d="M 4 13 Q 11 4.5 18 13" />
                      </svg>
                      <span>Ligad.</span>
                    </button>

                    {/* 8. Pausa */}
                    <button
                      type="button"
                      data-testid="rhythm-btn-rest"
                      title="Pausa (transforma a última figura em pausa equivalente)"
                      disabled={!lastEv}
                      onClick={toggleLastRhythmRest}
                      className={`${figBtnCls} ${
                        lastEv?.isRest
                          ? 'bg-amber-500 text-neutral-950'
                          : 'bg-[#383838] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950'
                      } disabled:opacity-40`}
                    >
                      <svg viewBox="0 0 22 20" className="h-4 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M 9.5 3.5 L 13 7.5 L 9.2 10.8 L 12.8 14.2 Q 9.2 13.6 9.5 16 Q 9.8 17.5 11.8 17.8" />
                      </svg>
                      <span>Pausa</span>
                    </button>
                  </div>

                  {/* Position (Above / Below) + Backspace + Delete */}
                  <div className="mt-2 flex items-center justify-between gap-1.5 border-t border-white/10 pt-2">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="rhythm-pos-above"
                        onClick={() => setRhythmPosition('above')}
                        className={`rounded-md px-2 py-1 text-[10.5px] font-medium transition ${
                          rhythmEdit.position === 'above'
                            ? 'bg-amber-500 text-neutral-950'
                            : 'bg-[#383838] text-neutral-300 hover:bg-white/15'
                        }`}
                      >
                        ↑ Acima
                      </button>
                      <button
                        type="button"
                        data-testid="rhythm-pos-below"
                        onClick={() => setRhythmPosition('below')}
                        className={`rounded-md px-2 py-1 text-[10.5px] font-medium transition ${
                          rhythmEdit.position === 'below'
                            ? 'bg-amber-500 text-neutral-950'
                            : 'bg-[#383838] text-neutral-300 hover:bg-white/15'
                        }`}
                      >
                        ↓ Abaixo
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        title="Remover última figura (Backspace)"
                        disabled={!lastEv}
                        onClick={backspaceRhythmEvent}
                        className="rounded-md bg-[#383838] px-2 py-1 text-[10.5px] font-medium text-neutral-200 hover:bg-white/15 disabled:opacity-40"
                      >
                        ⌫
                      </button>
                      <button
                        type="button"
                        data-testid="rhythm-delete-btn"
                        title="Apagar escrita rítmica deste compasso (Delete)"
                        disabled={!activeRhythmAnn}
                        onClick={() => deleteRhythmAnnotation()}
                        className="rounded-md bg-[#383838] px-2 py-1 text-[10.5px] font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-40"
                      >
                        Excluir
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* Occasional Staff (Ossia) Mode Toggle Button */}
        {(() => {
          const staffOpen = Boolean(staffEdit);
          const hasOssiaOnCursor = Boolean(activeSong.measures[cursor.measureIndex]?.ossia);
          return (
            <button
              type="button"
              data-testid="staff-toolbar-btn"
              title="Pauta ocasional (Ossia · notas, claves Sol/Fá, acordes e piano virtual)"
              aria-label="Pauta ocasional"
              aria-pressed={staffOpen}
              onClick={() => {
                setOpenMenu(null);
                if (staffOpen) {
                  closeStaffEdit();
                } else {
                  startStaffEdit();
                  if (compactMode) setMobileToolsOpen(false);
                }
              }}
              className={`${btnCls} ${
                staffOpen
                  ? '!bg-amber-500 !text-neutral-950 !ring-amber-300/80 shadow-[0_0_10px_rgba(245,158,11,0.35)]'
                  : hasOssiaOnCursor
                    ? 'text-amber-300'
                    : ''
              }`}
            >
              {/* 5-line mini-staff + quarter note icon */}
              <svg viewBox="0 0 20 20" className="h-[16px] w-[16px]" fill="none" stroke="currentColor" strokeLinecap="round">
                <line x1="2.2" y1="5.5" x2="17.8" y2="5.5" strokeWidth="0.95" opacity="0.65" />
                <line x1="2.2" y1="8.2" x2="17.8" y2="8.2" strokeWidth="0.95" opacity="0.65" />
                <line x1="2.2" y1="10.9" x2="17.8" y2="10.9" strokeWidth="0.95" opacity="0.65" />
                <line x1="2.2" y1="13.6" x2="17.8" y2="13.6" strokeWidth="0.95" opacity="0.65" />
                <line x1="2.2" y1="16.3" x2="17.8" y2="16.3" strokeWidth="0.95" opacity="0.65" />
                <ellipse cx="9.2" cy="13.4" rx="2.6" ry="1.8" fill="currentColor" stroke="none" transform="rotate(-18 9.2 13.4)" />
                <line x1="11.5" y1="13" x2="11.5" y2="3.2" strokeWidth="1.65" />
                <path d="M 11.5 3.4 Q 15 4.8 14.4 7.6" strokeWidth="1.45" />
              </svg>
            </button>
          );
        })()}

        <div className="sm:relative">
          <button
            type="button"
            title="Transpor tom / Enarmonia (# ↔ ♭)"
            onClick={() => setOpenMenu(openMenu === 'transpose' ? null : 'transpose')}
            className={`${btnCls} font-semibold text-[12px] tracking-tight`}
          >
            <span>G/♭</span>
          </button>

          {openMenu === 'transpose' && (
            <div
              ref={transposePopoverRef}
              role="dialog"
              aria-label="Transposição rápida"
              data-testid="transpose-popover"
              className="absolute inset-x-1 top-[calc(100%+6px)] z-50 mx-auto max-w-[260px] max-h-[70dvh] overflow-y-auto sm:inset-x-auto sm:left-0 sm:top-10 sm:w-52 rounded-xl bg-[#2b2b2b] p-2.5 shadow-2xl ring-1 ring-white/15"
            >
              <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-neutral-400">
                Transposição Rápida
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[-2, -1, 1, 2].map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => transpose(st, st < 0)}
                    className="rounded-lg bg-[#3a3a3a] py-1.5 text-xs font-semibold text-neutral-100 hover:bg-amber-500 hover:text-neutral-950 transition"
                  >
                    {st > 0 ? `+${st}` : st}
                  </button>
                ))}
              </div>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => transpose(-5, true)}
                  className="rounded-lg bg-[#3a3a3a] py-1 text-[11px] text-neutral-200 hover:bg-white/15"
                >
                  -4ª justa
                </button>
                <button
                  type="button"
                  onClick={() => transpose(5, false)}
                  className="rounded-lg bg-[#3a3a3a] py-1 text-[11px] text-neutral-200 hover:bg-white/15"
                >
                  +4ª justa
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  toggleEnharmonic();
                  setOpenMenu(null);
                }}
                className="mt-2 w-full rounded-lg bg-[#3a3a3a] py-1.5 text-xs font-medium text-amber-300 hover:bg-white/15 transition"
              >
                Alternar Enarmonia (# ↔ ♭)
              </button>
            </div>
          )}
        </div>

        {!compactMode && <ToolbarDivider />}

        {/* Group 2: Clipboard, Measure Insertion & Delete (Del vs Shift+Del) */}
        <SplitToolButton
          compact={compactMode}
          menuId="copy"
          openMenu={openMenu}
          setOpenMenu={setOpenMenu}
          title="Copiar compasso(s) (Ctrl/Cmd + C)"
          moreTitle="Mais opções de seleção"
          ariaLabel="Copiar compassos"
          moreAriaLabel="Mais opções de cópia e seleção"
          icon={<ClipboardCopy className="h-[15px] w-[15px]" />}
          onPrimaryClick={copySelection}
          items={[
            { label: 'Copiar seleção', shortcut: 'Ctrl+C', onClick: copySelection },
            { label: 'Selecionar tudo', shortcut: 'Ctrl+A', onClick: selectAllMeasures },
          ]}
        />

        <SplitToolButton
          compact={compactMode}
          menuId="paste"
          openMenu={openMenu}
          setOpenMenu={setOpenMenu}
          title="Colar sobrescrevendo (Ctrl/Cmd + V)"
          moreTitle="Mais modos de colar"
          ariaLabel="Colar compassos"
          moreAriaLabel="Opções de colar"
          icon={<ClipboardPaste className="h-[15px] w-[15px]" />}
          onPrimaryClick={pasteAtCursor}
          items={[
            { label: 'Colar sobrescrevendo', shortcut: 'Ctrl+V', onClick: pasteAtCursor },
            {
              label: 'Colar inserindo compassos',
              shortcut: 'Ctrl+Shift+V',
              onClick: pasteInsertAfterSelection,
            },
          ]}
        />

        <SplitToolButton
          compact={compactMode}
          menuId="measures"
          openMenu={openMenu}
          setOpenMenu={setOpenMenu}
          title="Inserir compasso (Ctrl/Cmd + Shift + =)"
          moreTitle="Mais ações de compasso e tempo"
          ariaLabel="Inserir compasso"
          moreAriaLabel="Opções de compassos"
          icon={<PlusSquare className="h-[15px] w-[15px]" />}
          onPrimaryClick={() => insertMeasureAfter(cursor.measureIndex)}
          items={[
            {
              label: 'Inserir novo compasso',
              shortcut: 'Ctrl+Shift+=',
              onClick: () => insertMeasureAfter(cursor.measureIndex),
            },
            { label: 'Duplicar seleção', shortcut: 'Ctrl+D', onClick: duplicateSelection },
            { label: 'Subdividir tempo', shortcut: ', / Shift+↵', onClick: subdivideCurrentSlot },
          ]}
        />

        <SplitToolButton
          compact={compactMode}
          menuId="delete"
          openMenu={openMenu}
          setOpenMenu={setOpenMenu}
          title="Limpar conteúdo selecionado (Del / Backspace)"
          moreTitle="Opções de exclusão (Limpar conteúdo vs Apagar compassos)"
          ariaLabel="Limpar conteúdo"
          moreAriaLabel="Mais opções de exclusão"
          icon={<Eraser className="h-[15px] w-[15px]" />}
          onPrimaryClick={clearCurrentSlot}
          items={[
            {
              label: 'Limpar conteúdo',
              shortcut: 'Del / ⌫',
              onClick: clearCurrentSlot,
            },
            {
              label: 'Excluir compasso(s) inteiro(s)',
              shortcut: 'Shift+Del',
              danger: true,
              onClick: deleteSelectedMeasures,
            },
          ]}
        />

        {!compactMode && <ToolbarDivider />}

        {/* Group 3: Pattern Recognition & Export/Import */}
        <button
          type="button"
          title="Reconhecimento de padrões: sugerir %, //, retornellos, casas 1–4, Segno e Coda"
          onClick={() => {
            setOpenMenu(null);
            setPatternModalOpen(true);
            if (compactMode) setMobileToolsOpen(false);
          }}
          className={`${btnCls} ${
            liveSuggestions.length > 0 ? 'text-amber-300 ring-1 ring-amber-400/40' : ''
          }`}
        >
          <Sparkles className="h-[16px] w-[16px]" />
          {liveSuggestions.length > 0 && (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[9.5px] font-bold text-neutral-950">
              {liveSuggestions.length}
            </span>
          )}
        </button>

        <div className="sm:relative">
          <button
            type="button"
            title="Exportar / Importar (.cifra, PDF, MusicXML)"
            disabled={exportingPdf}
            onClick={() => setOpenMenu(openMenu === 'export' ? null : 'export')}
            className={btnCls}
          >
            <Download className="h-[16px] w-[16px]" />
          </button>

          {openMenu === 'export' && (
            <div
              ref={exportPopoverRef}
              role="menu"
              aria-label="Exportar e importar"
              data-testid="export-popover"
              className="absolute inset-x-1 top-[calc(100%+6px)] z-50 mx-auto max-w-[300px] max-h-[70dvh] overflow-y-auto sm:inset-x-auto sm:left-0 sm:top-10 sm:w-56 rounded-xl bg-[#2b2b2b] p-1.5 shadow-2xl ring-1 ring-white/15 text-xs"
            >
              <button
                type="button"
                onClick={() => void handleExportPdf()}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-amber-500/20 hover:text-amber-200 transition"
              >
                <FileText className="h-4 w-4 text-amber-400" />
                <div>
                  <div className="font-medium">Exportar PDF (1:1 iReal)</div>
                  <div className="text-[10px] text-neutral-400">Vetorial idêntico à tela</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => void handleExportSetlistPdf()}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition"
              >
                <FileText className="h-4 w-4 text-neutral-300" />
                <div>
                  <div className="font-medium">Exportar Setlist PDF</div>
                  <div className="text-[10px] text-neutral-400">Caderno completo do show</div>
                </div>
              </button>
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                onClick={handleExportSongCifra}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition"
              >
                <Share2 className="h-4 w-4 text-amber-300" />
                <div>
                  <div className="font-medium">Exportar Cifra (.cifra)</div>
                  <div className="text-[10px] text-neutral-400">Arquivo editável da música</div>
                </div>
              </button>
              <button
                type="button"
                onClick={handleExportSetlistCifra}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition"
              >
                <Share2 className="h-4 w-4 text-emerald-300" />
                <div>
                  <div className="font-medium">Exportar Setlist (.cifra)</div>
                  <div className="text-[10px] text-neutral-400">Setlist + músicas + tons</div>
                </div>
              </button>
              <button
                type="button"
                onClick={handleExportLibraryCifra}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition"
              >
                <Share2 className="h-4 w-4 text-neutral-300" />
                <div>
                  <div className="font-medium">Exportar Biblioteca (.cifra)</div>
                  <div className="text-[10px] text-neutral-400">Backup completo editável</div>
                </div>
              </button>
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                onClick={handleExportMusicXml}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition"
              >
                <FileCode2 className="h-4 w-4 text-sky-400" />
                <div>
                  <div className="font-medium">Exportar MusicXML 4.0</div>
                  <div className="text-[10px] text-neutral-400">MuseScore, Dorico, Finale</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => xmlInputRef.current?.click()}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-neutral-100 hover:bg-white/10 transition"
              >
                <Upload className="h-4 w-4 text-emerald-400" />
                <div>
                  <div className="font-medium">Importar (.cifra / MusicXML)</div>
                  <div className="text-[10px] text-neutral-400">Abrir .cifra, .musicxml, .xml</div>
                </div>
              </button>
            </div>
          )}
          <input
            ref={xmlInputRef}
            type="file"
            accept=".cifra,.json,.musicxml,.xml"
            className="hidden"
            onChange={(e) => void handleImportFile(e)}
          />
        </div>

        {!compactMode && <ToolbarDivider />}

        {/* Group 4: Linear View & Highlighted Visualization / Stage Mode */}
        <button
          type="button"
          aria-label="Alternar visão linear"
          aria-pressed={linearView}
          title={
            linearView
              ? `Voltar para visão normal com símbolos (${formStats.writtenBars} escritos / ${formStats.realBars} reais)`
              : `Visão linear desdobrada (${formStats.realBars} compassos reais vs ${formStats.writtenBars} escritos — não altera os símbolos)`
          }
          onClick={toggleLinearView}
          className={`${btnCls} ${
            linearView ? 'bg-amber-500 text-neutral-950 hover:bg-amber-400' : ''
          }`}
        >
          <ListTree className="h-[16px] w-[16px]" />
          {formStats.realBars !== formStats.writtenBars && (
            <span
              className={`absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-bold ${
                linearView
                  ? 'bg-neutral-950 text-amber-300'
                  : 'bg-[#4b4b4b] text-neutral-200 ring-1 ring-white/15'
              }`}
            >
              {formStats.realBars}
            </span>
          )}
        </button>

        {/* Prominent Highlighted Stage / Read-Only Visualization Button (hidden in compact tray since top row already shows Ver) */}
        {!compactMode && (
          <button
            type="button"
            title="Modo de Visualização (oculta a interface, bloqueia edições e exibe controles de palco)"
            onClick={toggleFocusMode}
            className={`flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold tracking-wide shadow-md transition active:scale-95 ${
              focusMode
                ? 'bg-emerald-400 text-neutral-950 shadow-emerald-500/25 hover:bg-emerald-300'
                : 'bg-amber-400 text-neutral-950 shadow-amber-500/25 hover:bg-amber-300'
            }`}
          >
            <Eye className="h-[18px] w-[18px] shrink-0" />
            <span>Visualizar</span>
          </button>
        )}
      </div>

      {/* Right utility group: Zoom, Undo, Redo, Command Palette, Discreet Update Check */}
      <div
        className={
          compactMode
            ? 'contents'
            : `${mobileToolsOpen ? 'flex' : 'hidden'} md:flex flex-wrap items-center gap-1 lg:gap-1.5 max-w-full`
        }
      >
        {!compactMode && (
          <button
            type="button"
            data-testid="tablet-sidebar-toggle"
            title={sidebarOpen ? 'Recolher painel de músicas e setlists' : 'Abrir painel de músicas e setlists'}
            aria-label={sidebarOpen ? 'Recolher painel de músicas' : 'Abrir painel de músicas'}
            aria-pressed={sidebarOpen}
            onClick={toggleSidebar}
            className={`hidden md:flex lg:hidden h-8 items-center gap-1 rounded-lg px-1.5 text-[10.5px] transition ${
              sidebarOpen
                ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/35 hover:bg-amber-500/30'
                : 'bg-[#2a2a2a] text-neutral-200 hover:bg-[#444444]'
            }`}
          >
            <ListMusic className="h-3.5 w-3.5" />
            <span>Setlists</span>
          </button>
        )}
        {onOpenMobileInspector && !compactMode && (
          <button
            type="button"
            title="Abrir painel de símbolos e metadados"
            aria-label="Abrir painel de símbolos"
            onClick={onOpenMobileInspector}
            className="hidden md:flex lg:hidden h-8 items-center gap-1 rounded-lg bg-[#2a2a2a] px-1.5 text-[10.5px] text-neutral-200 hover:bg-[#444444] transition"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Símbolos</span>
          </button>
        )}
        <div
          className="flex h-8 items-center gap-1 lg:gap-1.5 rounded-lg bg-[#2a2a2a] px-1.5 lg:px-2 text-neutral-300"
          title="Zoom da página (Ctrl + Scroll · clique na % para 100%)"
        >
          <ZoomIn className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
          <AppSlider
            ariaLabel="Zoom da página"
            min={0.6}
            max={2.0}
            step={0.05}
            value={sheetZoom}
            onChange={(val) => setSheetZoom(val)}
            className="w-10 lg:w-16"
          />
          <button
            type="button"
            onClick={() => setSheetZoom(1.0)}
            title="Restaurar zoom para 100%"
            className="min-w-[28px] lg:min-w-[34px] text-right text-[10.5px] lg:text-[11px] font-medium tabular-nums text-neutral-200 hover:text-amber-300 transition"
          >
            {Math.round(sheetZoom * 100)}%
          </button>
        </div>

        {!compactMode && <div className="hidden lg:block mx-0.5 h-6 w-px shrink-0 bg-white/10" aria-hidden="true" />}

        {!compactMode && (
          <button
            type="button"
            title="Desfazer (Ctrl/Cmd + Z)"
            disabled={undoCount === 0}
            onClick={undo}
            className="flex h-8 w-7 lg:w-8 items-center justify-center rounded-lg bg-[#2a2a2a] text-neutral-300 hover:bg-[#444444] disabled:opacity-30 transition"
          >
            <Undo2 className="h-4 w-4" />
          </button>
        )}
        {!compactMode && (
          <button
            type="button"
            title="Refazer (Ctrl/Cmd + Shift + Z)"
            disabled={redoCount === 0}
            onClick={redo}
            className="flex h-8 w-7 lg:w-8 items-center justify-center rounded-lg bg-[#2a2a2a] text-neutral-300 hover:bg-[#444444] disabled:opacity-30 transition"
          >
            <Redo2 className="h-4 w-4" />
          </button>
        )}
        <button
          type="button"
          title="Paleta de Comandos"
          onClick={() => {
            setCommandPaletteOpen(true);
            if (compactMode) setMobileToolsOpen(false);
          }}
          className={`flex h-8 ${
            compactMode ? 'w-[30px] sm:w-8 justify-center' : 'items-center gap-1.5 px-1.5 lg:px-2'
          } items-center rounded-lg bg-[#2a2a2a] text-[11px] text-neutral-400 hover:bg-[#444444] hover:text-neutral-100 transition`}
        >
          <Search className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">Comandos</span>
        </button>
        {!compactMode && <GoogleSyncButton variant="toolbar" />}
        <button
          type="button"
          data-testid="toolbar-settings-btn"
          title="Configurações"
          aria-label="Configurações"
          onClick={() => {
            setSettingsModalOpen(true);
            if (compactMode) setMobileToolsOpen(false);
          }}
          className={`flex h-8 ${
            compactMode ? 'w-[30px] sm:w-8' : 'w-7 lg:w-8'
          } items-center justify-center rounded-lg bg-[#2a2a2a] text-neutral-300 hover:bg-[#444444] hover:text-amber-300 transition`}
        >
          <Settings className="h-4 w-4" />
        </button>
        {!compactMode && <UpdateCheckButton variant="toolbar" />}
      </div>
      </div>
    </header>
  );
};
