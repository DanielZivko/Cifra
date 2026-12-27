import React, {
  startTransition,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUp,
  ArrowUpNarrowWide,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Columns2,
  Copy,
  FileDown,
  Filter,
  FolderPlus,
  Headphones,
  Layers,
  Link2,
  ListMusic,
  Minimize2,
  MoreVertical,
  Music2,
  Package,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Share2,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useLongPressController } from '../hooks/useLongPress';
import { registerSidebarSongStepper } from '../keyboard/useKeyEngine';
import { AppSelect } from './CustomControls';
import { SidebarBatchBar } from './SidebarBatchBar';
import { getEffectiveSongBpm } from '../../core/sync/beatSyncEngine';
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  useSettingsStore,
  type AllSongsAudioFilter,
  type AllSongsSortBy,
} from '../../store/useSettingsStore';
import { useCifraStore } from '../../store/useCifraStore';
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
import {
  buildSongSetlistMap,
  EN_COLLATOR,
  formatSetlistAsWhatsAppText,
  getLibrarySongIndex,
  getSongAudioStatus,
  getSongIndexMeta,
  partitionSetlistsForDisplay,
  PT_BR_COLLATOR,
} from '../../core/library/libraryUtils';

const LIBRARY_DRAG_MIME = 'application/x-cifra-library-songs';
const SETLIST_DRAG_MIME = 'application/x-cifra-setlist-reorder';
const EMPTY_SONGS: SongDocument[] = [];
const EMPTY_LAST_VIEWED: Record<string, number> = {};
const ALL_SONGS_PAGE_SIZE = 60;
const SETLIST_PAGE_SIZE = 60;
/**
 * Maximum song cards mounted synchronously on Frame 1 when opening the Sidebar.
 * Keeps opening the mobile songs drawer instant (<16ms) even across 100+ song setlists,
 * then smoothly hydrates the rest of the page on the next animation frame via `startTransition`.
 */
const INITIAL_FRAME_SONG_BUDGET = 24;

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

interface SidebarProps {
  /** Enable click-and-drag right-edge resizing & 2-column expand on desktop horizontal viewports (default: true) */
  resizable?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({ resizable = true }) => {
  const setlists = useCifraStore((s) => s.setlists);
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const activeSetlistId = useCifraStore((s) => s.activeSetlistId);
  const sidebarExpanded = useCifraStore((s) => s.sidebarExpanded);

  const selectSong = useCifraStore((s) => s.selectSong);
  const addSong = useCifraStore((s) => s.addSong);
  const duplicateSong = useCifraStore((s) => s.duplicateSong);
  const deleteSong = useCifraStore((s) => s.deleteSong);
  const deleteSongs = useCifraStore((s) => s.deleteSongs);
  const renameSongVersion = useCifraStore((s) => s.renameSongVersion);
  const addSongToSetlist = useCifraStore((s) => s.addSongToSetlist);
  const addSongsToSetlist = useCifraStore((s) => s.addSongsToSetlist);
  const removeSongFromSetlist = useCifraStore((s) => s.removeSongFromSetlist);
  const removeSongsFromSetlist = useCifraStore((s) => s.removeSongsFromSetlist);
  const moveSongsBetweenSetlists = useCifraStore((s) => s.moveSongsBetweenSetlists);
  const reorderSongInSetlist = useCifraStore((s) => s.reorderSongInSetlist);
  const switchSetlistEntryVersion = useCifraStore((s) => s.switchSetlistEntryVersion);
  const addSetlist = useCifraStore((s) => s.addSetlist);
  const duplicateSetlist = useCifraStore((s) => s.duplicateSetlist);
  const renameSetlist = useCifraStore((s) => s.renameSetlist);
  const moveSetlistOrder = useCifraStore((s) => s.moveSetlistOrder);
  const reorderSetlist = useCifraStore((s) => s.reorderSetlist);
  const toggleSetlistPinned = useCifraStore((s) => s.toggleSetlistPinned);
  const toggleSetlistArchived = useCifraStore((s) => s.toggleSetlistArchived);
  const toggleSetlistCollapse = useCifraStore((s) => s.toggleSetlistCollapse);
  const deleteSetlist = useCifraStore((s) => s.deleteSetlist);
  const setPlaylistEntryKey = useCifraStore((s) => s.setPlaylistEntryKey);
  const importCifraBundle = useCifraStore((s) => s.importCifraBundle);
  const toggleSidebarExpanded = useCifraStore((s) => s.toggleSidebarExpanded);
  const setSidebarNavActive = useCifraStore((s) => s.setSidebarNavActive);
  const setDuplicateModalOpen = useCifraStore((s) => s.setDuplicateModalOpen);
  const showToast = useCifraStore((s) => s.showToast);

  const allSongsFilterArtist = useSettingsStore((s) => s.allSongsFilterArtist);
  const allSongsFilterGenre = useSettingsStore((s) => s.allSongsFilterGenre);
  const allSongsFilterKey = useSettingsStore((s) => s.allSongsFilterKey);
  const allSongsFilterAudio = useSettingsStore((s) => s.allSongsFilterAudio);
  const allSongsFilterOrphan = useSettingsStore((s) => s.allSongsFilterOrphan);
  const allSongsFilterMultiVersion = useSettingsStore((s) => s.allSongsFilterMultiVersion);
  const allSongsSortBy = useSettingsStore((s) => s.allSongsSortBy);
  const allSongsSortDir = useSettingsStore((s) => s.allSongsSortDir);
  const sidebarWidth = useSettingsStore((s) => s.sidebarWidth);
  const lastViewedBySongId = useSettingsStore((s) => s.lastViewedBySongId);
  const setSidebarWidth = useSettingsStore((s) => s.setSidebarWidth);
  const setAllSongsFilterArtist = useSettingsStore((s) => s.setAllSongsFilterArtist);
  const setAllSongsFilterGenre = useSettingsStore((s) => s.setAllSongsFilterGenre);
  const setAllSongsFilterKey = useSettingsStore((s) => s.setAllSongsFilterKey);
  const setAllSongsFilterAudio = useSettingsStore((s) => s.setAllSongsFilterAudio);
  const setAllSongsFilterOrphan = useSettingsStore((s) => s.setAllSongsFilterOrphan);
  const setAllSongsFilterMultiVersion = useSettingsStore((s) => s.setAllSongsFilterMultiVersion);
  const setAllSongsSortBy = useSettingsStore((s) => s.setAllSongsSortBy);
  const toggleAllSongsSortDir = useSettingsStore((s) => s.toggleAllSongsSortDir);
  const resetAllSongsFilters = useSettingsStore((s) => s.resetAllSongsFilters);

  const isExpanded = resizable && sidebarExpanded;

  const tab = useSettingsStore((s) => s.sidebarTab);
  const setTab = useSettingsStore((s) => s.setSidebarTab);
  const allQuery = useSettingsStore((s) => s.sidebarAllQuery);
  const setAllQuery = useSettingsStore((s) => s.setSidebarAllQuery);
  const setlistQuery = useSettingsStore((s) => s.sidebarSetlistQuery);
  const setSetlistQuery = useSettingsStore((s) => s.setSidebarSetlistQuery);
  const searchActiveSetlistOnly = useSettingsStore((s) => s.sidebarSearchActiveSetlistOnly);
  const setSearchActiveSetlistOnly = useSettingsStore((s) => s.setSidebarSearchActiveSetlistOnly);
  const archivedOpen = useSettingsStore((s) => s.sidebarArchivedOpen);
  const setArchivedOpen = useSettingsStore((s) => s.setSidebarArchivedOpen);
  const extraFiltersOpen = useSettingsStore((s) => s.sidebarExtraFiltersOpen);
  const setExtraFiltersOpen = useSettingsStore((s) => s.setSidebarExtraFiltersOpen);
  const setlistVisibleCounts = useSettingsStore((s) => s.sidebarSetlistVisibleCounts);
  const setSetlistVisibleCounts = useSettingsStore((s) => s.setSidebarSetlistVisibleCounts);
  const allVisibleGroupCount = useSettingsStore((s) => s.sidebarAllVisibleGroupCount);
  const setAllVisibleGroupCount = useSettingsStore((s) => s.setSidebarAllVisibleGroupCount);
  const [hydratedFullList, setHydratedFullList] = useState(false);
  const deferredAllQuery = useDeferredValue(allQuery);
  const deferredSetlistQuery = useDeferredValue(setlistQuery);

  // Two-frame progressive mount: paint the drawer + first ~24 song rows immediately on Frame 1,
  // then expand to the full page size in a low-priority transition on Frame 2 without jank!
  useEffect(() => {
    if (hydratedFullList) return;
    if (typeof requestAnimationFrame !== 'function') {
      setHydratedFullList(true);
      return;
    }
    const rafId = requestAnimationFrame(() => {
      startTransition(() => {
        setHydratedFullList(true);
      });
    });
    return () => cancelAnimationFrame(rafId);
  }, [hydratedFullList]);

  // Batch Selection Mode (works in both "Todas as músicas" and "Setlists", + Ctrl/Cmd+Click)
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedAllIds, setSelectedAllIds] = useState<string[]>([]);
  const [lastSelectedAllId, setLastSelectedAllId] = useState<string | null>(null);
  const [selectedSetlistScope, setSelectedSetlistScope] = useState<{
    setlistId: string;
    songIds: string[];
    lastSongId: string | null;
  } | null>(null);

  // Inline version rename in "Todas as músicas"
  const [editingVersionSongId, setEditingVersionSongId] = useState<string | null>(null);
  const [editingVersionDraft, setEditingVersionDraft] = useState('');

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
    canMoveUp: boolean;
    canMoveDown: boolean;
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

  // Internal setlist reorder drag state
  const [dragState, setDragState] = useState<{ setlistId: string; fromIdx: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    setlistId: string;
    index: number;
    position: 'above' | 'below';
  } | null>(null);

  // Cross-column drag state (Todas as músicas -> Setlists)
  const [libraryDragSongIds, setLibraryDragSongIds] = useState<string[] | null>(null);
  const [libraryDropSetlistId, setLibraryDropSetlistId] = useState<string | null>(null);

  // Setlist (playlist) reorder drag state (click+drag & touch pointer drag)
  const [setlistDrag, setSetlistDrag] = useState<{
    setlistId: string;
    bucket: 'pinned' | 'active' | 'archived';
    fromIdx: number;
  } | null>(null);
  const [setlistDropTarget, setSetlistDropTarget] = useState<{
    setlistId: string;
    position: 'above' | 'below';
  } | null>(null);
  const setlistPointerDragRef = useRef<{
    pointerId: number;
    setlistId: string;
    bucket: 'pinned' | 'active' | 'archived';
    targetSetlistId: string | null;
    position: 'above' | 'below';
    moved: boolean;
    startY: number;
    lastClientY: number;
    autoScrollRaf: number | null;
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

  const libraryPointerDragRef = useRef<{
    pointerId: number;
    songIds: string[];
    moved: boolean;
    startX: number;
    startY: number;
    targetHeaderSetlistId: string | null;
    targetCard: { setlistId: string; idx: number; pos: 'above' | 'below' } | null;
  } | null>(null);

  const setlistsScrollRef = useRef<HTMLDivElement | null>(null);
  const allSongsScrollRef = useRef<HTMLDivElement | null>(null);
  const restoringScrollRef = useRef(false);
  const scrollDirtyRef = useRef<{ setlists: boolean; all: boolean }>({
    setlists: false,
    all: false,
  });
  const latestScrollTopRef = useRef<{ setlists: number; all: number }>({
    setlists: useSettingsStore.getState().sidebarSetlistsScrollTop,
    all: useSettingsStore.getState().sidebarAllSongsScrollTop,
  });

  // Restore saved scroll positions seamlessly on mount, tab switch, and after 2-frame hydration
  useLayoutEffect(() => {
    const { sidebarSetlistsScrollTop, sidebarAllSongsScrollTop } = useSettingsStore.getState();
    latestScrollTopRef.current = {
      setlists: sidebarSetlistsScrollTop,
      all: sidebarAllSongsScrollTop,
    };
    restoringScrollRef.current = true;
    if (setlistsScrollRef.current) {
      setlistsScrollRef.current.scrollTop = sidebarSetlistsScrollTop;
    }
    if (allSongsScrollRef.current) {
      allSongsScrollRef.current.scrollTop = sidebarAllSongsScrollTop;
    }
    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => {
            restoringScrollRef.current = false;
          })
        : null;
    if (raf === null) {
      restoringScrollRef.current = false;
    }
    return () => {
      if (raf !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(raf);
      }
      restoringScrollRef.current = false;
    };
  }, [tab, isExpanded, hydratedFullList]);

  // Flush remembered scroll positions to localStorage cleanly on Sidebar unmount
  useEffect(() => {
    return () => {
      const store = useSettingsStore.getState();
      if (scrollDirtyRef.current.setlists) {
        store.setSidebarScrollTop('setlists', latestScrollTopRef.current.setlists, true);
      }
      if (scrollDirtyRef.current.all) {
        store.setSidebarScrollTop('all', latestScrollTopRef.current.all, true);
      }
    };
  }, []);
  const bundleInputRef = useRef<HTMLInputElement | null>(null);
  const importMenuRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const versionInputRef = useRef<HTMLInputElement | null>(null);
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

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelectedAllIds([]);
    setLastSelectedAllId(null);
    setSelectedSetlistScope(null);
  };

  const stopPointerDragAutoScroll = () => {
    const pd = pointerDragRef.current;
    if (pd && pd.autoScrollRaf !== null) {
      cancelAnimationFrame(pd.autoScrollRaf);
      pd.autoScrollRaf = null;
    }
    const spd = setlistPointerDragRef.current;
    if (spd && spd.autoScrollRaf !== null) {
      cancelAnimationFrame(spd.autoScrollRaf);
      spd.autoScrollRaf = null;
    }
  };

  useEffect(() => {
    return () => stopPointerDragAutoScroll();
  }, []);

  // Escape exits batch selection mode when no floating modal/menu is intercepting
  useEffect(() => {
    if (!selectionMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        exitSelectionMode();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectionMode]);

  // Prune deleted songs from active batch selections (skip O(N) Set build when nothing is selected)
  useEffect(() => {
    if (selectedAllIds.length === 0 && !selectedSetlistScope) return;
    const validIds = new Set(songs.map((s) => s.id));
    setSelectedAllIds((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
    setSelectedSetlistScope((prev) => {
      if (!prev) return null;
      const sl = setlists.find((s) => s.id === prev.setlistId);
      if (!sl) return null;
      const inSl = new Set((sl.entries ?? []).map((e) => e.songId));
      const nextIds = prev.songIds.filter((id) => validIds.has(id) && inSl.has(id));
      if (nextIds.length === prev.songIds.length) return prev;
      return nextIds.length > 0 ? { ...prev, songIds: nextIds } : null;
    });
  }, [songs, setlists, selectedAllIds.length, selectedSetlistScope]);

  useEffect(() => {
    if (!activeSetlistId) {
      setSearchActiveSetlistOnly(false);
    }
  }, [activeSetlistId]);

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
    if (editingVersionSongId) {
      versionInputRef.current?.focus();
      versionInputRef.current?.select();
    }
  }, [editingVersionSongId]);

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

  // Measure actual rendered height/width of floating popovers and clamp synchronously before paint
  // so menus opened near the bottom/right edge are NEVER clipped outside the viewport.
  useLayoutEffect(() => {
    if (!setlistMenu || !setlistMenuRef.current) return;
    const rect = setlistMenuRef.current.getBoundingClientRect();
    const vh = window.innerHeight || 640;
    const vw = window.innerWidth || 360;
    const clampedTop = Math.max(8, Math.min(setlistMenu.top, vh - rect.height - 8));
    const clampedLeft = Math.max(8, Math.min(setlistMenu.left, vw - rect.width - 8));
    if (Math.abs(clampedTop - setlistMenu.top) >= 1 || Math.abs(clampedLeft - setlistMenu.left) >= 1) {
      setSetlistMenu((prev) => (prev ? { ...prev, top: clampedTop, left: clampedLeft } : null));
    }
  }, [setlistMenu]);

  useLayoutEffect(() => {
    if (!songActionMenu || !songActionMenuRef.current) return;
    const rect = songActionMenuRef.current.getBoundingClientRect();
    const vh = window.innerHeight || 640;
    const vw = window.innerWidth || 360;
    const clampedTop = Math.max(8, Math.min(songActionMenu.top, vh - rect.height - 8));
    const clampedLeft = Math.max(8, Math.min(songActionMenu.left, vw - rect.width - 8));
    if (
      Math.abs(clampedTop - songActionMenu.top) >= 1 ||
      Math.abs(clampedLeft - songActionMenu.left) >= 1
    ) {
      setSongActionMenu((prev) => (prev ? { ...prev, top: clampedTop, left: clampedLeft } : null));
    }
  }, [songActionMenu]);

  useLayoutEffect(() => {
    if (!versionMenu || !versionMenuRef.current) return;
    const rect = versionMenuRef.current.getBoundingClientRect();
    const vh = window.innerHeight || 640;
    const vw = window.innerWidth || 360;
    const clampedTop = Math.max(8, Math.min(versionMenu.top, vh - rect.height - 8));
    const clampedLeft = Math.max(8, Math.min(versionMenu.left, vw - rect.width - 8));
    if (Math.abs(clampedTop - versionMenu.top) >= 1 || Math.abs(clampedLeft - versionMenu.left) >= 1) {
      setVersionMenu((prev) => (prev ? { ...prev, top: clampedTop, left: clampedLeft } : null));
    }
  }, [versionMenu]);

  useLayoutEffect(() => {
    if (!keyPicker || !keyPickerRef.current) return;
    const rect = keyPickerRef.current.getBoundingClientRect();
    const vh = window.innerHeight || 640;
    const vw = window.innerWidth || 360;
    const clampedTop = Math.max(8, Math.min(keyPicker.top, vh - rect.height - 8));
    const clampedLeft = Math.max(8, Math.min(keyPicker.left, vw - rect.width - 8));
    if (Math.abs(clampedTop - keyPicker.top) >= 1 || Math.abs(clampedLeft - keyPicker.left) >= 1) {
      setKeyPicker((prev) => (prev ? { ...prev, top: clampedTop, left: clampedLeft } : null));
    }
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

  const startRenameVersion = (song: SongDocument, fallbackLabel: string) => {
    setEditingVersionSongId(song.id);
    setEditingVersionDraft(song.meta.version?.trim() || fallbackLabel);
  };

  const commitRenameVersion = () => {
    if (!editingVersionSongId) return;
    renameSongVersion(editingVersionSongId, editingVersionDraft);
    setEditingVersionSongId(null);
  };

  const normalizedAllQ = deferredAllQuery.trim().toLowerCase();
  const normalizedSetlistQ = deferredSetlistQuery.trim().toLowerCase();
  const showAllSongsPane = isExpanded || tab === 'all';

  const matchesText = (s: SongDocument, q: string) => {
    if (!q) return true;
    const idx = getSongIndexMeta(s);
    return (
      idx.lowerTitle.includes(q) ||
      idx.lowerComposer.includes(q) ||
      idx.lowerGenre.includes(q) ||
      idx.lowerVersion.includes(q)
    );
  };

  // Module-level WeakMap-cached O(N) index (O(1) instant hit across Sidebar unmount/remount cycles!)
  const { songById, versionsByTitleKey, multiVersionTitleKeys, duplicateGroupCount } = useMemo(
    () => getLibrarySongIndex(songs),
    [songs],
  );

  const songSetlistMap = useMemo(() => buildSongSetlistMap(setlists), [setlists]);

  const partitionedSetlists = useMemo(
    () => partitionSetlistsForDisplay(setlists),
    [setlists],
  );

  // Reset per-setlist expanded page sizes ONLY when search query actually changes after mount
  const prevSetlistQueryRef = useRef(normalizedSetlistQ);
  useEffect(() => {
    if (prevSetlistQueryRef.current === normalizedSetlistQ) return;
    prevSetlistQueryRef.current = normalizedSetlistQ;
    setSetlistVisibleCounts({});
  }, [normalizedSetlistQ, setSetlistVisibleCounts]);

  const needFilterOptions =
    showAllSongsPane &&
    (extraFiltersOpen ||
      Boolean(allSongsFilterArtist) ||
      Boolean(allSongsFilterGenre) ||
      Boolean(allSongsFilterKey));

  const { artistOptions, genreOptions, keyOptions } = useMemo(() => {
    if (!needFilterOptions) {
      return {
        artistOptions: [{ value: '', label: 'Todos artistas' }],
        genreOptions: [{ value: '', label: 'Todos estilos' }],
        keyOptions: [{ value: '', label: 'Todos os tons' }],
      };
    }
    const artistMap = new Map<string, string>();
    const genreMap = new Map<string, string>();
    const keySet = new Set<string>();
    let hasEmptyArtist = false;
    let hasEmptyGenre = false;

    for (const s of songs) {
      const idx = getSongIndexMeta(s);
      if (!idx.artistLabel) {
        hasEmptyArtist = true;
      } else if (!artistMap.has(idx.artistKey)) {
        artistMap.set(idx.artistKey, idx.artistLabel);
      }

      if (!idx.genreLabel) {
        hasEmptyGenre = true;
      } else if (!genreMap.has(idx.genreKey)) {
        genreMap.set(idx.genreKey, idx.genreLabel);
      }

      const k = getSongWrittenKey(s).label;
      if (k) keySet.add(k);
    }

    const sortedArtists = Array.from(artistMap.entries())
      .sort((a, b) => PT_BR_COLLATOR.compare(a[1], b[1]))
      .map(([value, label]) => ({ value, label }));
    if (hasEmptyArtist) sortedArtists.push({ value: '__none__', label: 'Sem artista' });

    const sortedGenres = Array.from(genreMap.entries())
      .sort((a, b) => PT_BR_COLLATOR.compare(a[1], b[1]))
      .map(([value, label]) => ({ value, label }));
    if (hasEmptyGenre) sortedGenres.push({ value: '__none__', label: 'Sem estilo' });

    const sortedKeys = Array.from(keySet)
      .sort((a, b) => EN_COLLATOR.compare(a, b))
      .map((label) => ({ value: label, label }));

    return {
      artistOptions: [{ value: '', label: 'Todos artistas' }, ...sortedArtists],
      genreOptions: [{ value: '', label: 'Todos estilos' }, ...sortedGenres],
      keyOptions: [{ value: '', label: 'Todos os tons' }, ...sortedKeys],
    };
  }, [songs, needFilterOptions]);

  const activeArtistFilter = useMemo(() => {
    if (!allSongsFilterArtist) return '';
    return artistOptions.some((o) => o.value === allSongsFilterArtist) ? allSongsFilterArtist : '';
  }, [allSongsFilterArtist, artistOptions]);

  const activeGenreFilter = useMemo(() => {
    if (!allSongsFilterGenre) return '';
    return genreOptions.some((o) => o.value === allSongsFilterGenre) ? allSongsFilterGenre : '';
  }, [allSongsFilterGenre, genreOptions]);

  const activeKeyFilter = useMemo(() => {
    if (!allSongsFilterKey) return '';
    return keyOptions.some((o) => o.value === allSongsFilterKey) ? allSongsFilterKey : '';
  }, [allSongsFilterKey, keyOptions]);

  const totalActiveFilterCount =
    (activeArtistFilter ? 1 : 0) +
    (activeGenreFilter ? 1 : 0) +
    (activeKeyFilter ? 1 : 0) +
    (allSongsFilterAudio ? 1 : 0) +
    (allSongsFilterOrphan ? 1 : 0) +
    (allSongsFilterMultiVersion ? 1 : 0);

  const hasAnyAllSongsFilter = totalActiveFilterCount > 0;

  // Only invalidate sorting on song clicks when actually sorting by "Última visualizada"
  const effectiveLastViewed =
    allSongsSortBy === 'lastViewed' ? lastViewedBySongId : EMPTY_LAST_VIEWED;

  const filteredAllSongs = useMemo(() => {
    if (!showAllSongsPane) return EMPTY_SONGS;
    const dir = allSongsSortDir === 'desc' ? -1 : 1;

    const filtered = songs.filter((s) => {
      const idx = getSongIndexMeta(s);
      if (normalizedAllQ) {
        if (
          !idx.lowerTitle.includes(normalizedAllQ) &&
          !idx.lowerComposer.includes(normalizedAllQ) &&
          !idx.lowerGenre.includes(normalizedAllQ) &&
          !idx.lowerVersion.includes(normalizedAllQ)
        ) {
          return false;
        }
      }
      if (activeArtistFilter) {
        if (activeArtistFilter === '__none__') {
          if (idx.artistKey !== '') return false;
        } else if (idx.artistKey !== activeArtistFilter) {
          return false;
        }
      }
      if (activeGenreFilter) {
        if (activeGenreFilter === '__none__') {
          if (idx.genreKey !== '') return false;
        } else if (idx.genreKey !== activeGenreFilter) {
          return false;
        }
      }
      if (activeKeyFilter) {
        if (getSongWrittenKey(s).label !== activeKeyFilter) return false;
      }
      if (allSongsFilterAudio) {
        const st = idx.audioStatus;
        if (allSongsFilterAudio === 'has-audio' && st === 'none') return false;
        if (allSongsFilterAudio === 'synced' && st !== 'synced') return false;
        if (allSongsFilterAudio === 'no-audio' && st !== 'none') return false;
      }
      if (allSongsFilterOrphan) {
        if ((songSetlistMap.get(s.id)?.length ?? 0) > 0) return false;
      }
      if (allSongsFilterMultiVersion) {
        if (!idx.normTitle || !multiVersionTitleKeys.has(idx.normTitle)) return false;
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
      const titleCmp = PT_BR_COLLATOR.compare(a.meta.title || '', b.meta.title || '');

      if (allSongsSortBy === 'alpha') {
        return titleCmp * dir;
      }

      if (allSongsSortBy === 'bpm') {
        const ba = bpmById?.get(a.id) ?? null;
        const bb = bpmById?.get(b.id) ?? null;
        const hasA = ba !== null && ba > 0;
        const hasB = bb !== null && bb > 0;
        if (!hasA && !hasB) return titleCmp;
        if (!hasA) return 1;
        if (!hasB) return -1;
        if (ba !== bb) return (ba - bb) * dir;
        return titleCmp;
      }

      if (allSongsSortBy === 'lastViewed') {
        const va = effectiveLastViewed[a.id] ?? 0;
        const vb = effectiveLastViewed[b.id] ?? 0;
        const hasA = va > 0;
        const hasB = vb > 0;
        if (!hasA && !hasB) return titleCmp;
        if (!hasA) return 1;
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
  }, [
    showAllSongsPane,
    songs,
    normalizedAllQ,
    activeArtistFilter,
    activeGenreFilter,
    activeKeyFilter,
    allSongsFilterAudio,
    allSongsFilterOrphan,
    allSongsFilterMultiVersion,
    songSetlistMap,
    multiVersionTitleKeys,
    allSongsSortBy,
    allSongsSortDir,
    effectiveLastViewed,
  ]);

  // Group filteredAllSongs by normalized title preserving sort order
  const allSongsGroups = useMemo(() => {
    if (!showAllSongsPane) return [];
    const groups: Array<{ key: string; title: string; items: SongDocument[] }> = [];
    const byKey = new Map<string, { key: string; title: string; items: SongDocument[] }>();
    for (const song of filteredAllSongs) {
      const k = getSongIndexMeta(song).normTitle || `__id_${song.id}`;
      let grp = byKey.get(k);
      if (!grp) {
        grp = { key: k, title: song.meta.title || 'Sem Título', items: [] };
        byKey.set(k, grp);
        groups.push(grp);
      }
      grp.items.push(song);
    }
    return groups;
  }, [filteredAllSongs, showAllSongsPane]);

  // New filter/search result -> restart progressive rendering from the top (skip initial mount to preserve scroll!)
  const prevAllResultSigRef = useRef<string | null>(null);
  const allResultSig = `${filteredAllSongs.length}:${filteredAllSongs[0]?.id ?? ''}:${allQuery}:${allSongsFilterArtist}:${allSongsFilterGenre}:${allSongsFilterKey}:${allSongsFilterAudio}:${allSongsFilterOrphan}:${allSongsFilterMultiVersion}:${allSongsSortBy}:${allSongsSortDir}`;
  useEffect(() => {
    if (!showAllSongsPane) return;
    if (prevAllResultSigRef.current === null) {
      prevAllResultSigRef.current = allResultSig;
      return;
    }
    if (prevAllResultSigRef.current === allResultSig) return;
    prevAllResultSigRef.current = allResultSig;
    setAllVisibleGroupCount(ALL_SONGS_PAGE_SIZE);
  }, [allResultSig, showAllSongsPane, setAllVisibleGroupCount]);

  // Flat visible order of song IDs in "Todas as músicas" for Shift+Click range selection & Select All
  const visibleAllSongIds = useMemo(
    () => allSongsGroups.flatMap((g) => g.items.map((s) => s.id)),
    [allSongsGroups],
  );

  // Select a song from the Sidebar and hand ArrowUp/ArrowDown focus to the Sidebar song list
  const selectSongFromSidebar = (songId: string, setlistId: string | null) => {
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (activeEl instanceof HTMLElement) {
      const tag = activeEl.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || activeEl.isContentEditable) {
        activeEl.blur();
      }
    }
    selectSong(songId, setlistId);
    setSidebarNavActive(true);
  };

  // Register ArrowUp / ArrowDown song stepper for both Setlists and "Todas as músicas"
  const sidebarStepperStateRef = useRef<() => boolean>(() => false);
  const sidebarStepHandlerRef = useRef<(delta: -1 | 1) => boolean>(() => false);
  sidebarStepperStateRef.current = () =>
    Boolean(
      keyPicker ||
        versionMenu ||
        setlistMenu ||
        songActionMenu ||
        pendingDelete ||
        editingSetlistId ||
        editingVersionSongId ||
        irealPasteOpen,
    );

  sidebarStepHandlerRef.current = (delta: -1 | 1): boolean => {
    if (sidebarStepperStateRef.current()) return true;

    const scrollCardIntoView = (selector: string) => {
      if (typeof document === 'undefined') return;
      requestAnimationFrame(() => {
        const el = document.querySelector(selector);
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest' });
        }
      });
    };

    // Case 1: Active song was chosen in a Setlist (or Setlists pane is the only visible pane)
    if (activeSetlistId !== null) {
      const sl = setlists.find((s) => s.id === activeSetlistId);
      if (sl) {
        const allEntries = getSetlistEntries(sl, songs, songById);
        const titleMatchesQ =
          normalizedSetlistQ.length > 0 && sl.name.toLowerCase().includes(normalizedSetlistQ);
        const filteredEntries =
          !normalizedSetlistQ || titleMatchesQ
            ? allEntries
            : allEntries.filter(({ song }) => matchesText(song, normalizedSetlistQ));

        if (filteredEntries.length === 0) return true;
        const curIdx = filteredEntries.findIndex((e) => e.song.id === activeSongId);
        const nextIdx =
          curIdx === -1
            ? 0
            : Math.max(0, Math.min(filteredEntries.length - 1, curIdx + delta));
        const nextSongId = filteredEntries[nextIdx].song.id;
        if (nextSongId !== activeSongId) {
          selectSong(nextSongId, sl.id);
        }
        setSidebarNavActive(true);
        const curLimit = setlistVisibleCounts[sl.id] ?? SETLIST_PAGE_SIZE;
        if (nextIdx >= curLimit) {
          setSetlistVisibleCounts((prev) => ({
            ...prev,
            [sl.id]: Math.max(prev[sl.id] ?? SETLIST_PAGE_SIZE, nextIdx + 25),
          }));
        }
        scrollCardIntoView(`[data-testid="setlist-song-card-${sl.id}-${nextSongId}"]`);
        return true;
      }
    }

    // Case 2: Active song is in "Todas as músicas"
    if (showAllSongsPane && visibleAllSongIds.length > 0) {
      const curIdx = visibleAllSongIds.indexOf(activeSongId);
      const nextIdx =
        curIdx === -1
          ? 0
          : Math.max(0, Math.min(visibleAllSongIds.length - 1, curIdx + delta));
      const nextSongId = visibleAllSongIds[nextIdx];
      if (nextSongId !== activeSongId || activeSetlistId !== null) {
        selectSong(nextSongId, null);
      }
      setSidebarNavActive(true);
      const groupIdx = allSongsGroups.findIndex((g) => g.items.some((s) => s.id === nextSongId));
      if (groupIdx >= allVisibleGroupCount) {
        setAllVisibleGroupCount(groupIdx + 25);
      }
      scrollCardIntoView(
        `[data-testid="all-song-card-${nextSongId}"], [data-testid="all-song-version-${nextSongId}"]`,
      );
      return true;
    }

    return false;
  };

  useEffect(() => {
    return registerSidebarSongStepper((delta) => sidebarStepHandlerRef.current(delta));
  }, []);

  const selectedAllIdSet = useMemo(() => new Set(selectedAllIds), [selectedAllIds]);
  const selectedSetlistIdSet = useMemo(
    () => new Set(selectedSetlistScope?.songIds ?? []),
    [selectedSetlistScope],
  );

  const handleToggleAllSongSelection = (songId: string, shiftKey: boolean) => {
    setSelectionMode(true);
    if (shiftKey && lastSelectedAllId) {
      const start = visibleAllSongIds.indexOf(lastSelectedAllId);
      const end = visibleAllSongIds.indexOf(songId);
      if (start !== -1 && end !== -1) {
        const [lo, hi] = start < end ? [start, end] : [end, start];
        const range = visibleAllSongIds.slice(lo, hi + 1);
        setSelectedAllIds((prev) => Array.from(new Set([...prev, ...range])));
        setLastSelectedAllId(songId);
        return;
      }
    }
    setSelectedAllIds((prev) =>
      prev.includes(songId) ? prev.filter((id) => id !== songId) : [...prev, songId],
    );
    setLastSelectedAllId(songId);
  };

  const handleToggleSetlistSongSelection = (
    setlistId: string,
    songId: string,
    visibleIdsInSetlist: string[],
    shiftKey: boolean,
  ) => {
    setSelectionMode(true);
    setSelectedSetlistScope((prev) => {
      if (!prev || prev.setlistId !== setlistId) {
        return { setlistId, songIds: [songId], lastSongId: songId };
      }
      if (shiftKey && prev.lastSongId) {
        const start = visibleIdsInSetlist.indexOf(prev.lastSongId);
        const end = visibleIdsInSetlist.indexOf(songId);
        if (start !== -1 && end !== -1) {
          const [lo, hi] = start < end ? [start, end] : [end, start];
          const range = visibleIdsInSetlist.slice(lo, hi + 1);
          return {
            setlistId,
            songIds: Array.from(new Set([...prev.songIds, ...range])),
            lastSongId: songId,
          };
        }
      }
      const exists = prev.songIds.includes(songId);
      const nextIds = exists
        ? prev.songIds.filter((id) => id !== songId)
        : [...prev.songIds, songId];
      return { setlistId, songIds: nextIds, lastSongId: songId };
    });
  };

  const extractDraggedLibrarySongIds = (e: React.DragEvent): string[] | null => {
    if (libraryDragSongIds && libraryDragSongIds.length > 0) {
      return libraryDragSongIds;
    }
    try {
      const raw = e.dataTransfer?.getData(LIBRARY_DRAG_MIME);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.filter((x): x is string => typeof x === 'string');
      }
    } catch {
      // Ignore parse errors
    }
    return null;
  };

  const isLibraryDragActive = (e: React.DragEvent): boolean => {
    if (libraryDragSongIds && libraryDragSongIds.length > 0) return true;
    try {
      return Array.from(e.dataTransfer?.types ?? []).includes(LIBRARY_DRAG_MIME);
    } catch {
      return false;
    }
  };

  const clearAllDragStates = () => {
    setDragState(null);
    setDropTarget(null);
    setLibraryDragSongIds(null);
    setLibraryDropSetlistId(null);
  };

  const handleLibraryDropOntoSetlist = (
    setlistId: string,
    songIds: string[],
    insertIndex?: number,
  ) => {
    if (songIds.length === 0) return;
    addSongsToSetlist(setlistId, songIds, insertIndex);
    if (songIds.length > 1 && selectedAllIds.length > 0) {
      setSelectedAllIds([]);
      setLastSelectedAllId(null);
    }
    clearAllDragStates();
  };

  const resolveCrossColumnPointerTarget = (clientX: number, clientY: number) => {
    if (typeof document.elementFromPoint === 'function') {
      const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      const cardEl = el?.closest('[data-setlist-card="true"]') as HTMLElement | null;
      if (cardEl && cardEl.dataset.setlistId && cardEl.dataset.setlistIndex !== undefined) {
        const idx = Number(cardEl.dataset.setlistIndex);
        if (!Number.isNaN(idx)) {
          const rect = cardEl.getBoundingClientRect();
          const pos: 'above' | 'below' =
            clientY < rect.top + rect.height / 2 ? 'above' : 'below';
          return {
            headerSetlistId: null,
            card: { setlistId: cardEl.dataset.setlistId, idx, pos },
          };
        }
      }
      const headerEl = el?.closest('[data-setlist-drop-header]') as HTMLElement | null;
      if (headerEl?.dataset.setlistDropHeader) {
        return { headerSetlistId: headerEl.dataset.setlistDropHeader, card: null };
      }
    }
    return { headerSetlistId: null, card: null };
  };

  const handleExportSetlistPdf = async (sl: Setlist) => {
    const entries = getSetlistEntries(sl, songs, songById);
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
    const entries = getSetlistEntries(sl, songs, songById);
    if (entries.length === 0) {
      showToast('Setlist vazia.');
      return;
    }
    const json = serializeSetlistBundle(sl, songs);
    const safeName = sanitizeExportFilename(sl.name, 'Setlist');
    triggerDownload(json, `${safeName}.cifra`, 'application/json');
    showToast(`Arquivo "${safeName}.cifra" exportado (${entries.length} músicas)!`);
  };

  const handleCopySetlistWhatsApp = async (sl: Setlist) => {
    const text = formatSetlistAsWhatsAppText(sl, songs);
    const ok = await copyTextToClipboard(text);
    showToast(
      ok
        ? `Repertório "${sl.name}" copiado para a área de transferência!`
        : 'Não foi possível copiar o repertório.',
    );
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
    if (!resizable || isExpanded || e.button !== 0) return;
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

  const renderAddSetlistMenu = (targetSong: SongDocument) => (
    <div
      role="menu"
      aria-label={`Adicionar ${targetSong.meta.title} a uma Setlist`}
      className="mt-1 rounded-xl bg-[#242424] p-1.5 shadow-xl ring-1 ring-white/15 space-y-0.5"
    >
      <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
        Adicionar à Setlist:
      </div>
      {setlists
        .filter((sl) => !sl.archived)
        .map((sl) => {
          const alreadyIn = Boolean(sl.entries?.some((e) => e.songId === targetSong.id));
          return (
            <button
              key={sl.id}
              type="button"
              disabled={alreadyIn}
              onClick={(e) => {
                e.stopPropagation();
                addSongToSetlist(sl.id, targetSong.id);
                setAddMenuSongId(null);
              }}
              className="flex w-full items-center justify-between rounded-lg px-2 py-1 text-left text-[11.5px] text-neutral-200 hover:bg-amber-400 hover:text-neutral-950 disabled:opacity-45 disabled:hover:bg-transparent disabled:hover:text-neutral-200 transition cursor-pointer"
            >
              <span className="truncate">{sl.name}</span>
              {alreadyIn && <span className="text-[9.5px] opacity-75">já está</span>}
            </button>
          );
        })}
    </div>
  );

  const renderSongIndicators = (song: SongDocument) => {
    const audioStatus = getSongAudioStatus(song);
    const memberSetlists = songSetlistMap.get(song.id) ?? [];
    if (audioStatus === 'none' && memberSetlists.length === 0) return null;
    return (
      <>
        {audioStatus !== 'none' && (
          <span
            data-testid={`song-audio-badge-${song.id}`}
            title={
              audioStatus === 'synced'
                ? 'Áudio sincronizado (Beat Sync)'
                : 'Áudio vinculado'
            }
            className={`inline-flex shrink-0 items-center ${
              audioStatus === 'synced' ? 'text-amber-300' : 'text-sky-300/80'
            }`}
          >
            <Headphones className="h-2.5 w-2.5" />
          </span>
        )}
        {memberSetlists.length > 0 && (
          <span
            data-testid={`song-setlists-badge-${song.id}`}
            title={`Nas setlists: ${memberSetlists.map((sl) => sl.name).join(', ')}`}
            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-white/8 px-1 py-0.2 text-[9px] font-medium text-neutral-300"
          >
            <ListMusic className="h-2.5 w-2.5 text-neutral-400" />
            <span>{memberSetlists.length}</span>
          </span>
        )}
      </>
    );
  };

  const buildLibraryDragProps = (song: SongDocument) => ({
    draggable: editingVersionSongId !== song.id,
    onDragStart: (e: React.DragEvent) => {
      const ids =
        selectedAllIdSet.has(song.id) && selectedAllIds.length > 1
          ? visibleAllSongIds.filter((id) => selectedAllIdSet.has(id))
          : [song.id];
      setLibraryDragSongIds(ids);
      setLibraryDropSetlistId(null);
      setDropTarget(null);
      try {
        e.dataTransfer.effectAllowed = 'copy';
        e.dataTransfer.setData(LIBRARY_DRAG_MIME, JSON.stringify(ids));
        e.dataTransfer.setData('text/plain', song.meta.title || 'Música');
      } catch {
        // Ignore synthetic event limitations
      }
    },
    onDragEnd: () => {
      clearAllDragStates();
    },
  });

  const renderLibraryTouchDragHandle = (song: SongDocument) => {
    if (!isExpanded) return null;
    return (
      <span
        title="Arraste para adicionar a uma setlist"
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse') return;
          e.stopPropagation();
          const ids =
            selectedAllIdSet.has(song.id) && selectedAllIds.length > 1
              ? visibleAllSongIds.filter((id) => selectedAllIdSet.has(id))
              : [song.id];
          try {
            e.currentTarget.setPointerCapture?.(e.pointerId);
          } catch {
            // Ignore
          }
          libraryPointerDragRef.current = {
            pointerId: e.pointerId,
            songIds: ids,
            moved: false,
            startX: e.clientX,
            startY: e.clientY,
            targetHeaderSetlistId: null,
            targetCard: null,
          };
          setLibraryDragSongIds(ids);
        }}
        onPointerMove={(e) => {
          const pd = libraryPointerDragRef.current;
          if (!pd || pd.pointerId !== e.pointerId) return;
          e.stopPropagation();
          if (!pd.moved && Math.hypot(e.clientX - pd.startX, e.clientY - pd.startY) >= 6) {
            pd.moved = true;
          }
          if (!pd.moved) return;
          const hit = resolveCrossColumnPointerTarget(e.clientX, e.clientY);
          pd.targetHeaderSetlistId = hit.headerSetlistId;
          pd.targetCard = hit.card;
          setLibraryDropSetlistId(hit.headerSetlistId);
          setDropTarget(
            hit.card
              ? { setlistId: hit.card.setlistId, index: hit.card.idx, position: hit.card.pos }
              : null,
          );
        }}
        onPointerUp={(e) => {
          const pd = libraryPointerDragRef.current;
          if (!pd || pd.pointerId !== e.pointerId) return;
          e.stopPropagation();
          libraryPointerDragRef.current = null;
          try {
            if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          } catch {
            // Ignore
          }
          if (pd.moved) {
            if (pd.targetCard) {
              const insertIdx =
                pd.targetCard.pos === 'below' ? pd.targetCard.idx + 1 : pd.targetCard.idx;
              handleLibraryDropOntoSetlist(pd.targetCard.setlistId, pd.songIds, insertIdx);
              return;
            }
            if (pd.targetHeaderSetlistId) {
              handleLibraryDropOntoSetlist(pd.targetHeaderSetlistId, pd.songIds);
              return;
            }
          }
          clearAllDragStates();
        }}
        onPointerCancel={() => {
          libraryPointerDragRef.current = null;
          clearAllDragStates();
        }}
        className="mr-1 hidden [@media(hover:none)]:inline-flex shrink-0 cursor-grab items-center rounded p-0.5 text-neutral-500 touch-none"
      >
        <svg viewBox="0 0 8 14" className="h-3 w-[7px]" fill="currentColor" aria-hidden="true">
          <circle cx="2" cy="2.5" r="1.15" />
          <circle cx="6" cy="2.5" r="1.15" />
          <circle cx="2" cy="7" r="1.15" />
          <circle cx="6" cy="7" r="1.15" />
          <circle cx="2" cy="11.5" r="1.15" />
          <circle cx="6" cy="11.5" r="1.15" />
        </svg>
      </span>
    );
  };

  const renderAllSongsPane = (standaloneHeader: boolean) => {
    const audioFilterLabelMap: Record<Exclude<AllSongsAudioFilter, ''>, string> = {
      'has-audio': 'Com áudio',
      synced: 'Sincronizado',
      'no-audio': 'Sem áudio',
    };

    return (
      <div
        data-testid="sidebar-pane-all"
        className="flex min-h-0 flex-1 flex-col"
      >
        {standaloneHeader && (
          <div className="mb-1.5 flex items-center justify-between gap-1.5 px-0.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-neutral-300">
              <Package className="h-3.5 w-3.5 text-amber-300" />
              <span>Todas as músicas ({songs.length})</span>
            </div>
            <span className="text-[10px] text-neutral-400">
              Arraste para uma setlist →
            </span>
          </div>
        )}

        {/* Search for Todas as músicas (in expanded mode each column has its own search) */}
        {standaloneHeader && (
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
            <input
              type="text"
              aria-label="Buscar em todas as músicas"
              value={allQuery}
              onChange={(e) => setAllQuery(e.target.value)}
              placeholder="Buscar na biblioteca..."
              className="w-full rounded-lg bg-[#292929] py-1.5 pl-8 pr-6 text-xs text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/5 focus:ring-amber-400/50"
            />
            {allQuery && (
              <button
                type="button"
                aria-label="Limpar busca"
                onClick={() => setAllQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {/* Filters & Sorting controls */}
        <div
          data-testid="all-songs-filter-bar"
          className="mb-2 space-y-1.5 rounded-xl bg-[#2a2a2a]/80 p-1.5 ring-1 ring-white/5"
        >
          <div className="flex items-center gap-1.5">
            <div className="min-w-0 flex-1">
              <AppSelect
                ariaLabel="Ordenar todas as músicas"
                value={allSongsSortBy}
                onChange={(val) => setAllSongsSortBy(val as AllSongsSortBy)}
                placement="bottom"
                align="left"
                menuWidthClass="w-[195px]"
                groups={[
                  {
                    label: 'Ordenar por',
                    options: [
                      { value: 'alpha', label: 'Ordem alfabética' },
                      { value: 'bpm', label: 'BPM' },
                      { value: 'lastViewed', label: 'Último acesso' },
                      { value: 'lastEdited', label: 'Última edição' },
                    ],
                  },
                ]}
                triggerClassName="flex h-7 [@media(hover:none)]:h-9 w-full items-center justify-between gap-1 rounded-lg bg-[#222222] px-2 text-[11px] text-neutral-200 outline-none ring-1 ring-white/5 hover:bg-[#333333] transition cursor-pointer"
              />
            </div>

            <button
              type="button"
              data-testid="all-songs-sort-dir-btn"
              title={
                allSongsSortBy === 'alpha'
                  ? allSongsSortDir === 'asc'
                    ? 'A → Z (clique para Z → A)'
                    : 'Z → A (clique para A → Z)'
                  : allSongsSortBy === 'bpm'
                    ? allSongsSortDir === 'asc'
                      ? 'Mais lenta → Mais rápida'
                      : 'Mais rápida → Mais lenta'
                    : allSongsSortDir === 'desc'
                      ? 'Mais recente primeiro'
                      : 'Mais antiga primeiro'
              }
              aria-label={
                allSongsSortDir === 'asc'
                  ? 'Ordenação crescente — inverter direção'
                  : 'Ordenação decrescente — inverter direção'
              }
              onClick={toggleAllSongsSortDir}
              className="flex h-7 w-7 [@media(hover:none)]:h-9 [@media(hover:none)]:w-9 shrink-0 items-center justify-center rounded-lg bg-[#222222] text-neutral-300 ring-1 ring-white/5 hover:bg-[#333333] hover:text-amber-300 transition cursor-pointer"
            >
              {allSongsSortDir === 'asc' ? (
                <ArrowUpNarrowWide className="h-3.5 w-3.5" />
              ) : (
                <ArrowDownWideNarrow className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              data-testid="all-songs-more-filters-btn"
              aria-expanded={extraFiltersOpen}
              title="Filtros (Artista, Estilo, Tom, Áudio, Sem setlist, Versões)"
              onClick={() => setExtraFiltersOpen(!extraFiltersOpen)}
              className={`relative flex h-7 [@media(hover:none)]:h-9 shrink-0 items-center gap-1 rounded-lg px-2 text-[10.5px] font-medium ring-1 transition cursor-pointer ${
                extraFiltersOpen || totalActiveFilterCount > 0
                  ? 'bg-amber-400/15 text-amber-200 ring-amber-400/40'
                  : 'bg-[#222222] text-neutral-300 ring-white/5 hover:bg-[#333333]'
              }`}
            >
              <Filter className="h-3 w-3" />
              <span className="hidden sm:inline">Filtros</span>
              {totalActiveFilterCount > 0 && (
                <span className="rounded-full bg-amber-400 px-1 text-[9px] font-bold text-neutral-950">
                  {totalActiveFilterCount}
                </span>
              )}
            </button>
          </div>

          {/* Collapsible unified filters drawer (Artista, Estilo, Tom, Áudio/Sync, Sem setlist, Múltiplas versões) */}
          {extraFiltersOpen && (
            <div
              data-testid="all-songs-extra-filters-panel"
              className="space-y-1.5 border-t border-white/8 pt-1.5"
            >
              <div className="grid grid-cols-2 gap-1.5">
                <AppSelect
                  ariaLabel="Filtrar por artista"
                  value={activeArtistFilter}
                  onChange={(val) => setAllSongsFilterArtist(val)}
                  placement="bottom"
                  align="left"
                  menuWidthClass="w-[220px]"
                  searchable
                  searchPlaceholder="Buscar artista..."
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
                  menuWidthClass="w-[205px]"
                  searchable
                  searchPlaceholder="Buscar estilo..."
                  groups={[{ label: 'Estilo', options: genreOptions }]}
                  triggerClassName={`flex h-7 [@media(hover:none)]:h-9 w-full items-center justify-between gap-1 rounded-lg px-2 text-[11px] outline-none ring-1 transition cursor-pointer ${
                    activeGenreFilter
                      ? 'bg-amber-400/15 text-amber-200 ring-amber-400/40'
                      : 'bg-[#222222] text-neutral-300 ring-white/5 hover:bg-[#333333]'
                  }`}
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <AppSelect
                  ariaLabel="Filtrar por tom"
                  value={activeKeyFilter}
                  onChange={(val) => setAllSongsFilterKey(val)}
                  placement="bottom"
                  align="left"
                  menuWidthClass="w-[150px] max-h-56 overflow-y-auto"
                  groups={[{ label: 'Tom escrito', options: keyOptions }]}
                  triggerClassName={`flex h-7 [@media(hover:none)]:h-9 w-full items-center justify-between gap-1 rounded-lg px-2 text-[11px] outline-none ring-1 transition cursor-pointer ${
                    activeKeyFilter
                      ? 'bg-amber-400/15 text-amber-200 ring-amber-400/40'
                      : 'bg-[#222222] text-neutral-300 ring-white/5 hover:bg-[#333333]'
                  }`}
                />
                <AppSelect
                  ariaLabel="Filtrar por áudio"
                  value={allSongsFilterAudio}
                  onChange={(val) => setAllSongsFilterAudio(val as AllSongsAudioFilter)}
                  placement="bottom"
                  align="right"
                  menuWidthClass="w-[165px]"
                  groups={[
                    {
                      label: 'Áudio',
                      options: [
                        { value: '', label: 'Qualquer áudio' },
                        { value: 'has-audio', label: 'Com áudio' },
                        { value: 'synced', label: 'Sincronizado' },
                        { value: 'no-audio', label: 'Sem áudio' },
                      ],
                    },
                  ]}
                  triggerClassName={`flex h-7 [@media(hover:none)]:h-9 w-full items-center justify-between gap-1 rounded-lg px-2 text-[11px] outline-none ring-1 transition cursor-pointer ${
                    allSongsFilterAudio
                      ? 'bg-amber-400/15 text-amber-200 ring-amber-400/40'
                      : 'bg-[#222222] text-neutral-300 ring-white/5 hover:bg-[#333333]'
                  }`}
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  data-testid="filter-orphan-toggle"
                  aria-pressed={allSongsFilterOrphan}
                  onClick={() => setAllSongsFilterOrphan(!allSongsFilterOrphan)}
                  className={`rounded-lg px-2 py-1 text-[10.5px] font-medium ring-1 transition cursor-pointer ${
                    allSongsFilterOrphan
                      ? 'bg-amber-400 text-neutral-950 ring-amber-300'
                      : 'bg-[#222222] text-neutral-300 ring-white/5 hover:bg-[#333333]'
                  }`}
                >
                  Sem setlist
                </button>
                <button
                  type="button"
                  data-testid="filter-multiversion-toggle"
                  aria-pressed={allSongsFilterMultiVersion}
                  onClick={() => setAllSongsFilterMultiVersion(!allSongsFilterMultiVersion)}
                  className={`rounded-lg px-2 py-1 text-[10.5px] font-medium ring-1 transition cursor-pointer ${
                    allSongsFilterMultiVersion
                      ? 'bg-amber-400 text-neutral-950 ring-amber-300'
                      : 'bg-[#222222] text-neutral-300 ring-white/5 hover:bg-[#333333]'
                  }`}
                >
                  Múltiplas versões
                </button>
              </div>
            </div>
          )}

          {/* Active filter chips + Clear button */}
          {hasAnyAllSongsFilter && (
            <div className="flex flex-wrap items-center justify-between gap-1 px-0.5 pt-0.5 text-[10px]">
              <div className="flex flex-wrap items-center gap-1 min-w-0">
                <span className="text-neutral-400">
                  {filteredAllSongs.length} de {songs.length}
                </span>
                {activeArtistFilter && (
                  <button
                    type="button"
                    onClick={() => setAllSongsFilterArtist('')}
                    className="inline-flex items-center gap-0.5 rounded-full bg-amber-400/15 px-1.5 py-0.2 text-[9.5px] text-amber-200 hover:bg-amber-400/25 cursor-pointer"
                  >
                    {artistOptions.find((o) => o.value === activeArtistFilter)?.label ?? activeArtistFilter}{' '}
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
                {activeGenreFilter && (
                  <button
                    type="button"
                    onClick={() => setAllSongsFilterGenre('')}
                    className="inline-flex items-center gap-0.5 rounded-full bg-amber-400/15 px-1.5 py-0.2 text-[9.5px] text-amber-200 hover:bg-amber-400/25 cursor-pointer"
                  >
                    {genreOptions.find((o) => o.value === activeGenreFilter)?.label ?? activeGenreFilter}{' '}
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
                {activeKeyFilter && (
                  <button
                    type="button"
                    onClick={() => setAllSongsFilterKey('')}
                    className="inline-flex items-center gap-0.5 rounded-full bg-amber-400/15 px-1.5 py-0.2 text-[9.5px] text-amber-200 hover:bg-amber-400/25 cursor-pointer"
                  >
                    Tom: {activeKeyFilter} <X className="h-2.5 w-2.5" />
                  </button>
                )}
                {allSongsFilterAudio && (
                  <button
                    type="button"
                    onClick={() => setAllSongsFilterAudio('')}
                    className="inline-flex items-center gap-0.5 rounded-full bg-amber-400/15 px-1.5 py-0.2 text-[9.5px] text-amber-200 hover:bg-amber-400/25 cursor-pointer"
                  >
                    {audioFilterLabelMap[allSongsFilterAudio]} <X className="h-2.5 w-2.5" />
                  </button>
                )}
                {allSongsFilterOrphan && (
                  <button
                    type="button"
                    onClick={() => setAllSongsFilterOrphan(false)}
                    className="inline-flex items-center gap-0.5 rounded-full bg-amber-400/15 px-1.5 py-0.2 text-[9.5px] text-amber-200 hover:bg-amber-400/25 cursor-pointer"
                  >
                    Sem setlist <X className="h-2.5 w-2.5" />
                  </button>
                )}
                {allSongsFilterMultiVersion && (
                  <button
                    type="button"
                    onClick={() => setAllSongsFilterMultiVersion(false)}
                    className="inline-flex items-center gap-0.5 rounded-full bg-amber-400/15 px-1.5 py-0.2 text-[9.5px] text-amber-200 hover:bg-amber-400/25 cursor-pointer"
                  >
                    Versões <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                data-testid="all-songs-clear-filters-btn"
                onClick={resetAllSongsFilters}
                className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-amber-300 hover:bg-amber-400/15 transition cursor-pointer"
              >
                <X className="h-2.5 w-2.5" />
                <span>Limpar filtros</span>
              </button>
            </div>
          )}

          {/* Review duplicate versions quick trigger when any multi-version group exists */}
          {duplicateGroupCount > 0 && (
            <button
              type="button"
              data-testid="open-duplicate-versions-btn"
              onClick={() => setDuplicateModalOpen(true)}
              className="flex w-full items-center justify-between gap-1.5 rounded-lg bg-[#232323] px-2 py-1 text-[10.5px] text-neutral-300 ring-1 ring-white/5 hover:bg-amber-400/15 hover:text-amber-200 hover:ring-amber-400/30 transition cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <Layers className="h-3 w-3 shrink-0 text-amber-300" />
                <span className="truncate">Revisar versões / duplicatas</span>
              </span>
              <span className="shrink-0 rounded-full bg-amber-400/20 px-1.5 py-0.2 text-[9.5px] font-semibold text-amber-300">
                {duplicateGroupCount}
              </span>
            </button>
          )}
        </div>

        {/* Scrollable "Todas as músicas" list */}
        <div
          ref={allSongsScrollRef}
          data-testid="sidebar-all-songs-scroll"
          className="min-h-0 flex-1 overflow-y-auto pr-0.5 space-y-1"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (!restoringScrollRef.current && hydratedFullList) {
              latestScrollTopRef.current.all = el.scrollTop;
              scrollDirtyRef.current.all = true;
              useSettingsStore.getState().setSidebarScrollTop('all', el.scrollTop);
            }
            if (
              allVisibleGroupCount < allSongsGroups.length &&
              el.scrollHeight - el.scrollTop - el.clientHeight < 600
            ) {
              setAllVisibleGroupCount((c) => c + ALL_SONGS_PAGE_SIZE);
            }
          }}
        >
          {filteredAllSongs.length === 0 ? (
            <div className="px-2 py-4 text-center text-xs italic text-neutral-500">
              Nenhuma música encontrada
            </div>
          ) : (
            allSongsGroups
              .slice(
                0,
                hydratedFullList
                  ? allVisibleGroupCount
                  : Math.min(allVisibleGroupCount, INITIAL_FRAME_SONG_BUDGET),
              )
              .map((group) => {
              if (group.items.length === 1) {
                const song = group.items[0];
                const active = song.id === activeSongId && activeSetlistId === null;
                const isSelected = selectedAllIdSet.has(song.id);
                const writtenKey = getSongWrittenKey(song);
                const showingMenu = addMenuSongId === song.id;
                const dragProps = buildLibraryDragProps(song);

                return (
                  <div key={song.id} className="relative sidebar-song-row">
                    <div
                      data-testid={`all-song-card-${song.id}`}
                      {...dragProps}
                      className={`group flex items-center justify-between rounded-lg px-2 py-1.5 [@media(hover:none)]:py-2 text-[12.5px] cursor-pointer transition ${
                        isSelected
                          ? 'bg-amber-400/18 text-amber-100 ring-1 ring-amber-400/50'
                          : active
                            ? 'bg-[#252525] text-amber-300 font-medium shadow-sm ring-1 ring-amber-400/25'
                            : song.id === activeSongId
                              ? 'bg-[#2c2c2c] text-neutral-100'
                              : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                      }`}
                      onClick={(e) => {
                        setAddMenuSongId(null);
                        if (selectionMode || e.ctrlKey || e.metaKey) {
                          e.preventDefault();
                          handleToggleAllSongSelection(song.id, e.shiftKey);
                          return;
                        }
                        selectSongFromSidebar(song.id, null);
                      }}
                    >
                      {selectionMode && (
                        <span className="mr-1.5 shrink-0 text-amber-300">
                          {isSelected ? (
                            <CheckSquare className="h-3.5 w-3.5" />
                          ) : (
                            <Square className="h-3.5 w-3.5 text-neutral-500" />
                          )}
                        </span>
                      )}
                      {renderLibraryTouchDragHandle(song)}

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
                          {renderSongIndicators(song)}
                          {(song.meta.composer || song.meta.version) && (
                            <span className="truncate">
                              {[song.meta.composer, song.meta.version].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </div>
                      </div>

                      {!selectionMode && (
                        <div className="flex items-center gap-0.5 shrink-0">
                          {setlists.some((sl) => !sl.archived) && (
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
                          <button
                            type="button"
                            data-testid={`all-song-duplicate-btn-${song.id}`}
                            title="Duplicar música"
                            aria-label={`Duplicar ${song.meta.title || 'Sem Título'}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setAddMenuSongId(null);
                              duplicateSong(song.id);
                            }}
                            className="rounded p-1 text-neutral-400 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-white/10 hover:text-sky-300 transition"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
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
                      )}
                    </div>

                    {showingMenu && renderAddSetlistMenu(song)}
                  </div>
                );
              }

              // Multiple versions with the same song title -> grouped card with version sub-items underneath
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
                      const isSelected = selectedAllIdSet.has(verSong.id);
                      const writtenKey = getSongWrittenKey(verSong);
                      const showingMenu = addMenuSongId === verSong.id;
                      const verLabel = verSong.meta.version?.trim() || `Versão ${vIdx + 1}`;
                      const isEditingVer = editingVersionSongId === verSong.id;
                      const dragProps = buildLibraryDragProps(verSong);

                      return (
                        <div key={verSong.id} className="relative">
                          <div
                            data-testid={`all-song-version-${verSong.id}`}
                            {...dragProps}
                            className={`group flex items-center justify-between rounded-lg px-2 py-1 text-[11.5px] cursor-pointer transition ${
                              isSelected
                                ? 'bg-amber-400/18 text-amber-100 ring-1 ring-amber-400/50'
                                : active
                                  ? 'bg-[#252525] text-amber-300 font-medium shadow-sm ring-1 ring-amber-400/25'
                                  : verSong.id === activeSongId
                                    ? 'bg-[#2c2c2c] text-neutral-100'
                                    : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                            }`}
                            onClick={(e) => {
                              if (isEditingVer) return;
                              setAddMenuSongId(null);
                              if (selectionMode || e.ctrlKey || e.metaKey) {
                                e.preventDefault();
                                handleToggleAllSongSelection(verSong.id, e.shiftKey);
                                return;
                              }
                              selectSongFromSidebar(verSong.id, null);
                            }}
                          >
                            {selectionMode && (
                              <span className="mr-1.5 shrink-0 text-amber-300">
                                {isSelected ? (
                                  <CheckSquare className="h-3.5 w-3.5" />
                                ) : (
                                  <Square className="h-3.5 w-3.5 text-neutral-500" />
                                )}
                              </span>
                            )}
                            {renderLibraryTouchDragHandle(verSong)}

                            <div className="min-w-0 flex-1">
                              {isEditingVer ? (
                                <input
                                  ref={versionInputRef}
                                  type="text"
                                  aria-label={`Renomear versão ${verLabel}`}
                                  data-testid={`all-song-rename-version-input-${verSong.id}`}
                                  value={editingVersionDraft}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => setEditingVersionDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitRenameVersion();
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      setEditingVersionSongId(null);
                                    }
                                  }}
                                  onBlur={commitRenameVersion}
                                  className="w-full rounded bg-[#1d1d1d] px-1.5 py-0.5 text-[11px] font-medium text-neutral-100 outline-none ring-1 ring-amber-400/70"
                                />
                              ) : (
                                <>
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      onDoubleClick={(e) => {
                                        e.stopPropagation();
                                        startRenameVersion(verSong, verLabel);
                                      }}
                                      title="Duplo-clique para renomear versão"
                                      className="truncate font-medium"
                                    >
                                      {verLabel}
                                    </span>
                                    <span className="rounded bg-[#222222] px-1 text-[9.5px] font-semibold text-neutral-300">
                                      {writtenKey.label}
                                    </span>
                                    {renderSongIndicators(verSong)}
                                  </div>
                                  {(verSong.meta.composer || verSong.meta.arranger) && (
                                    <div className="truncate text-[9.5px] text-neutral-400">
                                      {[
                                        verSong.meta.composer,
                                        verSong.meta.arranger ? `arr. ${verSong.meta.arranger}` : '',
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </div>
                                  )}
                                </>
                              )}
                            </div>

                            {!selectionMode && !isEditingVer && (
                              <div className="flex items-center gap-0.5 shrink-0">
                                <button
                                  type="button"
                                  data-testid={`all-song-rename-version-btn-${verSong.id}`}
                                  title={`Renomear ${verLabel}`}
                                  aria-label={`Renomear versão ${verLabel}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    startRenameVersion(verSong, verLabel);
                                  }}
                                  className="rounded p-1 text-neutral-400 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-white/10 hover:text-amber-300 transition"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                {setlists.some((sl) => !sl.archived) && (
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
                                <button
                                  type="button"
                                  data-testid={`all-song-duplicate-btn-${verSong.id}`}
                                  title={`Duplicar ${verLabel}`}
                                  aria-label={`Duplicar ${verSong.meta.title || 'Sem Título'} (${verLabel})`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setAddMenuSongId(null);
                                    duplicateSong(verSong.id);
                                  }}
                                  className="rounded p-1 text-neutral-400 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-white/10 hover:text-sky-300 transition"
                                >
                                  <Copy className="h-3 w-3" />
                                </button>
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
                            )}
                          </div>

                          {showingMenu && renderAddSetlistMenu(verSong)}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
          {allVisibleGroupCount < allSongsGroups.length && (
            <button
              type="button"
              onClick={() => setAllVisibleGroupCount((c) => c + ALL_SONGS_PAGE_SIZE)}
              className="mt-1 w-full rounded-lg bg-[#252525] px-2 py-1.5 text-center text-[11px] font-medium text-amber-300/90 ring-1 ring-white/8 hover:bg-amber-400/15 hover:text-amber-200 transition cursor-pointer"
            >
              Mostrar mais ({allSongsGroups.length - allVisibleGroupCount} restantes)
            </button>
          )}
        </div>

        {/* Batch selection action bar for "Todas as músicas" */}
        {selectionMode && (!isExpanded || selectedAllIds.length > 0 || !selectedSetlistScope) && (
          <SidebarBatchBar
            scope="all"
            selectedSongIds={selectedAllIds}
            allVisibleSongIds={visibleAllSongIds}
            songs={songs}
            setlists={setlists}
            onSelectAllVisible={() => setSelectedAllIds(visibleAllSongIds)}
            onClearSelection={exitSelectionMode}
            onAddToSetlist={(slId, ids) => addSongsToSetlist(slId, ids)}
            onDeleteSongs={deleteSongs}
            showToast={showToast}
          />
        )}
      </div>
    );
  };

  const renderSetlistSection = (
    sl: Setlist,
    idxInBucket: number,
    bucketLen: number,
    truncatedSetlistIds?: string[],
    frameBudget?: { remaining: number },
  ) => {
    const isCollapsed = Boolean(sl.collapsed) && !normalizedSetlistQ;
    let totalEntryCount = 0;
    let entries: Array<{
      entry: NonNullable<Setlist['entries']>[number];
      song: SongDocument;
      position: number;
      origIdx: number;
    }> = [];

    if (isCollapsed) {
      // Fast O(entries) count without allocating entry objects when setlist is collapsed
      if (sl.entries !== undefined) {
        for (const e of sl.entries) {
          if (songById.has(e.songId)) totalEntryCount += 1;
        }
      } else {
        totalEntryCount = getSetlistEntries(sl, songs, songById).length;
      }
    } else {
      const allEntries = getSetlistEntries(sl, songs, songById);
      totalEntryCount = allEntries.length;
      const titleMatchesQ =
        normalizedSetlistQ.length > 0 && sl.name.toLowerCase().includes(normalizedSetlistQ);
      if (!normalizedSetlistQ || titleMatchesQ) {
        entries = allEntries.map((item, origIdx) => ({
          ...item,
          position: origIdx + 1,
          origIdx,
        }));
      } else {
        for (let origIdx = 0; origIdx < allEntries.length; origIdx += 1) {
          const item = allEntries[origIdx];
          if (matchesText(item.song, normalizedSetlistQ)) {
            entries.push({ ...item, position: origIdx + 1, origIdx });
          }
        }
      }

      // When searching, hide setlists that have zero matching songs (unless title matched)
      if (normalizedSetlistQ && entries.length === 0 && !titleMatchesQ) {
        return null;
      }
    }

    const canReorder = !normalizedSetlistQ && !selectionMode && totalEntryCount > 1;
    const baseVisibleLimit = setlistVisibleCounts[sl.id] ?? SETLIST_PAGE_SIZE;
    const effectiveVisibleLimit =
      !hydratedFullList && frameBudget && !isCollapsed
        ? Math.min(baseVisibleLimit, Math.max(0, frameBudget.remaining))
        : baseVisibleLimit;
    const visibleEntries =
      !isCollapsed && entries.length > effectiveVisibleLimit
        ? entries.slice(0, effectiveVisibleLimit)
        : entries;
    if (!hydratedFullList && frameBudget && !isCollapsed) {
      frameBudget.remaining = Math.max(0, frameBudget.remaining - visibleEntries.length);
    }
    const hasMoreEntries = !isCollapsed && entries.length > visibleEntries.length;
    if (hasMoreEntries && truncatedSetlistIds) {
      truncatedSetlistIds.push(sl.id);
    }
    const visibleIdsInSetlist = !isCollapsed && selectionMode ? entries.map((e) => e.song.id) : [];
    const isLibraryHeaderHover = libraryDropSetlistId === sl.id;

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
        const scroller = setlistsScrollRef.current;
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

    const bucketKind: 'pinned' | 'active' | 'archived' = sl.archived
      ? 'archived'
      : sl.pinned
        ? 'pinned'
        : 'active';
    const canReorderSetlist =
      !normalizedSetlistQ && !searchActiveSetlistOnly && editingSetlistId !== sl.id && bucketLen > 1;
    const isDraggingThisSetlist = setlistDrag?.setlistId === sl.id;
    const showSetlistDropAbove =
      setlistDropTarget?.setlistId === sl.id &&
      setlistDropTarget.position === 'above' &&
      setlistDrag?.setlistId !== sl.id;
    const showSetlistDropBelow =
      setlistDropTarget?.setlistId === sl.id &&
      setlistDropTarget.position === 'below' &&
      setlistDrag?.setlistId !== sl.id;

    const resolveSetlistPointerDropTarget = (clientX: number, clientY: number) => {
      let headerEl: HTMLElement | null = null;
      if (typeof document.elementFromPoint === 'function') {
        const hit = document
          .elementFromPoint(clientX, clientY)
          ?.closest('[data-setlist-drop-header]') as HTMLElement | null;
        if (hit && hit.dataset.setlistReorderBucket === bucketKind) {
          headerEl = hit;
        }
      }
      if (!headerEl) {
        const headers = Array.from(
          document.querySelectorAll<HTMLElement>(
            `[data-setlist-drop-header][data-setlist-reorder-bucket="${bucketKind}"]`,
          ),
        );
        for (const h of headers) {
          const r = h.getBoundingClientRect();
          if (clientY >= r.top && clientY <= r.bottom) {
            headerEl = h;
            break;
          }
        }
        if (!headerEl && headers.length > 0) {
          const firstRect = headers[0].getBoundingClientRect();
          const lastRect = headers[headers.length - 1].getBoundingClientRect();
          if (clientY < firstRect.top) headerEl = headers[0];
          else if (clientY > lastRect.bottom) headerEl = headers[headers.length - 1];
        }
      }
      if (!headerEl?.dataset.setlistDropHeader) return null;
      const rect = headerEl.getBoundingClientRect();
      const pos: 'above' | 'below' =
        clientY < rect.top + rect.height / 2 ? 'above' : 'below';
      return { setlistId: headerEl.dataset.setlistDropHeader, pos };
    };

    const startSetlistAutoScrollIfNeeded = () => {
      const spd = setlistPointerDragRef.current;
      if (!spd || spd.autoScrollRaf !== null) return;
      const step = () => {
        const cur = setlistPointerDragRef.current;
        const scroller = setlistsScrollRef.current;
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
      spd.autoScrollRaf = requestAnimationFrame(step);
    };

    const openSetlistMenuAt = (clientX: number, clientY: number) => {
      closeAllFloatingMenus();
      const { top, left } = clampMenuPosition(clientX, clientY, 224, 480);
      setSetlistMenu({
        setlist: sl,
        canMoveUp: idxInBucket > 0,
        canMoveDown: idxInBucket < bucketLen - 1,
        top,
        left,
      });
    };

    const headerLongPressProps = longPress.bind(
      ({ clientX, clientY }) => openSetlistMenuAt(clientX, clientY),
      editingSetlistId !== sl.id,
    );

    const isSetlistReorderDragEvent = (e: React.DragEvent): boolean => {
      if (setlistDrag && setlistDrag.bucket === bucketKind) return true;
      try {
        return Array.from(e.dataTransfer?.types ?? []).includes(SETLIST_DRAG_MIME);
      } catch {
        return false;
      }
    };

    return (
      <div key={sl.id} className="select-none">
        <div
          data-setlist-drop-header={sl.id}
          data-setlist-reorder-bucket={bucketKind}
          draggable={canReorderSetlist}
          onDragStart={(e) => {
            if (!canReorderSetlist) return;
            longPress.cancel();
            setSetlistDrag({ setlistId: sl.id, bucket: bucketKind, fromIdx: idxInBucket });
            setSetlistDropTarget(null);
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData(SETLIST_DRAG_MIME, sl.id);
            e.dataTransfer.setData('text/plain', sl.name);
          }}
          onDragOver={(e) => {
            if (canReorderSetlist && isSetlistReorderDragEvent(e)) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (libraryDropSetlistId) setLibraryDropSetlistId(null);
              const rect = e.currentTarget.getBoundingClientRect();
              const hasY = Number.isFinite(e.clientY) && e.clientY !== 0 && rect.height > 0;
              const pos: 'above' | 'below' = hasY
                ? e.clientY < rect.top + rect.height / 2
                  ? 'above'
                  : 'below'
                : setlistDrag && idxInBucket < setlistDrag.fromIdx
                  ? 'above'
                  : 'below';
              if (
                setlistDropTarget?.setlistId !== sl.id ||
                setlistDropTarget.position !== pos
              ) {
                setSetlistDropTarget({ setlistId: sl.id, position: pos });
              }
              return;
            }
            if (!isLibraryDragActive(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (libraryDropSetlistId !== sl.id) {
              setLibraryDropSetlistId(sl.id);
            }
            if (dropTarget) setDropTarget(null);
          }}
          onDragLeave={() => {
            if (libraryDropSetlistId === sl.id) {
              setLibraryDropSetlistId(null);
            }
            if (setlistDropTarget?.setlistId === sl.id) {
              setSetlistDropTarget(null);
            }
          }}
          onDrop={(e) => {
            const fromSetlistId =
              setlistDrag?.setlistId ||
              (() => {
                try {
                  return e.dataTransfer.getData(SETLIST_DRAG_MIME) || '';
                } catch {
                  return '';
                }
              })();
            if (fromSetlistId && (!setlistDrag || setlistDrag.bucket === bucketKind)) {
              e.preventDefault();
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              const hasY = Number.isFinite(e.clientY) && e.clientY !== 0 && rect.height > 0;
              const pos: 'above' | 'below' =
                setlistDropTarget?.setlistId === sl.id
                  ? setlistDropTarget.position
                  : hasY
                    ? e.clientY < rect.top + rect.height / 2
                      ? 'above'
                      : 'below'
                    : setlistDrag && idxInBucket < setlistDrag.fromIdx
                      ? 'above'
                      : 'below';
              if (fromSetlistId !== sl.id) {
                reorderSetlist(fromSetlistId, sl.id, pos);
              }
              setSetlistDrag(null);
              setSetlistDropTarget(null);
              return;
            }
            const ids = extractDraggedLibrarySongIds(e);
            if (!ids) return;
            e.preventDefault();
            e.stopPropagation();
            handleLibraryDropOntoSetlist(sl.id, ids);
          }}
          onDragEnd={() => {
            setSetlistDrag(null);
            setSetlistDropTarget(null);
          }}
          className={`relative group flex items-center justify-between rounded-lg px-1.5 py-1 transition ${
            isDraggingThisSetlist ? 'opacity-45' : ''
          } ${
            isLibraryHeaderHover
              ? 'bg-amber-400/20 ring-1 ring-amber-400'
              : 'hover:bg-white/5'
          }`}
        >
          {showSetlistDropAbove && (
            <div className="pointer-events-none absolute -top-[2px] left-1 right-1 h-[2px] rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.85)]" />
          )}
          {showSetlistDropBelow && (
            <div className="pointer-events-none absolute -bottom-[2px] left-1 right-1 h-[2px] rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.85)]" />
          )}
          {canReorderSetlist && (
            <span
              data-testid={`setlist-drag-handle-${sl.id}`}
              data-no-longpress="true"
              title="Arraste para reordenar esta playlist"
              onPointerDown={(e) => {
                if (e.pointerType === 'mouse') return;
                e.stopPropagation();
                longPress.cancel();
                try {
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                } catch {
                  // Ignore capture errors in synthetic tests
                }
                setlistPointerDragRef.current = {
                  pointerId: e.pointerId,
                  setlistId: sl.id,
                  bucket: bucketKind,
                  targetSetlistId: sl.id,
                  position: 'above',
                  moved: false,
                  startY: e.clientY,
                  lastClientY: e.clientY,
                  autoScrollRaf: null,
                };
                setSetlistDrag({ setlistId: sl.id, bucket: bucketKind, fromIdx: idxInBucket });
              }}
              onPointerMove={(e) => {
                const spd = setlistPointerDragRef.current;
                if (!spd || spd.setlistId !== sl.id || spd.pointerId !== e.pointerId) return;
                e.stopPropagation();
                spd.lastClientY = e.clientY;
                if (!spd.moved && Math.abs(e.clientY - spd.startY) >= 4) {
                  spd.moved = true;
                }
                const hit = resolveSetlistPointerDropTarget(e.clientX, e.clientY);
                if (hit) {
                  spd.targetSetlistId = hit.setlistId;
                  spd.position = hit.pos;
                  setSetlistDropTarget((prev) =>
                    prev?.setlistId === hit.setlistId && prev.position === hit.pos
                      ? prev
                      : { setlistId: hit.setlistId, position: hit.pos },
                  );
                }
                startSetlistAutoScrollIfNeeded();
              }}
              onPointerUp={(e) => {
                const spd = setlistPointerDragRef.current;
                if (!spd || spd.setlistId !== sl.id || spd.pointerId !== e.pointerId) return;
                e.stopPropagation();
                stopPointerDragAutoScroll();
                setlistPointerDragRef.current = null;
                try {
                  e.currentTarget.releasePointerCapture?.(e.pointerId);
                } catch {
                  // Ignore
                }
                if (spd.moved && spd.targetSetlistId && spd.targetSetlistId !== sl.id) {
                  reorderSetlist(sl.id, spd.targetSetlistId, spd.position);
                }
                setSetlistDrag(null);
                setSetlistDropTarget(null);
              }}
              onPointerCancel={(e) => {
                const spd = setlistPointerDragRef.current;
                if (!spd || spd.pointerId !== e.pointerId) return;
                stopPointerDragAutoScroll();
                setlistPointerDragRef.current = null;
                setSetlistDrag(null);
                setSetlistDropTarget(null);
              }}
              className="mr-0.5 flex shrink-0 items-center justify-center rounded py-0.5 px-0.5 text-neutral-500/60 opacity-60 group-hover:opacity-100 hover:text-neutral-200 cursor-grab active:cursor-grabbing touch-none transition"
            >
              <svg
                viewBox="0 0 8 14"
                className="h-3 w-[7px]"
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
            </span>
          )}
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
              {sl.pinned && (
                <Pin
                  data-testid={`setlist-pinned-icon-${sl.id}`}
                  className="h-3 w-3 shrink-0 text-amber-300"
                />
              )}
              <span className="truncate">{sl.name}</span>
              <span className="shrink-0 text-[10px] font-normal text-neutral-500">
                {totalEntryCount}
              </span>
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
            className="ml-1 flex h-6 w-6 [@media(hover:none)]:h-9 [@media(hover:none)]:w-9 shrink-0 items-center justify-center rounded-lg text-neutral-400 opacity-75 hover:bg-white/10 hover:text-white hover:opacity-100 [@media(hover:none)]:opacity-100 transition touch-manipulation"
          >
            <MoreVertical className="h-3.5 w-3.5" />
          </button>
        </div>

        {!isCollapsed && (
          <div
            onDragOver={(e) => {
              if (!isLibraryDragActive(e) || entries.length > 0) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              if (libraryDropSetlistId !== sl.id) setLibraryDropSetlistId(sl.id);
            }}
            onDrop={(e) => {
              const ids = extractDraggedLibrarySongIds(e);
              if (!ids || entries.length > 0) return;
              e.preventDefault();
              e.stopPropagation();
              handleLibraryDropOntoSetlist(sl.id, ids);
            }}
            className="mt-0.5 ml-1.5 space-y-0.5 border-l border-white/10 pl-1"
          >
            {entries.length === 0 ? (
              <div
                className={`rounded px-2 py-1 text-[11px] italic transition ${
                  isLibraryHeaderHover
                    ? 'bg-amber-400/15 text-amber-200'
                    : 'text-neutral-500'
                }`}
              >
                {isLibraryHeaderHover ? 'Solte para adicionar aqui' : 'Nenhuma música'}
              </div>
            ) : (
              visibleEntries.map(({ entry, song, position, origIdx }) => {
                const active = song.id === activeSongId && activeSetlistId === sl.id;
                const isSelectedInThisSl =
                  selectedSetlistScope?.setlistId === sl.id && selectedSetlistIdSet.has(song.id);
                const written = getSongWrittenKey(song);
                const hasOverride =
                  Boolean(entry.targetKey) && entry.targetKey !== written.label;
                const normTitle = getSongIndexMeta(song).normTitle;
                const songVersions = (normTitle ? versionsByTitleKey.get(normTitle) : undefined) ?? EMPTY_SONGS;
                const hasMultipleVersions = songVersions.length > 1;
                const isDragging =
                  dragState?.setlistId === sl.id && dragState.fromIdx === origIdx;
                const showDropAbove =
                  dropTarget?.setlistId === sl.id &&
                  dropTarget.index === origIdx &&
                  dropTarget.position === 'above' &&
                  (Boolean(libraryDragSongIds) || dragState?.fromIdx !== origIdx);
                const showDropBelow =
                  dropTarget?.setlistId === sl.id &&
                  dropTarget.index === origIdx &&
                  dropTarget.position === 'below' &&
                  (Boolean(libraryDragSongIds) || dragState?.fromIdx !== origIdx);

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
                    totalCount: totalEntryCount,
                    canReorder,
                    writtenLabel: written.label,
                    isMinor: written.isMinor,
                    currentKey: entry.targetKey,
                    versions: songVersions,
                    top,
                    left,
                  });
                };

                const songLongPressProps = longPress.bind(
                  ({ clientX, clientY }) => openSongActionMenuAt(clientX, clientY),
                  !selectionMode,
                );

                return (
                  <div
                    key={`${sl.id}_${song.id}`}
                    data-testid={`setlist-song-card-${sl.id}-${song.id}`}
                    data-setlist-card="true"
                    data-setlist-id={sl.id}
                    data-setlist-index={origIdx}
                    title={
                      selectionMode
                        ? 'Clique para selecionar · Shift+Clique para intervalo'
                        : hasMultipleVersions
                          ? 'Botão direito para trocar versão · Ctrl/Cmd+Clique para selecionar'
                          : 'Botão direito para opções · Ctrl/Cmd+Clique para selecionar'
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
                      const incomingLib = isLibraryDragActive(e);
                      const internalReorder =
                        canReorder && dragState && dragState.setlistId === sl.id;
                      if (!incomingLib && !internalReorder) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = incomingLib ? 'copy' : 'move';
                      if (incomingLib && libraryDropSetlistId) {
                        setLibraryDropSetlistId(null);
                      }
                      const rect = e.currentTarget.getBoundingClientRect();
                      const pos: 'above' | 'below' =
                        Number.isFinite(e.clientY) && rect.height > 0
                          ? e.clientY < rect.top + rect.height / 2
                            ? 'above'
                            : 'below'
                          : internalReorder && origIdx < dragState!.fromIdx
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
                      const libIds = extractDraggedLibrarySongIds(e);
                      if (libIds) {
                        e.preventDefault();
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        const pos: 'above' | 'below' =
                          dropTarget?.setlistId === sl.id && dropTarget.index === origIdx
                            ? dropTarget.position
                            : Number.isFinite(e.clientY) && rect.height > 0
                              ? e.clientY < rect.top + rect.height / 2
                                ? 'above'
                                : 'below'
                              : 'below';
                        const insertIdx = pos === 'below' ? origIdx + 1 : origIdx;
                        handleLibraryDropOntoSetlist(sl.id, libIds, insertIdx);
                        return;
                      }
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
                    className={`sidebar-song-row relative group flex items-center justify-between rounded-lg pl-0.5 pr-1.5 py-1.5 [@media(hover:none)]:py-2 text-[12.5px] cursor-pointer transition ${
                      isSelectedInThisSl
                        ? 'bg-amber-400/18 text-amber-100 ring-1 ring-amber-400/50'
                        : isDragging
                          ? 'opacity-80 scale-[1.01] bg-[#333333] ring-2 ring-amber-400/75 shadow-lg z-10'
                          : active
                            ? 'bg-[#252525] text-amber-300 font-medium shadow-sm ring-1 ring-amber-400/25'
                            : song.id === activeSongId
                              ? 'bg-[#2b2b2b] text-neutral-100'
                              : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                    }`}
                    onClick={(e) => {
                      if (longPress.shouldSuppressClick()) return;
                      if (selectionMode || e.ctrlKey || e.metaKey) {
                        e.preventDefault();
                        handleToggleSetlistSongSelection(
                          sl.id,
                          song.id,
                          visibleIdsInSetlist,
                          e.shiftKey,
                        );
                        return;
                      }
                      selectSongFromSidebar(song.id, sl.id);
                    }}
                  >
                    {showDropAbove && (
                      <div className="pointer-events-none absolute -top-[2px] left-1 right-1 h-[2px] rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.85)]" />
                    )}
                    {showDropBelow && (
                      <div className="pointer-events-none absolute -bottom-[2px] left-1 right-1 h-[2px] rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.85)]" />
                    )}

                    {/* Checkbox when in Selection Mode, OR Pointer-Events Drag Handle + 1-based Position */}
                    {selectionMode ? (
                      <span className="ml-1 mr-1.5 shrink-0 text-amber-300">
                        {isSelectedInThisSl ? (
                          <CheckSquare className="h-3.5 w-3.5" />
                        ) : (
                          <Square className="h-3.5 w-3.5 text-neutral-500" />
                        )}
                      </span>
                    ) : (
                      <div
                        data-testid={`setlist-song-drag-${sl.id}-${song.id}`}
                        data-no-longpress="true"
                        title={
                          canReorder ? 'Arraste para cima ou para baixo para reordenar' : undefined
                        }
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
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            aria-hidden="true"
                          >
                            <path d="M2 2.5h.01M6 2.5h.01M2 7h.01M6 7h.01M2 11.5h.01M6 11.5h.01" />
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
                    )}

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

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        data-no-longpress="true"
                        aria-label={`Tom de ${song.meta.title} na setlist ${sl.name}`}
                        title={
                          hasOverride
                            ? `Tom na setlist "${sl.name}": ${entry.targetKey} (original: ${written.label})`
                            : `Tom original (${written.label}) — clique para alterar só nesta setlist`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          if (keyPicker?.setlistId === sl.id && keyPicker.songId === song.id) {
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

                      {!selectionMode && (
                        <>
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
                            className="hidden [@media(hover:none)]:flex h-9 w-9 items-center justify-center rounded-lg text-neutral-400 active:bg-white/10 active:text-white transition touch-manipulation"
                          >
                            <MoreVertical className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
            {hasMoreEntries && (
              <button
                type="button"
                onClick={() =>
                  setSetlistVisibleCounts((prev) => ({
                    ...prev,
                    [sl.id]: (prev[sl.id] ?? SETLIST_PAGE_SIZE) + SETLIST_PAGE_SIZE,
                  }))
                }
                className="mt-1 w-full rounded-lg bg-[#252525] px-2 py-1.5 text-center text-[11px] font-medium text-amber-300/90 ring-1 ring-white/8 hover:bg-amber-400/15 hover:text-amber-200 transition cursor-pointer"
              >
                Mostrar mais ({entries.length - visibleEntries.length} restantes)
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderSetlistsPane = (standaloneHeader: boolean) => {
    const activeSlObj = activeSetlistId
      ? setlists.find((sl) => sl.id === activeSetlistId) ?? null
      : null;

    const filterByScope = (list: Setlist[]) =>
      searchActiveSetlistOnly && activeSlObj
        ? list.filter((sl) => sl.id === activeSlObj.id)
        : list;

    const pinnedToRender = filterByScope(partitionedSetlists.pinned);
    const activeToRender = filterByScope(partitionedSetlists.active);
    const archivedToRender = filterByScope(partitionedSetlists.archived);

    const archivedIsExpanded = archivedOpen || Boolean(normalizedSetlistQ);
    const truncatedSetlistIds: string[] = [];
    const frameBudget = !hydratedFullList ? { remaining: INITIAL_FRAME_SONG_BUDGET } : undefined;

    const renderedPinned = pinnedToRender
      .map((sl, i) =>
        renderSetlistSection(sl, i, partitionedSetlists.pinned.length, truncatedSetlistIds, frameBudget),
      )
      .filter(Boolean);
    const renderedActive = activeToRender
      .map((sl, i) =>
        renderSetlistSection(sl, i, partitionedSetlists.active.length, truncatedSetlistIds, frameBudget),
      )
      .filter(Boolean);
    const renderedArchived = archivedIsExpanded
      ? archivedToRender
          .map((sl, i) =>
            renderSetlistSection(sl, i, partitionedSetlists.archived.length, truncatedSetlistIds, frameBudget),
          )
          .filter(Boolean)
      : [];

    const totalVisibleSections =
      renderedPinned.length +
      renderedActive.length +
      (archivedIsExpanded ? renderedArchived.length : archivedToRender.length);

    const selectedSlObj = selectedSetlistScope
      ? setlists.find((sl) => sl.id === selectedSetlistScope.setlistId) ?? null
      : null;
    const selectedSlVisibleIds = selectedSlObj
      ? getSetlistEntries(selectedSlObj, songs, songById)
          .filter(({ song }) => matchesText(song, normalizedSetlistQ))
          .map(({ song }) => song.id)
      : [];

    const showArchivedSection = archivedToRender.length > 0 && (
      !normalizedSetlistQ || renderedArchived.length > 0
    );

    return (
      <div
        data-testid="sidebar-pane-setlists"
        className="flex min-h-0 flex-1 flex-col"
      >
        {standaloneHeader && (
          <div className="mb-1.5 flex items-center justify-between gap-1.5 px-0.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-neutral-300">
              <ListMusic className="h-3.5 w-3.5 text-amber-300" />
              <span>Setlists ({setlists.length})</span>
            </div>
            {libraryDragSongIds && (
              <span className="rounded-full bg-amber-400/20 px-2 py-0.2 text-[10px] font-semibold text-amber-300">
                Solte numa setlist ({libraryDragSongIds.length})
              </span>
            )}
          </div>
        )}

        {standaloneHeader && (
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
            <input
              type="text"
              aria-label="Buscar nas setlists"
              value={setlistQuery}
              onChange={(e) => setSetlistQuery(e.target.value)}
              placeholder="Buscar nas setlists..."
              className="w-full rounded-lg bg-[#292929] py-1.5 pl-8 pr-6 text-xs text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/5 focus:ring-amber-400/50"
            />
            {setlistQuery && (
              <button
                type="button"
                aria-label="Limpar busca das setlists"
                onClick={() => setSetlistQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {/* Quick scope toggle: filter only inside active setlist */}
        {activeSlObj && setlists.length > 1 && (
          <div className="mb-2 flex items-center gap-1.5 px-0.5">
            <button
              type="button"
              data-testid="setlist-search-scope-toggle"
              aria-pressed={searchActiveSetlistOnly}
              onClick={() => setSearchActiveSetlistOnly(!searchActiveSetlistOnly)}
              className={`inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ring-1 transition cursor-pointer ${
                searchActiveSetlistOnly
                  ? 'bg-amber-400 text-neutral-950 ring-amber-300'
                  : 'bg-[#292929] text-neutral-300 ring-white/8 hover:bg-white/10'
              }`}
            >
              <Filter className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">Só em &ldquo;{activeSlObj.name}&rdquo;</span>
            </button>
          </div>
        )}

        <div
          ref={setlistsScrollRef}
          data-testid="sidebar-setlists-scroll"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (!restoringScrollRef.current && hydratedFullList) {
              latestScrollTopRef.current.setlists = el.scrollTop;
              scrollDirtyRef.current.setlists = true;
              useSettingsStore.getState().setSidebarScrollTop('setlists', el.scrollTop);
            }
            if (truncatedSetlistIds.length === 0) return;
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 600) {
              const targetId = truncatedSetlistIds[truncatedSetlistIds.length - 1];
              setSetlistVisibleCounts((prev) => ({
                ...prev,
                [targetId]: (prev[targetId] ?? SETLIST_PAGE_SIZE) + SETLIST_PAGE_SIZE,
              }));
            }
          }}
          className="min-h-0 flex-1 overflow-y-auto pr-0.5 space-y-2.5"
        >
          {totalVisibleSections === 0 ? (
            <div className="px-2 py-6 text-center text-xs italic text-neutral-500">
              {normalizedSetlistQ
                ? 'Nenhuma música encontrada nas setlists'
                : 'Nenhuma setlist criada ainda'}
            </div>
          ) : (
            <>
              {renderedPinned.length > 0 && (
                <div data-testid="setlists-pinned-group" className="space-y-2">
                  {renderedPinned}
                </div>
              )}

              {renderedPinned.length > 0 && renderedActive.length > 0 && (
                <div className="border-t border-white/8" />
              )}

              {renderedActive.length > 0 && (
                <div data-testid="setlists-active-group" className="space-y-2.5">
                  {renderedActive}
                </div>
              )}

              {showArchivedSection && (
                <div
                  data-testid="setlists-archived-section"
                  className="pt-1 border-t border-white/10"
                >
                  <button
                    type="button"
                    data-testid="setlists-archived-toggle"
                    aria-expanded={archivedIsExpanded}
                    onClick={() => setArchivedOpen(!archivedOpen)}
                    className="flex w-full items-center justify-between rounded-lg px-1.5 py-1 text-[11px] font-medium text-neutral-400 hover:bg-white/5 hover:text-neutral-200 transition cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {archivedIsExpanded ? (
                        <ChevronDown className="h-3 w-3" />
                      ) : (
                        <ChevronRight className="h-3 w-3" />
                      )}
                      <Archive className="h-3 w-3" />
                      <span>Arquivadas ({archivedToRender.length})</span>
                    </span>
                  </button>
                  {archivedIsExpanded && (
                    <div className="mt-1 space-y-2 opacity-85">{renderedArchived}</div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Batch selection action bar for Setlists */}
        {selectionMode && (!isExpanded || (selectedSetlistScope && selectedSetlistScope.songIds.length > 0)) && (
          <SidebarBatchBar
            scope="setlist"
            sourceSetlist={selectedSlObj}
            selectedSongIds={selectedSetlistScope?.songIds ?? []}
            allVisibleSongIds={selectedSlVisibleIds}
            songs={songs}
            setlists={setlists}
            onSelectAllVisible={() => {
              if (!selectedSlObj) return;
              setSelectedSetlistScope({
                setlistId: selectedSlObj.id,
                songIds: selectedSlVisibleIds,
                lastSongId: selectedSlVisibleIds[selectedSlVisibleIds.length - 1] ?? null,
              });
            }}
            onClearSelection={exitSelectionMode}
            onAddToSetlist={(slId, ids) => addSongsToSetlist(slId, ids)}
            onMoveOrCopyBetweenSetlists={moveSongsBetweenSetlists}
            onRemoveFromSetlist={removeSongsFromSetlist}
            onDeleteSongs={deleteSongs}
            showToast={showToast}
          />
        )}
      </div>
    );
  };

  return (
    <aside
      data-testid="sidebar-panel"
      data-expanded={isExpanded ? 'true' : 'false'}
      style={
        resizable && !isExpanded
          ? ({ '--sidebar-width': `${sidebarWidth}px` } as React.CSSProperties)
          : undefined
      }
      className={`relative flex h-full w-[240px] ${
        isExpanded
          ? 'md:w-full'
          : resizable
            ? 'md:w-[var(--sidebar-width)]'
            : ''
      } shrink-0 flex-col rounded-2xl bg-[#383838] p-3.5 text-neutral-200 shadow-inner`}
    >
      {/* Desktop right-edge resize handle (disabled while in 2/3 expanded dual-column mode) */}
      {resizable && !isExpanded && (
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

      {/* Header: Cifra Logo + "Músicas" + Actions (New Song, New Setlist, Import, Select Mode, Expand 2-col) */}
      <div className="mb-2.5 flex items-center justify-between gap-1">
        <div className="flex items-center gap-2 min-w-0">
          <img
            src="/logo.png"
            alt="Cifra"
            className="h-7 w-7 shrink-0 rounded-lg shadow-sm select-none"
          />
          <h1
            className={`text-[19px] font-medium tracking-wide text-neutral-100 truncate ${
              isExpanded || sidebarWidth >= 290 ? '' : 'sr-only'
            }`}
          >
            Músicas
          </h1>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            title="Nova Música"
            onClick={() =>
              addSong(
                !isExpanded && tab === 'all'
                  ? null
                  : (activeSetlistId ?? setlists[0]?.id ?? null),
              )
            }
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#2a2a2a] text-neutral-300 hover:bg-neutral-600 hover:text-white transition cursor-pointer"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            title="Nova Setlist"
            onClick={() => {
              if (!isExpanded) setTab('setlists');
              addSetlist();
            }}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#2a2a2a] text-neutral-300 hover:bg-neutral-600 hover:text-white transition cursor-pointer"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="sidebar-select-mode-btn"
            aria-pressed={selectionMode}
            title={
              selectionMode
                ? 'Sair do modo seleção (Esc)'
                : 'Selecionar várias músicas (ou Ctrl/Cmd+Clique)'
            }
            aria-label="Modo seleção múltipla"
            onClick={() => {
              if (selectionMode) {
                exitSelectionMode();
              } else {
                setSelectionMode(true);
              }
            }}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition cursor-pointer ${
              selectionMode
                ? 'bg-amber-400 text-neutral-950'
                : 'bg-[#2a2a2a] text-neutral-300 hover:bg-neutral-600 hover:text-amber-300'
            }`}
          >
            <CheckSquare className="h-3.5 w-3.5" />
          </button>
          {resizable && (
            <button
              type="button"
              data-testid="sidebar-expand-btn"
              aria-pressed={isExpanded}
              title={
                isExpanded
                  ? 'Recolher biblioteca para modo compacto'
                  : 'Expandir biblioteca em 2 colunas (2/3 da tela)'
              }
              aria-label={isExpanded ? 'Recolher biblioteca' : 'Expandir biblioteca'}
              onClick={() => toggleSidebarExpanded()}
              className={`hidden md:flex h-7 w-7 items-center justify-center rounded-lg transition cursor-pointer ${
                isExpanded
                  ? 'bg-amber-400 text-neutral-950'
                  : 'bg-[#2a2a2a] text-neutral-300 hover:bg-neutral-600 hover:text-amber-300'
              }`}
            >
              {isExpanded ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Columns2 className="h-3.5 w-3.5" />
              )}
            </button>
          )}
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

      {/* Main content: Dual-Column Expanded Mode vs Compact Tabbed Mode */}
      {isExpanded ? (
        <div
          data-testid="sidebar-dual-pane"
          className="grid min-h-0 flex-1 grid-cols-2 gap-3"
        >
          <div className="flex min-h-0 flex-col rounded-xl bg-[#313131]/75 p-2 ring-1 ring-white/5">
            {renderAllSongsPane(true)}
          </div>
          <div className="flex min-h-0 flex-col rounded-xl bg-[#313131]/75 p-2 ring-1 ring-white/5">
            {renderSetlistsPane(true)}
          </div>
        </div>
      ) : (
        <>
          {/* Tabs: Setlists | Todas as músicas */}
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
              value={tab === 'all' ? allQuery : setlistQuery}
              onChange={(e) =>
                tab === 'all' ? setAllQuery(e.target.value) : setSetlistQuery(e.target.value)
              }
              placeholder="Buscar..."
              className="w-full rounded-lg bg-[#292929] py-1.5 pl-8 pr-6 text-xs text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/5 focus:ring-amber-400/50"
            />
            {(tab === 'all' ? allQuery : setlistQuery) && (
              <button
                type="button"
                aria-label="Limpar busca"
                onClick={() => (tab === 'all' ? setAllQuery('') : setSetlistQuery(''))}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {tab === 'all' ? renderAllSongsPane(false) : renderSetlistsPane(false)}
        </>
      )}

      {/* Floating Setlist Action Menu (Long-press, right-click, or ⋯ button) */}
      {setlistMenu && (
        <div
          ref={setlistMenuRef}
          role="menu"
          aria-label={`Opções da setlist ${setlistMenu.setlist.name}`}
          style={{ top: setlistMenu.top, left: setlistMenu.left }}
          className="fixed z-50 w-[224px] rounded-xl bg-[#252525] p-1.5 shadow-2xl ring-1 ring-white/15 space-y-0.5 max-h-[calc(100vh-16px)] overflow-y-auto"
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
            className="flex w-full min-h-[34px] [@media(hover:none)]:min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-1 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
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
            className="flex w-full min-h-[34px] [@media(hover:none)]:min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-1 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
          >
            <Plus className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
            <span>Nova música nesta setlist</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="setlist-copy-whatsapp-btn"
            onClick={() => {
              const target = setlistMenu.setlist;
              setSetlistMenu(null);
              void handleCopySetlistWhatsApp(target);
            }}
            className="flex w-full min-h-[34px] [@media(hover:none)]:min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-1 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
          >
            <ClipboardCopy className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
            <span>Copiar texto (WhatsApp)</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="setlist-duplicate-btn"
            onClick={() => {
              const targetId = setlistMenu.setlist.id;
              setSetlistMenu(null);
              duplicateSetlist(targetId);
            }}
            className="flex w-full min-h-[34px] [@media(hover:none)]:min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-1 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
          >
            <Copy className="h-3.5 w-3.5 text-sky-300 shrink-0" />
            <span>Duplicar setlist</span>
          </button>

          <div className="my-1 border-t border-white/10" />

          {!setlistMenu.setlist.archived && (
            <button
              type="button"
              role="menuitem"
              data-testid="setlist-pin-btn"
              onClick={() => {
                const targetId = setlistMenu.setlist.id;
                setSetlistMenu(null);
                toggleSetlistPinned(targetId);
              }}
              className="flex w-full min-h-[34px] [@media(hover:none)]:min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-1 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
            >
              {setlistMenu.setlist.pinned ? (
                <>
                  <PinOff className="h-3.5 w-3.5 text-neutral-300 shrink-0" />
                  <span>Desafixar</span>
                </>
              ) : (
                <>
                  <Pin className="h-3.5 w-3.5 text-amber-300 shrink-0" />
                  <span>Fixar no topo</span>
                </>
              )}
            </button>
          )}

          {setlistMenu.canMoveUp && (
            <button
              type="button"
              role="menuitem"
              data-testid="setlist-move-up-btn"
              onClick={() => {
                const targetId = setlistMenu.setlist.id;
                setSetlistMenu(null);
                moveSetlistOrder(targetId, 'up');
              }}
              className="flex w-full min-h-[34px] [@media(hover:none)]:min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-1 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
            >
              <ArrowUp className="h-3.5 w-3.5 text-neutral-300 shrink-0" />
              <span>Mover para cima</span>
            </button>
          )}
          {setlistMenu.canMoveDown && (
            <button
              type="button"
              role="menuitem"
              data-testid="setlist-move-down-btn"
              onClick={() => {
                const targetId = setlistMenu.setlist.id;
                setSetlistMenu(null);
                moveSetlistOrder(targetId, 'down');
              }}
              className="flex w-full min-h-[34px] [@media(hover:none)]:min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-1 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
            >
              <ArrowDown className="h-3.5 w-3.5 text-neutral-300 shrink-0" />
              <span>Mover para baixo</span>
            </button>
          )}

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = setlistMenu.setlist;
              setSetlistMenu(null);
              handleExportSetlistCifra(target);
            }}
            className="flex w-full min-h-[34px] [@media(hover:none)]:min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-1 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 transition"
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
            className="flex w-full min-h-[34px] [@media(hover:none)]:min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-1 text-left text-xs text-neutral-100 hover:bg-white/10 active:bg-white/15 disabled:opacity-40 transition"
          >
            <FileDown className="h-3.5 w-3.5 text-amber-300 shrink-0" />
            <span>Exportar PDF</span>
          </button>

          <div className="my-1 border-t border-white/10" />

          <button
            type="button"
            role="menuitem"
            data-testid="setlist-archive-btn"
            onClick={() => {
              const targetId = setlistMenu.setlist.id;
              setSetlistMenu(null);
              toggleSetlistArchived(targetId);
            }}
            className="flex w-full min-h-[34px] [@media(hover:none)]:min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-1 text-left text-xs text-neutral-200 hover:bg-white/10 active:bg-white/15 transition"
          >
            {setlistMenu.setlist.archived ? (
              <>
                <ArchiveRestore className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
                <span>Restaurar setlist</span>
              </>
            ) : (
              <>
                <Archive className="h-3.5 w-3.5 text-neutral-400 shrink-0" />
                <span>Arquivar setlist</span>
              </>
            )}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const targetId = setlistMenu.setlist.id;
              setSetlistMenu(null);
              deleteSetlist(targetId);
            }}
            className="flex w-full min-h-[34px] [@media(hover:none)]:min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-1 text-left text-xs text-rose-300 hover:bg-rose-500/20 active:bg-rose-500/25 transition"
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
          className="fixed z-50 w-[224px] rounded-xl bg-[#252525] p-1.5 shadow-2xl ring-1 ring-white/15 space-y-0.5 max-h-[calc(100vh-16px)] overflow-y-auto"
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

      {/* Footer shortcuts hint (desktop only: hidden on touch devices, short viewports, batch mode, or 2-col expand) */}
      {!selectionMode && !isExpanded && (
        <div className="mt-2.5 hidden md:block [@media(hover:none)]:hidden [@media(max-height:540px)]:hidden shrink-0 rounded-xl bg-[#2c2c2c] px-2.5 py-2 text-[10.5px] leading-relaxed text-neutral-400">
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
            <span>Seleção múltipla</span>
            <kbd className="rounded bg-[#3c3c3c] px-1.5 text-neutral-200">Ctrl/⌘ + Clique</kbd>
          </div>
        </div>
      )}
    </aside>
  );
});
