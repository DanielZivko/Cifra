import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileDown,
  FolderPlus,
  Layers,
  Link2,
  ListMusic,
  Package,
  Pencil,
  Plus,
  Search,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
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

export const Sidebar: React.FC = () => {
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
  const [pendingDelete, setPendingDelete] = useState<{
    song: SongDocument;
    setlist: Setlist | null;
  } | null>(null);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [irealPasteOpen, setIrealPasteOpen] = useState(false);
  const [irealLinkInput, setIrealLinkInput] = useState('');
  const [dragState, setDragState] = useState<{ setlistId: string; fromIdx: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    setlistId: string;
    index: number;
    position: 'above' | 'below';
  } | null>(null);
  const touchDragRef = useRef<{
    setlistId: string;
    fromIdx: number;
    targetIdx: number;
    position: 'above' | 'below';
    moved: boolean;
  } | null>(null);

  const bundleInputRef = useRef<HTMLInputElement | null>(null);
  const importMenuRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const keyPickerRef = useRef<HTMLDivElement | null>(null);
  const versionMenuRef = useRef<HTMLDivElement | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressCardClickUntilRef = useRef<number>(0);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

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

  const filteredAllSongs = useMemo(
    () =>
      [...songs]
        .filter(matchesQuery)
        .sort((a, b) => a.meta.title.localeCompare(b.meta.title, 'pt-BR')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [songs, normalizedQ],
  );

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

  return (
    <aside className="relative flex h-full w-[240px] shrink-0 flex-col rounded-2xl bg-[#383838] p-3.5 text-neutral-200 shadow-inner">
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
      <div className="relative mb-2.5">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar..."
          className="w-full rounded-lg bg-[#292929] py-1.5 pl-8 pr-2.5 text-xs text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/5 focus:ring-amber-400/50"
        />
      </div>

      {/* Main Scroll Area */}
      <div className="flex-1 overflow-y-auto pr-1 space-y-2">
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
                                className="rounded p-1 text-neutral-400 opacity-0 group-hover:opacity-100 hover:bg-white/10 hover:text-amber-300 transition"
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
                                className="rounded p-1 text-neutral-500 opacity-0 group-hover:opacity-100 hover:bg-red-500/20 hover:text-red-300 transition"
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
                                      className="rounded p-1 text-neutral-400 opacity-0 group-hover:opacity-100 hover:bg-white/10 hover:text-amber-300 transition"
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
                                      className="rounded p-1 text-neutral-500 opacity-0 group-hover:opacity-100 hover:bg-red-500/20 hover:text-red-300 transition"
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
                      onClick={() => toggleSetlistCollapse(sl.id)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        startRenameSetlist(sl);
                      }}
                      title="Clique para expandir · Duplo-clique para renomear"
                      className="flex flex-1 items-center gap-1.5 text-left text-[13px] font-medium text-neutral-200 min-w-0"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 text-neutral-400 shrink-0" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 text-neutral-400 shrink-0" />
                      )}
                      <span className="truncate">{sl.name}</span>
                    </button>
                  )}
                  <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition shrink-0">
                    <button
                      type="button"
                      title="Renomear setlist"
                      aria-label={`Editar nome da setlist ${sl.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        startRenameSetlist(sl);
                      }}
                      className="rounded p-1 text-neutral-400 hover:bg-white/10 hover:text-amber-300"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title="Nova música nesta setlist"
                      onClick={() => addSong(sl.id)}
                      className="rounded p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title="Exportar Setlist editável (.cifra)"
                      onClick={() => handleExportSetlistCifra(sl)}
                      className="rounded p-1 text-neutral-400 hover:bg-white/10 hover:text-sky-300"
                    >
                      <Share2 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title="Exportar Setlist inteira em PDF"
                      disabled={exportingSetlistId === sl.id}
                      onClick={() => void handleExportSetlistPdf(sl)}
                      className="rounded p-1 text-neutral-400 hover:bg-white/10 hover:text-amber-300"
                    >
                      <FileDown className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title="Excluir Setlist (mantém músicas em Todas as músicas)"
                      onClick={() => deleteSetlist(sl.id)}
                      className="rounded p-1 text-neutral-400 hover:bg-red-500/20 hover:text-red-300"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {!isCollapsed && (
                  <div className="mt-0.5 ml-3 space-y-0.5 border-l border-white/10 pl-2">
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
                          const menuW = 216;
                          const menuH = Math.min(260, 44 + songVersions.length * 42);
                          const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, clientX));
                          const top = Math.max(8, Math.min(window.innerHeight - menuH - 8, clientY));
                          setKeyPicker(null);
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

                        return (
                          <div
                            key={`${sl.id}_${song.id}`}
                            data-testid={`setlist-song-card-${sl.id}-${song.id}`}
                            data-setlist-card="true"
                            data-setlist-id={sl.id}
                            data-setlist-index={origIdx}
                            title={
                              hasMultipleVersions
                                ? 'Botão direito (ou segure) para trocar a versão nesta setlist'
                                : undefined
                            }
                            draggable={canReorder}
                            onContextMenu={(e) => {
                              if (!hasMultipleVersions) return;
                              e.preventDefault();
                              e.stopPropagation();
                              openVersionMenuAt(e.clientX, e.clientY);
                            }}
                            onTouchStart={(e) => {
                              if (!hasMultipleVersions || e.touches.length !== 1) return;
                              const { clientX, clientY } = e.touches[0];
                              clearLongPressTimer();
                              longPressTimerRef.current = setTimeout(() => {
                                suppressCardClickUntilRef.current = performance.now() + 500;
                                openVersionMenuAt(clientX, clientY);
                              }, 460);
                            }}
                            onTouchMove={clearLongPressTimer}
                            onTouchEnd={clearLongPressTimer}
                            onTouchCancel={clearLongPressTimer}
                            onDragStart={(e) => {
                              clearLongPressTimer();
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
                            className={`relative group flex items-center justify-between rounded-lg px-2 py-1.5 text-[12.5px] cursor-pointer transition ${
                              isDragging ? 'opacity-45 scale-[0.98]' : ''
                            } ${
                              active
                                ? 'bg-[#252525] text-amber-300 font-medium shadow-sm ring-1 ring-amber-400/25'
                                : song.id === activeSongId
                                  ? 'bg-[#2b2b2b] text-neutral-100'
                                  : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                            }`}
                            onClick={() => {
                              if (performance.now() < suppressCardClickUntilRef.current) return;
                              selectSong(song.id, sl.id);
                            }}
                          >
                            {showDropAbove && (
                              <div className="pointer-events-none absolute -top-[2px] left-1 right-1 h-[2px] rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.85)]" />
                            )}
                            {showDropBelow && (
                              <div className="pointer-events-none absolute -bottom-[2px] left-1 right-1 h-[2px] rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.85)]" />
                            )}

                            {/* 1-based Setlist Position Number (also serves as touch drag grip on tablets/phones) */}
                            <span
                              data-testid={`setlist-song-pos-${sl.id}-${song.id}`}
                              title={canReorder ? 'Arraste para cima ou para baixo para reordenar' : undefined}
                              onTouchStart={(e) => {
                                if (!canReorder || e.touches.length !== 1) return;
                                e.stopPropagation();
                                touchDragRef.current = {
                                  setlistId: sl.id,
                                  fromIdx: origIdx,
                                  targetIdx: origIdx,
                                  position: 'above',
                                  moved: false,
                                };
                                setDragState({ setlistId: sl.id, fromIdx: origIdx });
                              }}
                              onTouchMove={(e) => {
                                const td = touchDragRef.current;
                                if (!td || td.setlistId !== sl.id || e.touches.length !== 1) return;
                                e.stopPropagation();
                                const touch = e.touches[0];
                                const el = document
                                  .elementFromPoint(touch.clientX, touch.clientY)
                                  ?.closest('[data-setlist-card="true"]') as HTMLElement | null;
                                if (!el || el.dataset.setlistId !== sl.id) return;
                                const idx = Number(el.dataset.setlistIndex);
                                if (Number.isNaN(idx)) return;
                                const rect = el.getBoundingClientRect();
                                const pos: 'above' | 'below' =
                                  touch.clientY < rect.top + rect.height / 2 ? 'above' : 'below';
                                td.targetIdx = idx;
                                td.position = pos;
                                td.moved = true;
                                setDropTarget({ setlistId: sl.id, index: idx, position: pos });
                              }}
                              onTouchEnd={(e) => {
                                const td = touchDragRef.current;
                                touchDragRef.current = null;
                                if (!td) return;
                                e.stopPropagation();
                                if (td.moved) {
                                  commitDrop(td.fromIdx, td.targetIdx, td.position);
                                }
                                setDragState(null);
                                setDropTarget(null);
                              }}
                              onTouchCancel={() => {
                                touchDragRef.current = null;
                                setDragState(null);
                                setDropTarget(null);
                              }}
                              className={`mr-2 shrink-0 self-start pt-[1px] min-w-[16px] text-right font-normal tabular-nums text-[15px] leading-tight select-none ${
                                active ? 'text-amber-300/80' : 'text-neutral-500'
                              } ${canReorder ? 'cursor-grab active:cursor-grabbing touch-none' : ''}`}
                            >
                              {position}
                            </span>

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
                                title="Remover da Setlist ou Apagar de tudo"
                                aria-label={`Excluir ${song.meta.title} da setlist`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPendingDelete({ song, setlist: sl });
                                }}
                                className="rounded p-1 text-neutral-500 opacity-0 group-hover:opacity-100 hover:bg-red-500/20 hover:text-red-300 transition"
                              >
                                <Trash2 className="h-3 w-3" />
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
