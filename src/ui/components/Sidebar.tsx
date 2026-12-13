import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUp,
  ArrowUpNarrowWide,
  Check,
  ChevronDown,
  ChevronRight,
  FileDown,
  FolderPlus,
  Layers,
  Link2,
  ListMusic,
  MoreVertical,
  Music2,
  Package,
  Pencil,
  Plus,
  Search,
  Share2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useLongPressController } from '../hooks/useLongPress';
import { AppSelect } from './CustomControls';
import { getEffectiveSongBpm } from '../../core/sync/beatSyncEngine';
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  useSettingsStore,
  type AllSongsSortBy,
} from '../../store/useSettingsStore';
import {
  getSongVersions,
  normalizeSongTitleKey,
  useCifraStore,
} from '../../store/useCifraStore';
import {
  computeKeyTransposition,
  getSongWrittenKey,
  KEY_OPTIONS,
  MINOR_KEY_OPTIONS,
  transposeSongForView,
} from '../../core/chord/chordEngine';
import { getSetlistEntries } from '../../core/model/defaults';
import type { Setlist, SongDocument } from '../../core/model/types';
import { serializeSetlistBundle } from '../../core/export/cifraBundle';
import {
  exportSongsToPdfBytes,
  sanitizeExportFilename,
  triggerDownload,
} from '../../core/pdf/pdfExporter';

interface SidebarProps {
  /** Enable click-and-drag right-edge resizing on desktop horizontal viewports (default: true) */
  resizable?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({ resizable = true }) => {
  const setlists = useCifraStore((s) => s.setlists);
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const activeSetlistId = useCifraStore((s) => s.activeSetlistId);

  const selectSong = useCifraStore((s) => s.selectSong);
  const addSong = useCifraStore((s) => s.addSong);
  const deleteSong = useCifraStore((s) => s.deleteSong);
  const addSongToSetlist = useCifraStore((s) => s.addSongToSetlist);
  const removeSongFromSetlist = useCifraStore((s) => s.removeSongFromSetlist);
  const reorderSongInSetlist = useCifraStore((s) => s.reorderSongInSetlist);
  const switchSetlistEntryVersion = useCifraStore((s) => s.switchSetlistEntryVersion);
  const addSetlist = useCifraStore((s) => s.addSetlist);
  const renameSetlist = useCifraStore((s) => s.renameSetlist);
  const toggleSetlistCollapse = useCifraStore((s) => s.toggleSetlistCollapse);
  const deleteSetlist = useCifraStore((s) => s.deleteSetlist);
  const setPlaylistEntryKey = useCifraStore((s) => s.setPlaylistEntryKey);
  const importCifraBundle = useCifraStore((s) => s.importCifraBundle);
  const showToast = useCifraStore((s) => s.showToast);

  const allSongsFilterArtist = useSettingsStore((s) => s.allSongsFilterArtist);
  const allSongsFilterGenre = useSettingsStore((s) => s.allSongsFilterGenre);
  const allSongsSortBy = useSettingsStore((s) => s.allSongsSortBy);
  const allSongsSortDir = useSettingsStore((s) => s.allSongsSortDir);
  const sidebarWidth = useSettingsStore((s) => s.sidebarWidth);
  const lastViewedBySongId = useSettingsStore((s) => s.lastViewedBySongId);
  const setSidebarWidth = useSettingsStore((s) => s.setSidebarWidth);
  const setAllSongsFilterArtist = useSettingsStore((s) => s.setAllSongsFilterArtist);
  const setAllSongsFilterGenre = useSettingsStore((s) => s.setAllSongsFilterGenre);
  const setAllSongsSortBy = useSettingsStore((s) => s.setAllSongsSortBy);
  const toggleAllSongsSortDir = useSettingsStore((s) => s.toggleAllSongsSortDir);
  const resetAllSongsFilters = useSettingsStore((s) => s.resetAllSongsFilters);

  const [tab, setTab] = useState<'setlists' | 'all'>('setlists');
  const [query, setQuery] = useState('');
  const [exportingSetlistId, setExportingSetlistId] = useState<string | null>(null);
  const [addMenuSongId, setAddMenuSongId] = useState<string | null>(null);
  const [editingSetlistId, setEditingSetlistId] = useState<string | null>(null);
  const [editingSetlistName, setEditingSetlistName] = useState('');
  const [keyPicker, setKeyPicker] = useState<{
    setlistId: string;
    setlistName: string;
    songId: string;
    writtenLabel: string;
    isMinor: boolean;
    currentKey?: string;
    top: number;
    left: number;
  } | null>(null);
  const [versionMenu, setVersionMenu] = useState<{
    setlistId: string;
    setlistName: string;
    currentSongId: string;
    songTitle: string;
    versions: SongDocument[];
    top: number;
    left: number;
  } | null>(null);
  const [setlistMenu, setSetlistMenu] = useState<{
    setlist: Setlist;
    top: number;
    left: number;
  } | null>(null);
  const [songActionMenu, setSongActionMenu] = useState<{
    setlist: Setlist;
    song: SongDocument;
    origIdx: number;
    totalCount: number;
    canReorder: boolean;
    writtenLabel: string;
    isMinor: boolean;
    currentKey?: string;
    versions: SongDocument[];
    top: number;
    left: number;
  } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    song: SongDocument;
    setlist: Setlist | null;
  } | null>(null);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [resizingWidth, setResizingWidth] = useState(false);
  const [irealPasteOpen, setIrealPasteOpen] = useState(false);
  const [irealLinkInput, setIrealLinkInput] = useState('');
  const [dragState, setDragState] = useState<{ setlistId: string; fromIdx: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    setlistId: string;
    index: number;
    position: 'above' | 'below';
  } | null>(null);
  const pointerDragRef = useRef<{
    pointerId: number;
    setlistId: string;
    fromIdx: number;
    targetIdx: number;
    position: 'above' | 'below';
    moved: boolean;
    startY: number;
    lastClientY: number;
    autoScrollRaf: number | null;
  } | null>(null);

  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const bundleInputRef = useRef<HTMLInputElement | null>(null);
  const importMenuRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const keyPickerRef = useRef<HTMLDivElement | null>(null);
  const versionMenuRef = useRef<HTMLDivElement | null>(null);
  const setlistMenuRef = useRef<HTMLDivElement | null>(null);
  const songActionMenuRef = useRef<HTMLDivElement | null>(null);

  const longPress = useLongPressController({
    delayMs: 450,
    moveTolerancePx: 8,
    vibrateMs: 15,
  });

  const clampMenuPosition = (clientX: number, clientY: number, menuW: number, menuH: number) => ({
    left: Math.max(8, Math.min((window.innerWidth || 360) - menuW - 8, clientX)),
    top: Math.max(8, Math.min((window.innerHeight || 640) - menuH - 8, clientY)),
  });

  const closeAllFloatingMenus = () => {
    setKeyPicker(null);
    setVersionMenu(null);
    setSetlistMenu(null);
    setSongActionMenu(null);
  };

  const stopPointerDragAutoScroll = () => {
    const pd = pointerDragRef.current;
    if (pd && pd.autoScrollRaf !== null) {
      cancelAnimationFrame(pd.autoScrollRaf);
      pd.autoScrollRaf = null;
    }
  };

  useEffect(() => {
    return () => stopPointerDragAutoScroll();
  }, []);

  useEffect(() => {
    if (!setlistMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (setlistMenuRef.current && !setlistMenuRef.current.contains(e.target as Node)) {
        setSetlistMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSetlistMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [setlistMenu]);

  useEffect(() => {
    if (!songActionMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (songActionMenuRef.current && !songActionMenuRef.current.contains(e.target as Node)) {
        setSongActionMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSongActionMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [songActionMenu]);

  useEffect(() => {
    if (!versionMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (versionMenuRef.current && !versionMenuRef.current.contains(e.target as Node)) {
        setVersionMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setVersionMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [versionMenu]);

  useEffect(() => {
    if (!importMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (importMenuRef.current && !importMenuRef.current.contains(e.target as Node)) {
        setImportMenuOpen(false);
        setIrealPasteOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setImportMenuOpen(false);
        setIrealPasteOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [importMenuOpen]);

  useEffect(() => {
    if (editingSetlistId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [editingSetlistId]);

  useEffect(() => {
    if (!keyPicker) return;
    const onPointerDown = (e: PointerEvent) => {
      if (keyPickerRef.current && !keyPickerRef.current.contains(e.target as Node)) {
        setKeyPicker(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setKeyPicker(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [keyPicker]);

  const startRenameSetlist = (sl: Setlist) => {
    setEditingSetlistId(sl.id);
    setEditingSetlistName(sl.name);
  };

  const commitRenameSetlist = () => {
    if (!editingSetlistId) return;
    const trimmed = editingSetlistName.trim();
    if (trimmed) {
      renameSetlist(editingSetlistId, trimmed);
    }
    setEditingSetlistId(null);
  };

  const normalizedQ = query.trim().toLowerCase();

  const matchesQuery = (s: SongDocument) =>
    !normalizedQ ||
    s.meta.title.toLowerCase().includes(normalizedQ) ||
    s.meta.composer.toLowerCase().includes(normalizedQ) ||
    s.meta.genre.toLowerCase().includes(normalizedQ);

  const { artistOptions, genreOptions } = useMemo(() => {
    const artistMap = new Map<string, string>();
    const genreMap = new Map<string, string>();
    let hasEmptyArtist = false;
    let hasEmptyGenre = false;

    for (const s of songs) {
      const a = (s.meta.composer || '').trim();
      if (!a) {
        hasEmptyArtist = true;
      } else {
        const key = a.toLowerCase();
        if (!artistMap.has(key)) artistMap.set(key, a);
      }

      const g = (s.meta.genre || '').trim();
      if (!g) {
        hasEmptyGenre = true;
      } else {
        const key = g.toLowerCase();
        if (!genreMap.has(key)) genreMap.set(key, g);
      }
    }

    const sortedArtists = Array.from(artistMap.entries())
      .sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'))
      .map(([value, label]) => ({ value, label }));
    if (hasEmptyArtist) sortedArtists.push({ value: '__none__', label: 'Sem artista' });

    const sortedGenres = Array.from(genreMap.entries())
      .sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'))
      .map(([value, label]) => ({ value, label }));
    if (hasEmptyGenre) sortedGenres.push({ value: '__none__', label: 'Sem estilo' });

    return {
      artistOptions: [{ value: '', label: 'Todos artistas' }, ...sortedArtists],
      genreOptions: [{ value: '', label: 'Todos estilos' }, ...sortedGenres],
    };
  }, [songs]);

  const activeArtistFilter = useMemo(() => {
    if (!allSongsFilterArtist) return '';
    return artistOptions.some((o) => o.value === allSongsFilterArtist) ? allSongsFilterArtist : '';
  }, [allSongsFilterArtist, artistOptions]);

  const activeGenreFilter = useMemo(() => {
    if (!allSongsFilterGenre) return '';
    return genreOptions.some((o) => o.value === allSongsFilterGenre) ? allSongsFilterGenre : '';
  }, [allSongsFilterGenre, genreOptions]);

  const filteredAllSongs = useMemo(() => {
    const dir = allSongsSortDir === 'desc' ? -1 : 1;

    const filtered = songs.filter((s) => {
      if (!matchesQuery(s)) return false;
      if (activeArtistFilter) {
        const artistKey = (s.meta.composer || '').trim().toLowerCase();
        if (activeArtistFilter === '__none__') {
          if (artistKey !== '') return false;
        } else if (artistKey !== activeArtistFilter) {
          return false;
        }
      }
      if (activeGenreFilter) {
        const genreKey = (s.meta.genre || '').trim().toLowerCase();
        if (activeGenreFilter === '__none__') {
          if (genreKey !== '') return false;
        } else if (genreKey !== activeGenreFilter) {
          return false;
        }
      }
      return true;
    });

    const bpmById =
      allSongsSortBy === 'bpm'
        ? new Map<string, number | null>(
            filtered.map((s) => [s.id, getEffectiveSongBpm(s).bpm ?? null]),
          )
        : null;

    return [...filtered].sort((a, b) => {
      const titleCmp = (a.meta.title || '').localeCompare(b.meta.title || '', 'pt-BR');

      if (allSongsSortBy === 'alpha') {
        return titleCmp * dir;
      }

      if (allSongsSortBy === 'bpm') {
        const ba = bpmById?.get(a.id) ?? null;
        const bb = bpmById?.get(b.id) ?? null;
        const hasA = ba !== null && ba > 0;
        const hasB = bb !== null && bb > 0;
        if (!hasA && !hasB) return titleCmp;
        if (!hasA) return 1; // Missing BPM always sinks to the bottom
        if (!hasB) return -1;
        if (ba !== bb) return (ba - bb) * dir;
        return titleCmp;
      }

      if (allSongsSortBy === 'lastViewed') {
        const va = lastViewedBySongId[a.id] ?? 0;
        const vb = lastViewedBySongId[b.id] ?? 0;
        const hasA = va > 0;
        const hasB = vb > 0;
        if (!hasA && !hasB) return titleCmp;
        if (!hasA) return 1; // Never viewed always sinks to the bottom
        if (!hasB) return -1;
        if (va !== vb) return (va - vb) * dir;
        return titleCmp;
      }

      // 'lastEdited'
      const ea = a.updatedAt ?? 0;
      const eb = b.updatedAt ?? 0;
      if (ea === 0 && eb === 0) return titleCmp;
      if (ea === 0) return 1;
      if (eb === 0) return -1;
      if (ea !== eb) return (ea - eb) * dir;
      return titleCmp;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    songs,
    normalizedQ,
    activeArtistFilter,
    activeGenreFilter,
    allSongsSortBy,
    allSongsSortDir,
    lastViewedBySongId,
  ]);

  const handleExportSetlistPdf = async (sl: Setlist) => {
    const entries = getSetlistEntries(sl, songs);
    if (entries.length === 0) {
      showToast('Setlist vazia.');
      return;
    }
    try {
      setExportingSetlistId(sl.id);
      const renderedSongs = entries.map(({ entry, song }) => {
        if (!entry.targetKey) return song;
        const written = getSongWrittenKey(song);
        const { semitones, preferFlat } = computeKeyTransposition(written.label, entry.targetKey);
        return semitones !== 0 ? transposeSongForView(song, semitones, preferFlat) : song;
      });
      const bytes = await exportSongsToPdfBytes(renderedSongs);
      const safeName = sanitizeExportFilename(sl.name, 'Setlist');
      triggerDownload(bytes, `${safeName}.pdf`, 'application/pdf');
      showToast(`Songbook "${safeName}.pdf" exportado (${entries.length} músicas)!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao exportar PDF da setlist.');
    } finally {
      setExportingSetlistId(null);
    }
  };

  const handleExportSetlistCifra = (sl: Setlist) => {
    const entries = getSetlistEntries(sl, songs);
    if (entries.length === 0) {
      showToast('Setlist vazia.');
      return;
    }
    const json = serializeSetlistBundle(sl, songs);
    const safeName = sanitizeExportFilename(sl.name, 'Setlist');
    triggerDownload(json, `${safeName}.cifra`, 'application/json');
    showToast(`Arquivo "${safeName}.cifra" exportado (${entries.length} músicas)!`);
  };

  const handleImportBundleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      importCifraBundle(text);
      setImportMenuOpen(false);
      setIrealPasteOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao importar arquivo.');
    } finally {
      e.target.value = '';
    }
  };

  const handleImportIrealLink = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = irealLinkInput.trim();
    if (!raw) return;
    try {
      importCifraBundle(raw);
      setIrealLinkInput('');
      setIrealPasteOpen(false);
      setImportMenuOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Link iReal Pro inválido.');
    }
  };

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizable || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    setResizingWidth(true);
    const prevCursor = document.body.style.cursor;
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: PointerEvent) => {
      setSidebarWidth(startWidth + (ev.clientX - startX));
    };
    const onEnd = () => {
      setResizingWidth(false);
      document.body.style.cursor = prevCursor;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  return (
    <aside
      data-testid="sidebar-panel"
      style={
        resizable
          ? ({ '--sidebar-width': `${sidebarWidth}px` } as React.CSSProperties)
          : undefined
      }
      className={`relative flex h-full w-[240px] ${
        resizable ? 'md:w-[var(--sidebar-width)]' : ''
      } shrink-0 flex-col rounded-2xl bg-[#383838] p-3.5 text-neutral-200 shadow-inner`}
    >
      {/* Desktop right-edge resize handle (Editor & Visualization horizontal modes) */}
      {resizable && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Redimensionar painel de músicas"
          aria-valuemin={SIDEBAR_MIN_WIDTH}
          aria-valuemax={SIDEBAR_MAX_WIDTH}
          aria-valuenow={sidebarWidth}
          data-testid="sidebar-resize-handle"
          title="Arraste para expandir ou retrair · Duplo-clique para restaurar largura padrão"
          onPointerDown={handleResizePointerDown}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation();
            setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              setSidebarWidth(sidebarWidth - 16);
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              setSidebarWidth(sidebarWidth + 16);
            } else if (e.key === 'Home') {
              e.preventDefault();
              setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
            }
          }}
          className="group/resize hidden md:flex absolute -right-[6px] top-3 bottom-3 z-20 w-[12px] cursor-col-resize items-center justify-center touch-none select-none outline-none"
        >
          <span
            className={`h-12 w-[3px] rounded-full transition-all ${
              resizingWidth
                ? 'h-20 bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.75)]'
                : 'bg-white/10 group-hover/resize:h-16 group-hover/resize:bg-amber-400/75 group-focus-visible/resize:bg-amber-400'
            }`}
          />
        </div>
      )}
      {/* Header: Cifra Logo + "Músicas" + New Song / New Setlist / Import .cifra */}
      <div className="mb-2.5 flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          <img
            src="/logo.png"
            alt="Cifra"
            className="h-7 w-7 shrink-0 rounded-lg shadow-sm select-none"
          />
          <h1 className="text-[19px] font-medium tracking-wide text-neutral-100 truncate">Músicas</h1>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Nova Música"
            onClick={() => addSong(tab === 'all' ? null : (activeSetlistId ?? setlists[0]?.id ?? null))}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#2a2a2a] text-neutral-300 hover:bg-neutral-600 hover:text-white transition"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            title="Nova Setlist"
            onClick={() => {
              setTab('setlists');
              addSetlist();
            }}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#2a2a2a] text-neutral-300 hover:bg-neutral-600 hover:text-white transition"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          <div ref={importMenuRef} className="relative">
            <button
              type="button"
              aria-label="Importar música ou setlist"
              aria-expanded={importMenuOpen}
              title="Importar (.cifra ou iReal Pro .html / irealb://)"
              onClick={() => {
                setImportMenuOpen((v) => !v);
                setIrealPasteOpen(false);
              }}
              className={`flex h-7 w-7 items-center justify-center rounded-lg transition cursor-pointer ${
                importMenuOpen
                  ? 'bg-amber-400 text-neutral-950'
                  : 'bg-[#2a2a2a] text-neutral-300 hover:bg-neutral-600 hover:text-amber-300'
              }`}
            >
              <Upload className="h-3.5 w-3.5" />
            </button>

            {importMenuOpen && (
              <div
                role="dialog"
                aria-label="Opções de importação"
                className="absolute right-0 top-[calc(100%+6px)] z-50 w-[224px] rounded-xl bg-[#222222]/98 p-2 text-neutral-100 shadow-2xl ring-1 ring-white/15 backdrop-blur-md space-y-1.5"
              >
                <button
                  type="button"
                  onClick={() => {
                    setImportMenuOpen(false);
                    bundleInputRef.current?.click();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg bg-[#2e2e2e] px-2.5 py-2 text-left text-[11.5px] font-medium text-neutral-100 hover:bg-amber-400 hover:text-neutral-950 transition cursor-pointer"
                >
                  <Upload className="h-3.5 w-3.5 shrink-0" />
                  <span>Arquivo .cifra ou iReal (.html)</span>
                </button>

                {!irealPasteOpen ? (
                  <button
                    type="button"
                    onClick={() => setIrealPasteOpen(true)}
                    className="flex w-full items-center gap-2 rounded-lg bg-[#2e2e2e] px-2.5 py-2 text-left text-[11.5px] font-medium text-neutral-100 hover:bg-amber-400 hover:text-neutral-950 transition cursor-pointer"
                  >
                    <Link2 className="h-3.5 w-3.5 shrink-0" />
                    <span>Colar link iReal (irealb://)</span>
                  </button>
                ) : (
                  <form onSubmit={handleImportIrealLink} className="space-y-1.5 pt-0.5">
                    <textarea
                      autoFocus
                      rows={3}
                      aria-label="Link iReal Pro"
                      value={irealLinkInput}
                      onChange={(e) => setIrealLinkInput(e.target.value)}
                      placeholder="Cole o link irealb://... ou HTML do iReal Pro"
                      className="w-full resize-none rounded-lg bg-[#181818] p-2 text-[11px] text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/10 focus:ring-amber-400"
                    />
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => setIrealPasteOpen(false)}
                        className="rounded-md bg-[#333333] px-2 py-1 text-[10.5px] text-neutral-300 hover:bg-white/15 cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        disabled={!irealLinkInput.trim()}
                        className="rounded-md bg-amber-400 px-2.5 py-1 text-[10.5px] font-bold text-neutral-950 hover:bg-amber-300 disabled:opacity-40 cursor-pointer"
                      >
                        Importar
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
          <input
            ref={bundleInputRef}
            type="file"
            accept=".cifra,.json,.html,.htm"
            className="hidden"
            onChange={(e) => void handleImportBundleFile(e)}
          />
        </div>
      </div>

      {/* Tabs: Setlists | Todas as músicas (iReal Pro library view) */}
      <div
        role="tablist"
        aria-label="Visualização da biblioteca"
        className="mb-2.5 grid grid-cols-2 gap-1 rounded-xl bg-[#272727] p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'setlists'}
          onClick={() => setTab('setlists')}
          className={`flex items-center justify-center gap-1 rounded-lg py-1 text-[11px] font-medium transition ${
            tab === 'setlists'
              ? 'bg-[#3d3d3d] text-amber-300 shadow-sm'
              : 'text-neutral-400 hover:text-neutral-200'
          }`}
        >
          <ListMusic className="h-3 w-3 shrink-0" />
          <span>Setlists ({setlists.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'all'}
          onClick={() => setTab('all')}
          className={`flex items-center justify-center gap-1 rounded-lg py-1 text-[11px] font-medium transition ${
            tab === 'all'
              ? 'bg-[#3d3d3d] text-amber-300 shadow-sm'
              : 'text-neutral-400 hover:text-neutral-200'
          }`}
        >
          <Package className="h-3 w-3 shrink-0" />
          <span className="truncate">Todas as músicas</span>
        </button>
      </div>

      {/* Compact search */}
      <div className="relative mb-2">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar..."
          className="w-full rounded-lg bg-[#292929] py-1.5 pl-8 pr-2.5 text-xs text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/5 focus:ring-amber-400/50"
        />
      </div>

      {/* Filters & Sorting controls exclusively for "Todas as músicas" */}
      {tab === 'all' && (
        <div
          data-testid="all-songs-filter-bar"
          className="mb-2.5 space-y-1.5 rounded-xl bg-[#2a2a2a]/80 p-1.5 ring-1 ring-white/5"
        >
          <div className="grid grid-cols-2 gap-1.5">
            <AppSelect
              ariaLabel="Filtrar por artista"
              value={activeArtistFilter}
              onChange={(val) => setAllSongsFilterArtist(val)}
              placement="bottom"
              align="left"
              menuWidthClass="w-[210px] max-h-56 overflow-y-auto"
              groups={[{ label: 'Artista', options: artistOptions }]}
              triggerClassName={`flex h-7 [@media(hover:none)]:h-9 w-full items-center justify-between gap-1 rounded-lg px-2 text-[11px] outline-none ring-1 transition cursor-pointer ${
                activeArtistFilter
                  ? 'bg-amber-400/15 text-amber-200 ring-amber-400/40'
                  : 'bg-[#222222] text-neutral-300 ring-white/5 hover:bg-[#333333]'
              }`}
            />
            <AppSelect
              ariaLabel="Filtrar por estilo"
              value={activeGenreFilter}
              onChange={(val) => setAllSongsFilterGenre(val)}
              placement="bottom"
              align="right"
              menuWidthClass="w-[190px] max-h-56 overflow-y-auto"
              groups={[{ label: 'Estilo', options: genreOptions }]}
              triggerClassName={`flex h-7 [@media(hover:none)]:h-9 w-full items-center justify-between gap-1 rounded-lg px-2 text-[11px] outline-none ring-1 transition cursor-pointer ${
                activeGenreFilter
                  ? 'bg-amber-400/15 text-amber-200 ring-amber-400/40'
                  : 'bg-[#222222] text-neutral-300 ring-white/5 hover:bg-[#333333]'
              }`}
            />
          </div>

          <div className="flex items-center gap-1.5">
            <div className="min-w-0 flex-1">
              <AppSelect
                ariaLabel="Ordenar todas as músicas"
                value={allSongsSortBy}
                onChange={(val) => setAllSongsSortBy(val as AllSongsSortBy)}
                placement="bottom"
                align="left"
                menuWidthClass="w-[196px]"
                groups={[
                  {
                    label: 'Ordenar por',
                    options: [
                      { value: 'alpha', label: 'Ordem alfabética' },
                      { value: 'bpm', label: 'BPM' },
                      { value: 'lastViewed', label: 'Última visualização' },
                      { value: 'lastEdited', label: 'Última edição' },
                    ],
                  },
                ]}
                triggerClassName="flex h-7 [@media(hover:none)]:h-9 w-full items-center justify-between gap-1 rounded-lg bg-[#222222] px-2 text-[11px] text-neutral-200 outline-none ring-1 ring-white/5 hover:bg-[#333333] cursor-pointer transition"
              />
            </div>

            <button
              type="button"
              data-testid="all-songs-sort-dir-btn"
              aria-label={
                allSongsSortDir === 'asc'
                  ? 'Ordem crescente — clique para inverter para decrescente'
                  : 'Ordem decrescente — clique para inverter para crescente'
              }
              title={
                allSongsSortDir === 'asc'
                  ? 'Crescente (clique para inverter)'
                  : 'Decrescente (clique para inverter)'
              }
              onClick={toggleAllSongsSortDir}
              className="flex h-7 w-7 [@media(hover:none)]:h-9 [@media(hover:none)]:w-9 shrink-0 items-center justify-center rounded-lg bg-[#222222] text-neutral-300 ring-1 ring-white/5 hover:bg-[#333333] hover:text-amber-300 transition touch-manipulation"
            >
              {allSongsSortDir === 'asc' ? (
                <ArrowUpNarrowWide className="h-3.5 w-3.5" />
              ) : (
                <ArrowDownWideNarrow className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          {(activeArtistFilter || activeGenreFilter) && (
            <div className="flex items-center justify-between px-0.5 pt-0.5 text-[10px] text-neutral-400">
              <span>
                {filteredAllSongs.length} de {songs.length} músicas
              </span>
              <button
                type="button"
                data-testid="all-songs-clear-filters-btn"
                onClick={resetAllSongsFilters}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-amber-300 hover:bg-amber-400/15 transition"
              >
                <X className="h-2.5 w-2.5" />
                <span>Limpar filtros</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Scroll Area */}
      <div ref={listScrollRef} className="flex-1 overflow-y-auto pr-1 space-y-2">
        {tab === 'all' ? (
          <div className="space-y-1">
            {filteredAllSongs.length === 0 ? (
              <div className="px-2 py-2 text-xs italic text-neutral-500">
                Nenhuma música encontrada
              </div>
            ) : (
              (() => {
                // Group songs by normalized title so multiple versions appear neatly underneath the song title card!
                const groups: Array<{ key: string; title: string; items: SongDocument[] }> = [];
                const groupMap = new Map<string, { key: string; title: string; items: SongDocument[] }>();
                for (const song of filteredAllSongs) {
                  const key = normalizeSongTitleKey(song.meta.title) || song.id;
                  const existing = groupMap.get(key);
                  if (existing) {
                    existing.items.push(song);
                  } else {
                    const g = { key, title: song.meta.title || 'Sem Título', items: [song] };
                    groupMap.set(key, g);
                    groups.push(g);
                  }
                }

                const renderAddSetlistMenu = (song: SongDocument) => (
                  <div className="mt-1 ml-2 rounded-lg bg-[#232323] p-1.5 text-[11px] shadow-xl ring-1 ring-white/15 space-y-0.5">
                    <div className="px-1.5 py-0.5 text-[10px] font-medium text-neutral-400">
                      Adicionar à setlist:
                    </div>
                    {setlists.map((sl) => {
                      const alreadyIn = sl.entries?.some((e) => e.songId === song.id);
                      return (
                        <button
                          key={sl.id}
                          type="button"
                          disabled={alreadyIn}
                          onClick={(e) => {
                            e.stopPropagation();
                            addSongToSetlist(sl.id, song.id);
                            setAddMenuSongId(null);
                          }}
                          className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-neutral-200 hover:bg-amber-400/20 hover:text-amber-200 disabled:opacity-45 transition"
                        >
                          <span className="truncate">{sl.name}</span>
                          {alreadyIn && <span className="text-[9.5px] text-emerald-400">✓</span>}
                        </button>
                      );
                    })}
                  </div>
                );

                return groups.map((group) => {
                  if (group.items.length === 1) {
                    const song = group.items[0];
                    const active = song.id === activeSongId && activeSetlistId === null;
                    const writtenKey = getSongWrittenKey(song);
                    const showingMenu = addMenuSongId === song.id;
                    return (
                      <div key={song.id} className="relative">
                        <div
                          className={`group flex items-center justify-between rounded-lg px-2 py-1.5 text-[12.5px] cursor-pointer transition ${
                            active
                              ? 'bg-[#252525] text-amber-300 font-medium shadow-sm ring-1 ring-amber-400/25'
                              : song.id === activeSongId
                                ? 'bg-[#2c2c2c] text-neutral-100'
                                : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                          }`}
                          onClick={() => {
                            setAddMenuSongId(null);
                            selectSong(song.id, null);
                          }}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate">{song.meta.title || 'Sem Título'}</div>
                            <div className="flex items-center gap-1.5 text-[10px] text-neutral-400">
                              <span className="rounded bg-[#222222] px-1 py-0.2 font-semibold text-neutral-300">
                                {writtenKey.label}
                              </span>
                              {allSongsSortBy === 'bpm' && getEffectiveSongBpm(song).bpm && (
                                <span className="rounded bg-amber-400/15 px-1 py-0.2 font-mono font-semibold text-amber-300">
                                  {getEffectiveSongBpm(song).bpm} BPM
                                </span>
                              )}
                              {(song.meta.composer || song.meta.version) && (
                                <span className="truncate">
                                  {[song.meta.composer, song.meta.version].filter(Boolean).join(' · ')}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-0.5 shrink-0">
                            {setlists.length > 0 && (
                              <button
                                type="button"
                                title="Adicionar música a uma Setlist"
                                aria-label={`Adicionar ${song.meta.title} a uma setlist`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setAddMenuSongId(showingMenu ? null : song.id);
                                }}
                                className="rounded p-1 text-neutral-400 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-white/10 hover:text-amber-300 transition"
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                            )}
                            {songs.length > 1 && (
                              <button
                                type="button"
                                title="Apagar música"
                                aria-label={`Excluir ${song.meta.title}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPendingDelete({ song, setlist: null });
                                }}
                                className="rounded p-1 text-neutral-500 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-red-500/20 hover:text-red-300 transition"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>

                        {showingMenu && renderAddSetlistMenu(song)}
                      </div>
                    );
                  }

                  // Multiple versions with the same song title -> grouped card with version sub-items underneath!
                  const hasActiveChild = group.items.some((s) => s.id === activeSongId);
                  return (
                    <div
                      key={`grp_${group.key}`}
                      data-testid={`all-song-group-${group.key}`}
                      className="rounded-xl bg-[#2f2f2f]/60 p-1.5 ring-1 ring-white/5 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-1.5 px-1.5 pt-0.5">
                        <div className="min-w-0 flex-1">
                          <div
                            className={`truncate text-[12.5px] font-medium ${
                              hasActiveChild ? 'text-amber-300' : 'text-neutral-100'
                            }`}
                          >
                            {group.title}
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-400/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-300">
                          <Layers className="h-2.5 w-2.5" />
                          {group.items.length} versões
                        </span>
                      </div>

                      <div className="ml-2 border-l border-white/10 pl-2 space-y-0.5">
                        {group.items.map((verSong, vIdx) => {
                          const active = verSong.id === activeSongId && activeSetlistId === null;
                          const writtenKey = getSongWrittenKey(verSong);
                          const showingMenu = addMenuSongId === verSong.id;
                          const verLabel = verSong.meta.version?.trim() || `Versão ${vIdx + 1}`;
                          return (
                            <div key={verSong.id} className="relative">
                              <div
                                data-testid={`all-song-version-${verSong.id}`}
                                className={`group flex items-center justify-between rounded-lg px-2 py-1 text-[11.5px] cursor-pointer transition ${
                                  active
                                    ? 'bg-[#252525] text-amber-300 font-medium shadow-sm ring-1 ring-amber-400/25'
                                    : verSong.id === activeSongId
                                      ? 'bg-[#2c2c2c] text-neutral-100'
                                      : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                                }`}
                                onClick={() => {
                                  setAddMenuSongId(null);
                                  selectSong(verSong.id, null);
                                }}
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <span className="truncate font-medium">{verLabel}</span>
                                    <span className="rounded bg-[#222222] px-1 text-[9.5px] font-semibold text-neutral-300">
                                      {writtenKey.label}
                                    </span>
                                  </div>
                                  {(verSong.meta.composer || verSong.meta.arranger) && (
                                    <div className="truncate text-[9.5px] text-neutral-400">
                                      {[verSong.meta.composer, verSong.meta.arranger ? `arr. ${verSong.meta.arranger}` : '']
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </div>
                                  )}
                                </div>

                                <div className="flex items-center gap-0.5 shrink-0">
                                  {setlists.length > 0 && (
                                    <button
                                      type="button"
                                      title={`Adicionar ${verLabel} a uma Setlist`}
                                      aria-label={`Adicionar ${verSong.meta.title} (${verLabel}) a uma setlist`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setAddMenuSongId(showingMenu ? null : verSong.id);
                                      }}
                                      className="rounded p-1 text-neutral-400 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-white/10 hover:text-amber-300 transition"
                                    >
                                      <Plus className="h-3 w-3" />
                                    </button>
                                  )}
                                  {songs.length > 1 && (
                                    <button
                                      type="button"
                                      title={`Apagar ${verLabel}`}
                                      aria-label={`Excluir ${verSong.meta.title} (${verLabel})`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setPendingDelete({ song: verSong, setlist: null });
                                      }}
                                      className="rounded p-1 text-neutral-500 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-red-500/20 hover:text-red-300 transition"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                  )}
                                </div>
                              </div>

                              {showingMenu && renderAddSetlistMenu(verSong)}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                });
              })()
            )}
          </div>
        ) : (
          setlists.map((sl) => {
            const allEntries = getSetlistEntries(sl, songs);
            const entries = allEntries
              .map((item, origIdx) => ({ ...item, position: origIdx + 1, origIdx }))
              .filter(({ song }) => matchesQuery(song));
            const isCollapsed = Boolean(sl.collapsed) && !normalizedQ;
            const canReorder = !normalizedQ && allEntries.length > 1;

            const commitDrop = (fromIdx: number, targetIdx: number, pos: 'above' | 'below') => {
              const rawInsert = pos === 'below' ? targetIdx + 1 : targetIdx;
              const toIdx = rawInsert > fromIdx ? rawInsert - 1 : rawInsert;
              if (toIdx !== fromIdx) {
                reorderSongInSetlist(sl.id, fromIdx, toIdx);
              }
            };

            const resolvePointerDropTarget = (clientX: number, clientY: number) => {
              let cardEl: HTMLElement | null = null;
              if (typeof document.elementFromPoint === 'function') {
                const hit = document
                  .elementFromPoint(clientX, clientY)
                  ?.closest('[data-setlist-card="true"]') as HTMLElement | null;
                if (hit && hit.dataset.setlistId === sl.id) {
                  cardEl = hit;
                }
              }
              if (!cardEl) {
                const cards = Array.from(
                  document.querySelectorAll<HTMLElement>(
                    `[data-setlist-card="true"][data-setlist-id="${sl.id}"]`,
                  ),
                );
                for (const c of cards) {
                  const r = c.getBoundingClientRect();
                  if (clientY >= r.top && clientY <= r.bottom) {
                    cardEl = c;
                    break;
                  }
                }
                if (!cardEl && cards.length > 0) {
                  const firstRect = cards[0].getBoundingClientRect();
                  const lastRect = cards[cards.length - 1].getBoundingClientRect();
                  if (clientY < firstRect.top) cardEl = cards[0];
                  else if (clientY > lastRect.bottom) cardEl = cards[cards.length - 1];
                }
              }
              if (!cardEl) return null;
              const idx = Number(cardEl.dataset.setlistIndex);
              if (Number.isNaN(idx)) return null;
              const rect = cardEl.getBoundingClientRect();
              const pos: 'above' | 'below' =
                clientY < rect.top + rect.height / 2 ? 'above' : 'below';
              return { idx, pos };
            };

            const startAutoScrollIfNeeded = () => {
              const pd = pointerDragRef.current;
              if (!pd || pd.autoScrollRaf !== null) return;
              const step = () => {
                const cur = pointerDragRef.current;
                const scroller = listScrollRef.current;
                if (!cur || !scroller) {
                  if (cur) cur.autoScrollRaf = null;
                  return;
                }
                const rect = scroller.getBoundingClientRect();
                const edge = 48;
                let delta = 0;
                if (cur.lastClientY < rect.top + edge) {
                  delta = -Math.max(2, Math.round(((rect.top + edge - cur.lastClientY) / edge) * 9));
                } else if (cur.lastClientY > rect.bottom - edge) {
                  delta = Math.max(2, Math.round(((cur.lastClientY - (rect.bottom - edge)) / edge) * 9));
                }
                if (delta !== 0) {
                  scroller.scrollTop += delta;
                  cur.autoScrollRaf = requestAnimationFrame(step);
                } else {
                  cur.autoScrollRaf = null;
                }
              };
              pd.autoScrollRaf = requestAnimationFrame(step);
            };

            const openSetlistMenuAt = (clientX: number, clientY: number) => {
              closeAllFloatingMenus();
              const { top, left } = clampMenuPosition(clientX, clientY, 212, 232);
              setSetlistMenu({ setlist: sl, top, left });
            };

            const headerLongPressProps = longPress.bind(
              ({ clientX, clientY }) => openSetlistMenuAt(clientX, clientY),
              editingSetlistId !== sl.id,
            );

            return (
              <div key={sl.id} className="select-none">
                <div className="group flex items-center justify-between rounded-lg px-1.5 py-1 hover:bg-white/5">
                  {editingSetlistId === sl.id ? (
                    <div className="flex flex-1 items-center gap-1.5 min-w-0">
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 text-neutral-400 shrink-0" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 text-neutral-400 shrink-0" />
                      )}
                      <input
                        ref={renameInputRef}
                        type="text"
                        aria-label={`Renomear setlist ${sl.name}`}
                        value={editingSetlistName}
                        onChange={(e) => setEditingSetlistName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitRenameSetlist();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setEditingSetlistId(null);
                          }
                        }}
                        onBlur={commitRenameSetlist}
                        className="w-full min-w-0 rounded bg-[#242424] px-1.5 py-0.5 text-[12.5px] font-medium text-neutral-100 outline-none ring-1 ring-amber-400/70"
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid={`setlist-header-${sl.id}`}
                      {...headerLongPressProps}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        openSetlistMenuAt(e.clientX, e.clientY);
                      }}
                      onClick={() => {
                        if (longPress.shouldSuppressClick()) return;
                        toggleSetlistCollapse(sl.id);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        startRenameSetlist(sl);
                      }}
                      title="Clique para expandir · Duplo-clique ou segure para opções"
                      className="flex flex-1 items-center gap-1.5 py-0.5 text-left text-[13px] font-medium text-neutral-200 min-w-0 touch-manipulation"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 text-neutral-400 shrink-0" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 text-neutral-400 shrink-0" />
                      )}
                      <span className="truncate">{sl.name}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid={`setlist-menu-btn-${sl.id}`}
                    data-no-longpress="true"
                    title={`Mais opções da setlist ${sl.name}`}
                    aria-label={`Mais opções da setlist ${sl.name}`}
                    aria-haspopup="menu"
                    onClick={(e) => {
                      e.stopPropagation();
                      const rect = e.currentTarget.getBoundingClientRect();
                      openSetlistMenuAt(rect.left - 140, rect.bottom + 4);
                    }}
                    className="ml-1 flex h-6 w-6 [@media(hover:none)]:h-8 [@media(hover:none)]:w-8 shrink-0 items-center justify-center rounded-lg text-neutral-400 opacity-75 hover:bg-white/10 hover:text-white hover:opacity-100 [@media(hover:none)]:opacity-100 transition touch-manipulation"
                  >
                    <MoreVertical className="h-3.5 w-3.5" />
                  </button>
                </div>

                {!isCollapsed && (
                  <div className="mt-0.5 ml-1.5 space-y-0.5 border-l border-white/10 pl-1">
                    {entries.length === 0 ? (
                      <div className="px-2 py-1 text-[11px] italic text-neutral-500">
                        Nenhuma música
                      </div>
                    ) : (
                      entries.map(({ entry, song, position, origIdx }) => {
                        const active = song.id === activeSongId && activeSetlistId === sl.id;
                        const written = getSongWrittenKey(song);
                        const hasOverride =
                          Boolean(entry.targetKey) && entry.targetKey !== written.label;
                        const songVersions = getSongVersions(songs, song.meta.title);
                        const hasMultipleVersions = songVersions.length > 1;
                        const isDragging =
                          dragState?.setlistId === sl.id && dragState.fromIdx === origIdx;
                        const showDropAbove =
                          dropTarget?.setlistId === sl.id &&
                          dropTarget.index === origIdx &&
                          dropTarget.position === 'above' &&
                          dragState?.fromIdx !== origIdx;
                        const showDropBelow =
                          dropTarget?.setlistId === sl.id &&
                          dropTarget.index === origIdx &&
                          dropTarget.position === 'below' &&
                          dragState?.fromIdx !== origIdx;

                        const openVersionMenuAt = (clientX: number, clientY: number) => {
                          if (!hasMultipleVersions) return;
                          closeAllFloatingMenus();
                          const menuH = Math.min(260, 44 + songVersions.length * 42);
                          const { top, left } = clampMenuPosition(clientX, clientY, 216, menuH);
                          setVersionMenu({
                            setlistId: sl.id,
                            setlistName: sl.name,
                            currentSongId: song.id,
                            songTitle: song.meta.title || 'Sem Título',
                            versions: songVersions,
                            top,
                            left,
                          });
                        };

                        const openSongActionMenuAt = (clientX: number, clientY: number) => {
                          closeAllFloatingMenus();
                          const { top, left } = clampMenuPosition(clientX, clientY, 224, 240);
                          setSongActionMenu({
                            setlist: sl,
                            song,
                            origIdx,
                            totalCount: allEntries.length,
                            canReorder,
                            writtenLabel: written.label,
                            isMinor: written.isMinor,
                            currentKey: entry.targetKey,
                            versions: songVersions,
                            top,
                            left,
                          });
                        };

                        const songLongPressProps = longPress.bind(({ clientX, clientY }) =>
                          openSongActionMenuAt(clientX, clientY),
                        );

                        return (
                          <div
                            key={`${sl.id}_${song.id}`}
                            data-testid={`setlist-song-card-${sl.id}-${song.id}`}
                            data-setlist-card="true"
                            data-setlist-id={sl.id}
                            data-setlist-index={origIdx}
                            title={
                              hasMultipleVersions
                                ? 'Botão direito para trocar versão · Segure para mais ações'
                                : 'Segure ou clique com botão direito para mais ações'
                            }
                            draggable={canReorder}
                            {...songLongPressProps}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              if (hasMultipleVersions) {
                                openVersionMenuAt(e.clientX, e.clientY);
                              } else {
                                openSongActionMenuAt(e.clientX, e.clientY);
                              }
                            }}
                            onDragStart={(e) => {
                              longPress.cancel();
                              if (!canReorder) return;
                              setDragState({ setlistId: sl.id, fromIdx: origIdx });
                              e.dataTransfer.effectAllowed = 'move';
                              e.dataTransfer.setData('text/plain', String(origIdx));
                            }}
                            onDragOver={(e) => {
                              if (!canReorder || !dragState || dragState.setlistId !== sl.id) return;
                              e.preventDefault();
                              e.dataTransfer.dropEffect = 'move';
                              const rect = e.currentTarget.getBoundingClientRect();
                              const pos: 'above' | 'below' =
                                Number.isFinite(e.clientY) && rect.height > 0
                                  ? e.clientY < rect.top + rect.height / 2
                                    ? 'above'
                                    : 'below'
                                  : origIdx < dragState.fromIdx
                                    ? 'above'
                                    : 'below';
                              if (
                                dropTarget?.setlistId !== sl.id ||
                                dropTarget.index !== origIdx ||
                                dropTarget.position !== pos
                              ) {
                                setDropTarget({ setlistId: sl.id, index: origIdx, position: pos });
                              }
                            }}
                            onDrop={(e) => {
                              if (!canReorder || !dragState || dragState.setlistId !== sl.id) return;
                              e.preventDefault();
                              const rect = e.currentTarget.getBoundingClientRect();
                              const pos: 'above' | 'below' =
                                dropTarget?.setlistId === sl.id && dropTarget.index === origIdx
                                  ? dropTarget.position
                                  : Number.isFinite(e.clientY) && rect.height > 0
                                    ? e.clientY < rect.top + rect.height / 2
                                      ? 'above'
                                      : 'below'
                                    : origIdx < dragState.fromIdx
                                      ? 'above'
                                      : 'below';
                              commitDrop(dragState.fromIdx, origIdx, pos);
                              setDragState(null);
                              setDropTarget(null);
                            }}
                            onDragEnd={() => {
                              setDragState(null);
                              setDropTarget(null);
                            }}
                            className={`relative group flex items-center justify-between rounded-lg pl-0.5 pr-1.5 py-1.5 text-[12.5px] cursor-pointer transition ${
                              isDragging
                                ? 'opacity-80 scale-[1.01] bg-[#333333] ring-2 ring-amber-400/75 shadow-lg z-10'
                                : active
                                  ? 'bg-[#252525] text-amber-300 font-medium shadow-sm ring-1 ring-amber-400/25'
                                  : song.id === activeSongId
                                    ? 'bg-[#2b2b2b] text-neutral-100'
                                    : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                            }`}
                            onClick={() => {
                              if (longPress.shouldSuppressClick()) return;
                              selectSong(song.id, sl.id);
                            }}
                          >
                            {showDropAbove && (
                              <div className="pointer-events-none absolute -top-[2px] left-1 right-1 h-[2px] rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.85)]" />
                            )}
                            {showDropBelow && (
                              <div className="pointer-events-none absolute -bottom-[2px] left-1 right-1 h-[2px] rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.85)]" />
                            )}

                            {/* Pointer-Events Drag Handle + 1-based Setlist Position Number */}
                            <div
                              data-testid={`setlist-song-drag-${sl.id}-${song.id}`}
                              data-no-longpress="true"
                              title={canReorder ? 'Arraste para cima ou para baixo para reordenar' : undefined}
                              onPointerDown={(e) => {
                                if (!canReorder || e.pointerType === 'mouse') return;
                                e.stopPropagation();
                                longPress.cancel();
                                try {
                                  e.currentTarget.setPointerCapture?.(e.pointerId);
                                } catch {
                                  // Ignore capture errors in synthetic test environments
                                }
                                pointerDragRef.current = {
                                  pointerId: e.pointerId,
                                  setlistId: sl.id,
                                  fromIdx: origIdx,
                                  targetIdx: origIdx,
                                  position: 'above',
                                  moved: false,
                                  startY: e.clientY,
                                  lastClientY: e.clientY,
                                  autoScrollRaf: null,
                                };
                                setDragState({ setlistId: sl.id, fromIdx: origIdx });
                                try {
                                  navigator.vibrate?.(12);
                                } catch {
                                  // Ignore
                                }
                              }}
                              onPointerMove={(e) => {
                                const pd = pointerDragRef.current;
                                if (!pd || pd.setlistId !== sl.id || pd.pointerId !== e.pointerId) {
                                  return;
                                }
                                e.stopPropagation();
                                pd.lastClientY = e.clientY;
                                if (!pd.moved && Math.abs(e.clientY - pd.startY) >= 4) {
                                  pd.moved = true;
                                }
                                startAutoScrollIfNeeded();
                                const hit = resolvePointerDropTarget(e.clientX, e.clientY);
                                if (!hit) return;
                                pd.targetIdx = hit.idx;
                                pd.position = hit.pos;
                                pd.moved = true;
                                setDropTarget((prev) =>
                                  prev?.setlistId === sl.id &&
                                  prev.index === hit.idx &&
                                  prev.position === hit.pos
                                    ? prev
                                    : { setlistId: sl.id, index: hit.idx, position: hit.pos },
                                );
                              }}
                              onPointerUp={(e) => {
                                const pd = pointerDragRef.current;
                                if (!pd || pd.pointerId !== e.pointerId) return;
                                e.stopPropagation();
                                stopPointerDragAutoScroll();
                                pointerDragRef.current = null;
                                try {
                                  if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                                    e.currentTarget.releasePointerCapture(e.pointerId);
                                  }
                                } catch {
                                  // Ignore
                                }
                                if (pd.moved) {
                                  commitDrop(pd.fromIdx, pd.targetIdx, pd.position);
                                }
                                setDragState(null);
                                setDropTarget(null);
                              }}
                              onPointerCancel={(e) => {
                                const pd = pointerDragRef.current;
                                if (!pd || pd.pointerId !== e.pointerId) return;
                                stopPointerDragAutoScroll();
                                pointerDragRef.current = null;
                                setDragState(null);
                                setDropTarget(null);
                              }}
                              onClick={(e) => {
                                if (canReorder) e.stopPropagation();
                              }}
                              className={`mr-1.5 flex shrink-0 items-center gap-[2px] rounded py-0.5 pl-0.5 pr-0.5 select-none ${
                                canReorder
                                  ? 'cursor-grab active:cursor-grabbing touch-none hover:bg-white/5'
                                  : ''
                              }`}
                            >
                              {canReorder && (
                                <svg
                                  viewBox="0 0 8 14"
                                  className="h-3 w-[7px] text-neutral-500/75 shrink-0"
                                  fill="currentColor"
                                  aria-hidden="true"
                                >
                                  <circle cx="2" cy="2.5" r="1.15" />
                                  <circle cx="6" cy="2.5" r="1.15" />
                                  <circle cx="2" cy="7" r="1.15" />
                                  <circle cx="6" cy="7" r="1.15" />
                                  <circle cx="2" cy="11.5" r="1.15" />
                                  <circle cx="6" cy="11.5" r="1.15" />
                                </svg>
                              )}
                              <span
                                data-testid={`setlist-song-pos-${sl.id}-${song.id}`}
                                className={`min-w-[13px] text-right font-normal tabular-nums text-[13px] leading-tight ${
                                  active ? 'text-amber-300/80' : 'text-neutral-500'
                                }`}
                              >
                                {position}
                              </span>
                            </div>

                            <div className="min-w-0 flex-1">
                              <div className="truncate">{song.meta.title || 'Sem Título'}</div>
                              {(song.meta.composer || song.meta.version) && (
                                <div className="truncate text-[10px] text-neutral-400">
                                  {song.meta.composer}
                                  {song.meta.composer && song.meta.version ? ' · ' : ''}
                                  {song.meta.version && (
                                    <span className="text-amber-300/80">{song.meta.version}</span>
                                  )}
                                </div>
                              )}
                            </div>

                            <div className="ml-1 flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                aria-label={`Tom de ${song.meta.title} na setlist ${sl.name}`}
                                aria-haspopup="listbox"
                                aria-expanded={
                                  keyPicker?.setlistId === sl.id && keyPicker.songId === song.id
                                }
                                title={
                                  hasOverride
                                    ? `Tom na setlist: ${entry.targetKey} (visualização) · cifra original: ${written.label}`
                                    : `Alterar tom só na setlist ${sl.name} (original: ${written.label})`
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (
                                    keyPicker?.setlistId === sl.id &&
                                    keyPicker.songId === song.id
                                  ) {
                                    setKeyPicker(null);
                                    return;
                                  }
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  const popoverH = 192;
                                  const top = Math.max(
                                    8,
                                    Math.min(window.innerHeight - popoverH - 8, rect.bottom + 4),
                                  );
                                  const left = Math.max(
                                    8,
                                    Math.min(window.innerWidth - 208, rect.left - 80),
                                  );
                                  setKeyPicker({
                                    setlistId: sl.id,
                                    setlistName: sl.name,
                                    songId: song.id,
                                    writtenLabel: written.label,
                                    isMinor: written.isMinor,
                                    currentKey: entry.targetKey,
                                    top,
                                    left,
                                  });
                                }}
                                className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold tracking-tight transition cursor-pointer ${
                                  hasOverride
                                    ? 'text-amber-300 hover:bg-amber-400/15'
                                    : 'text-neutral-400 hover:bg-white/10 hover:text-neutral-100'
                                }`}
                              >
                                {entry.targetKey ?? written.label}
                              </button>

                              <button
                                type="button"
                                data-no-longpress="true"
                                title="Remover da Setlist ou Apagar de tudo"
                                aria-label={`Excluir ${song.meta.title} da setlist`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPendingDelete({ song, setlist: sl });
                                }}
                                className="rounded p-1 text-neutral-500 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:hidden hover:bg-red-500/20 hover:text-red-300 transition"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                data-no-longpress="true"
                                title={`Mais ações para ${song.meta.title}`}
                                aria-label={`Mais ações para ${song.meta.title} na setlist ${sl.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  openSongActionMenuAt(rect.left - 160, rect.bottom + 4);
                                }}
                                className="hidden [@media(hover:none)]:flex h-7 w-7 items-center justify-center rounded-lg text-neutral-400 active:bg-white/10 active:text-white transition touch-manipulation"
                              >
                                <MoreVertical className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Floating Setlist Action Menu (Long-press, right-click, or ⋯ button) */}
      {setlistMenu && (
        <div
          ref={setlistMenuRef}
          role="menu"
          aria-label={`Opções da setlist ${setlistMenu.setlist.name}`}
          style={{ top: setlistMenu.top, left: setlistMenu.left }}
          className="fixed z-50 w-[212px] rounded-xl bg-[#252525] p-1.5 shadow-2xl ring-1 ring-white/15 space-y-0.5"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-amber-300 truncate">
            {setlistMenu.setlist.name}
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = setlistMenu.setlist;
              setSetlistMenu(null);
              startRenameSetlist(target);
            }}
            className="flex w-full min-h-[36px] [@media(hover:none)]:min-h-[44px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
          >
            <Pencil className="h-3.5 w-3.5 text-amber-300 shrink-0" />
            <span>Renomear setlist</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const targetId = setlistMenu.setlist.id;
              setSetlistMenu(null);
              addSong(targetId);
            }}
            className="flex w-full min-h-[36px] [@media(hover:none)]:min-h-[44px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
          >
            <Plus className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
            <span>Nova música nesta setlist</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = setlistMenu.setlist;
              setSetlistMenu(null);
              handleExportSetlistCifra(target);
            }}
            className="flex w-full min-h-[36px] [@media(hover:none)]:min-h-[44px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
          >
            <Share2 className="h-3.5 w-3.5 text-sky-300 shrink-0" />
            <span>Exportar (.cifra)</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={exportingSetlistId === setlistMenu.setlist.id}
            onClick={() => {
              const target = setlistMenu.setlist;
              setSetlistMenu(null);
              void handleExportSetlistPdf(target);
            }}
            className="flex w-full min-h-[36px] [@media(hover:none)]:min-h-[44px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 disabled:opacity-40 transition"
          >
            <FileDown className="h-3.5 w-3.5 text-amber-300 shrink-0" />
            <span>Exportar PDF</span>
          </button>
          <div className="my-1 border-t border-white/10" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const targetId = setlistMenu.setlist.id;
              setSetlistMenu(null);
              deleteSetlist(targetId);
            }}
            className="flex w-full min-h-[36px] [@media(hover:none)]:min-h-[44px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-300 hover:bg-rose-500/20 active:bg-rose-500/25 transition"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span>Excluir setlist</span>
          </button>
        </div>
      )}

      {/* Floating Setlist Song Action Menu (Long-press, right-click, or touch ⋯ button) */}
      {songActionMenu && (
        <div
          ref={songActionMenuRef}
          role="menu"
          aria-label={`Ações para ${songActionMenu.song.meta.title || 'Sem Título'} na setlist ${songActionMenu.setlist.name}`}
          style={{ top: songActionMenu.top, left: songActionMenu.left }}
          className="fixed z-50 w-[224px] rounded-xl bg-[#252525] p-1.5 shadow-2xl ring-1 ring-white/15 space-y-0.5"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="px-2 py-1">
            <div className="truncate text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              {songActionMenu.setlist.name}
            </div>
            <div className="truncate text-xs font-medium text-neutral-100">
              {songActionMenu.song.meta.title || 'Sem Título'}
            </div>
          </div>

          {songActionMenu.canReorder && songActionMenu.origIdx > 0 && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                reorderSongInSetlist(
                  songActionMenu.setlist.id,
                  songActionMenu.origIdx,
                  songActionMenu.origIdx - 1,
                );
                setSongActionMenu(null);
              }}
              className="flex w-full min-h-[36px] [@media(hover:none)]:min-h-[44px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
            >
              <ArrowUp className="h-3.5 w-3.5 text-neutral-300 shrink-0" />
              <span>Mover para cima</span>
            </button>
          )}

          {songActionMenu.canReorder &&
            songActionMenu.origIdx < songActionMenu.totalCount - 1 && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  reorderSongInSetlist(
                    songActionMenu.setlist.id,
                    songActionMenu.origIdx,
                    songActionMenu.origIdx + 1,
                  );
                  setSongActionMenu(null);
                }}
                className="flex w-full min-h-[36px] [@media(hover:none)]:min-h-[44px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
              >
                <ArrowDown className="h-3.5 w-3.5 text-neutral-300 shrink-0" />
                <span>Mover para baixo</span>
              </button>
            )}

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const m = songActionMenu;
              setSongActionMenu(null);
              const { top, left } = clampMenuPosition(m.left, m.top, 200, 196);
              setKeyPicker({
                setlistId: m.setlist.id,
                setlistName: m.setlist.name,
                songId: m.song.id,
                writtenLabel: m.writtenLabel,
                isMinor: m.isMinor,
                currentKey: m.currentKey,
                top,
                left,
              });
            }}
            className="flex w-full min-h-[36px] [@media(hover:none)]:min-h-[44px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
          >
            <Music2 className="h-3.5 w-3.5 text-amber-300 shrink-0" />
            <span>
              Alterar tom ({songActionMenu.currentKey ?? songActionMenu.writtenLabel})
            </span>
          </button>

          {songActionMenu.versions.length > 1 && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const m = songActionMenu;
                setSongActionMenu(null);
                const menuH = Math.min(260, 44 + m.versions.length * 42);
                const { top, left } = clampMenuPosition(m.left, m.top, 216, menuH);
                setVersionMenu({
                  setlistId: m.setlist.id,
                  setlistName: m.setlist.name,
                  currentSongId: m.song.id,
                  songTitle: m.song.meta.title || 'Sem Título',
                  versions: m.versions,
                  top,
                  left,
                });
              }}
              className="flex w-full min-h-[36px] [@media(hover:none)]:min-h-[44px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
            >
              <Layers className="h-3.5 w-3.5 text-sky-300 shrink-0" />
              <span>Escolher versão ({songActionMenu.versions.length})</span>
            </button>
          )}

          <div className="my-1 border-t border-white/10" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = { song: songActionMenu.song, setlist: songActionMenu.setlist };
              setSongActionMenu(null);
              setPendingDelete(target);
            }}
            className="flex w-full min-h-[36px] [@media(hover:none)]:min-h-[44px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-300 hover:bg-rose-500/20 active:bg-rose-500/25 transition"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span>Remover / Excluir</span>
          </button>
        </div>
      )}

      {/* Floating custom key picker popover for playlist entries */}
      {keyPicker && (
        <div
          ref={keyPickerRef}
          role="listbox"
          aria-label={`Selecionar tom na setlist ${keyPicker.setlistName}`}
          style={{ top: keyPicker.top, left: keyPicker.left }}
          className="fixed z-50 w-[196px] rounded-xl bg-[#252525] p-2 shadow-2xl ring-1 ring-white/15"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="mb-1.5 flex items-center justify-between gap-1 px-0.5">
            <span className="truncate text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
              Tom · {keyPicker.setlistName}
            </span>
            {keyPicker.currentKey && keyPicker.currentKey !== keyPicker.writtenLabel && (
              <button
                type="button"
                onClick={() => {
                  setPlaylistEntryKey(keyPicker.setlistId, keyPicker.songId, undefined);
                  setKeyPicker(null);
                }}
                className="shrink-0 rounded px-1 py-0.5 text-[9.5px] font-medium text-amber-300 hover:bg-amber-400/15 transition"
              >
                Original ({keyPicker.writtenLabel})
              </button>
            )}
          </div>
          <div className="grid grid-cols-4 gap-1">
            {(keyPicker.isMinor ? MINOR_KEY_OPTIONS : KEY_OPTIONS).map((opt) => {
              const selected = (keyPicker.currentKey ?? keyPicker.writtenLabel) === opt.label;
              const isOriginal = opt.label === keyPicker.writtenLabel;
              return (
                <button
                  key={opt.label}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    setPlaylistEntryKey(
                      keyPicker.setlistId,
                      keyPicker.songId,
                      isOriginal ? undefined : opt.label,
                    );
                    setKeyPicker(null);
                  }}
                  className={`rounded-lg py-1 text-[11px] font-semibold transition ${
                    selected
                      ? 'bg-amber-400 text-neutral-950 shadow-sm'
                      : isOriginal
                        ? 'bg-white/10 text-neutral-100 hover:bg-amber-400/25 hover:text-amber-200'
                        : 'bg-[#313131] text-neutral-200 hover:bg-white/15 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Floating Version Picker Context Menu (Right-click or Long-press on Setlist song card) */}
      {versionMenu && (
        <div
          ref={versionMenuRef}
          role="menu"
          aria-label={`Versões de ${versionMenu.songTitle} na setlist ${versionMenu.setlistName}`}
          style={{ top: versionMenu.top, left: versionMenu.left }}
          className="fixed z-50 w-[216px] rounded-xl bg-[#252525] p-2 shadow-2xl ring-1 ring-white/15 space-y-1"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="px-1.5 py-0.5">
            <div className="truncate text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              Escolher versão
            </div>
            <div className="truncate text-[11px] text-neutral-300">
              {versionMenu.songTitle}
            </div>
          </div>
          <div className="space-y-0.5">
            {versionMenu.versions.map((ver, vIdx) => {
              const isSelected = ver.id === versionMenu.currentSongId;
              const verLabel = ver.meta.version?.trim() || `Versão ${vIdx + 1}`;
              const verKey = getSongWrittenKey(ver).label;
              return (
                <button
                  key={ver.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  onClick={() => {
                    switchSetlistEntryVersion(
                      versionMenu.setlistId,
                      versionMenu.currentSongId,
                      ver.id,
                    );
                    setVersionMenu(null);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition cursor-pointer ${
                    isSelected
                      ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/35'
                      : 'bg-[#2f2f2f] text-neutral-200 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{verLabel}</div>
                    <div className="truncate text-[10px] text-neutral-400">
                      Tom {verKey}
                      {ver.meta.composer ? ` · ${ver.meta.composer}` : ''}
                    </div>
                  </div>
                  {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-amber-300" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Delete confirmation dialog: Remove from Setlist vs Delete Everywhere */}
      {pendingDelete && (
        <div
          role="dialog"
          aria-label="Opções ao excluir música"
          className="absolute inset-x-2 bottom-2 z-40 rounded-xl bg-[#202020] p-3 text-xs text-neutral-200 shadow-2xl ring-1 ring-white/20"
        >
          <div className="mb-2 font-semibold text-neutral-100 truncate">
            Excluir "{pendingDelete.song.meta.title || 'Sem Título'}"?
          </div>
          <div className="flex flex-col gap-1.5">
            {pendingDelete.setlist && (
              <button
                type="button"
                onClick={() => {
                  removeSongFromSetlist(pendingDelete.setlist!.id, pendingDelete.song.id);
                  setPendingDelete(null);
                }}
                className="w-full rounded-lg bg-[#323232] px-2.5 py-1.5 text-left font-medium text-amber-300 hover:bg-amber-400/20 transition"
              >
                Remover só de "{pendingDelete.setlist.name}"
              </button>
            )}
            {songs.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  deleteSong(pendingDelete.song.id);
                  setPendingDelete(null);
                }}
                className="w-full rounded-lg bg-rose-500/20 px-2.5 py-1.5 text-left font-medium text-rose-300 hover:bg-rose-500/35 transition"
              >
                Apagar de tudo (Todas as músicas)
              </button>
            )}
            <button
              type="button"
              onClick={() => setPendingDelete(null)}
              className="w-full rounded-lg bg-[#2b2b2b] px-2.5 py-1 text-center text-neutral-400 hover:text-neutral-200 transition"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Footer shortcuts hint */}
      <div className="mt-2.5 rounded-xl bg-[#2c2c2c] px-2.5 py-2 text-[10.5px] leading-relaxed text-neutral-400">
        <div className="flex justify-between">
          <span>Play/Pause</span>
          <kbd className="rounded bg-[#3c3c3c] px-1.5 text-neutral-200">Espaço</kbd>
        </div>
        <div className="flex justify-between">
          <span>Próx. tempo / comp.</span>
          <kbd className="rounded bg-[#3c3c3c] px-1.5 text-neutral-200">Enter / Tab</kbd>
        </div>
        <div className="flex justify-between">
          <span>Seções (colar)</span>
          <kbd className="rounded bg-[#3c3c3c] px-1.5 text-neutral-200">Alt + A..E</kbd>
        </div>
        <div className="flex justify-between">
          <span>Atalhos iReal</span>
          <kbd className="rounded bg-[#3c3c3c] px-1.5 text-neutral-200">% x w n :</kbd>
        </div>
      </div>
    </aside>
  );
};
