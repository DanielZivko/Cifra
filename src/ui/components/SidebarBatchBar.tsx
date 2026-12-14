import React, { useState } from 'react';
import {
  ArrowRightLeft,
  CheckSquare,
  CopyPlus,
  FileDown,
  FolderPlus,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import type { Setlist, SongDocument } from '../../core/model/types';
import {
  computeKeyTransposition,
  getSongWrittenKey,
  transposeSongForView,
} from '../../core/chord/chordEngine';
import { serializeMultiSongBundle } from '../../core/export/cifraBundle';
import {
  exportSongsToPdfBytes,
  sanitizeExportFilename,
  triggerDownload,
} from '../../core/pdf/pdfExporter';

interface SidebarBatchBarProps {
  scope: 'all' | 'setlist';
  sourceSetlist?: Setlist | null;
  selectedSongIds: string[];
  allVisibleSongIds: string[];
  songs: SongDocument[];
  setlists: Setlist[];
  onSelectAllVisible: () => void;
  onClearSelection: () => void;
  onAddToSetlist: (targetSetlistId: string, songIds: string[]) => void;
  onMoveOrCopyBetweenSetlists?: (
    fromSetlistId: string,
    toSetlistId: string,
    songIds: string[],
    mode: 'copy' | 'move',
  ) => void;
  onRemoveFromSetlist?: (setlistId: string, songIds: string[]) => void;
  onDeleteSongs: (songIds: string[]) => void;
  showToast: (msg: string) => void;
}

export const SidebarBatchBar: React.FC<SidebarBatchBarProps> = ({
  scope,
  sourceSetlist,
  selectedSongIds,
  allVisibleSongIds,
  songs,
  setlists,
  onSelectAllVisible,
  onClearSelection,
  onAddToSetlist,
  onMoveOrCopyBetweenSetlists,
  onRemoveFromSetlist,
  onDeleteSongs,
  showToast,
}) => {
  const [targetMenu, setTargetMenu] = useState<'add' | 'copy' | 'move' | 'export' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  const count = selectedSongIds.length;
  const availableTargetSetlists = setlists.filter(
    (sl) => !sl.archived && (scope === 'all' || sl.id !== sourceSetlist?.id),
  );

  const resolveSelectedSongs = (applySourceKeys: boolean): SongDocument[] => {
    const byId = new Map(songs.map((s) => [s.id, s]));
    const entryMap = new Map(
      (sourceSetlist?.entries ?? []).map((e) => [e.songId, e]),
    );
    const result: SongDocument[] = [];
    for (const id of selectedSongIds) {
      const song = byId.get(id);
      if (!song) continue;
      if (applySourceKeys && sourceSetlist) {
        const entry = entryMap.get(id);
        if (entry?.targetKey) {
          const written = getSongWrittenKey(song);
          const { semitones, preferFlat } = computeKeyTransposition(written.label, entry.targetKey);
          result.push(
            semitones !== 0 ? transposeSongForView(song, semitones, preferFlat) : song,
          );
          continue;
        }
      }
      result.push(song);
    }
    return result;
  };

  const handleExportCifra = () => {
    const picked = resolveSelectedSongs(false);
    if (picked.length === 0) return;
    const baseName = sourceSetlist
      ? `${sourceSetlist.name}-selecao`
      : `Cifra-selecao-${picked.length}`;
    const json = serializeMultiSongBundle(picked, baseName);
    const safeName = sanitizeExportFilename(baseName, 'Cifra-selecao');
    triggerDownload(json, `${safeName}.cifra`, 'application/json');
    showToast(`${picked.length} música${picked.length > 1 ? 's' : ''} exportada${picked.length > 1 ? 's' : ''} (.cifra)!`);
    setTargetMenu(null);
  };

  const handleExportPdf = async () => {
    const picked = resolveSelectedSongs(scope === 'setlist');
    if (picked.length === 0) return;
    try {
      setExportingPdf(true);
      const bytes = await exportSongsToPdfBytes(picked);
      const baseName = sourceSetlist
        ? `${sourceSetlist.name}-selecao`
        : `Cifra-selecao-${picked.length}`;
      const safeName = sanitizeExportFilename(baseName, 'Cifra-selecao');
      triggerDownload(bytes, `${safeName}.pdf`, 'application/pdf');
      showToast(`PDF exportado (${picked.length} música${picked.length > 1 ? 's' : ''})!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao exportar PDF.');
    } finally {
      setExportingPdf(false);
      setTargetMenu(null);
    }
  };

  return (
    <div
      data-testid={`batch-action-bar-${scope}`}
      className="relative mt-2 rounded-xl bg-[#252525] p-2 text-xs text-neutral-200 shadow-lg ring-1 ring-amber-400/35 space-y-1.5"
    >
      {/* Top row: count + select all + exit */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <CheckSquare className="h-3.5 w-3.5 shrink-0 text-amber-300" />
          <span className="truncate text-[11px] font-semibold text-amber-200">
            {count === 0
              ? 'Selecione músicas'
              : `${count} selecionada${count > 1 ? 's' : ''}`}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {allVisibleSongIds.length > 0 && count < allVisibleSongIds.length && (
            <button
              type="button"
              data-testid={`batch-select-all-${scope}`}
              onClick={onSelectAllVisible}
              className="rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-neutral-200 hover:bg-white/20 cursor-pointer"
            >
              Todas ({allVisibleSongIds.length})
            </button>
          )}
          <button
            type="button"
            data-testid={`batch-clear-${scope}`}
            title="Sair do modo seleção (Esc)"
            onClick={() => {
              setTargetMenu(null);
              setConfirmDelete(false);
              onClearSelection();
            }}
            className="rounded-md p-0.5 text-neutral-400 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Action buttons */}
      {count > 0 && !confirmDelete && (
        <div className="flex flex-wrap items-center gap-1">
          {scope === 'all' && availableTargetSetlists.length > 0 && (
            <button
              type="button"
              data-testid="batch-add-to-setlist-btn"
              onClick={() => setTargetMenu(targetMenu === 'add' ? null : 'add')}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-medium transition cursor-pointer ${
                targetMenu === 'add'
                  ? 'bg-amber-400 text-neutral-950'
                  : 'bg-[#333333] text-neutral-100 hover:bg-amber-400/25 hover:text-amber-200'
              }`}
            >
              <FolderPlus className="h-3 w-3" />
              <span>+ Setlist</span>
            </button>
          )}

          {scope === 'setlist' && sourceSetlist && availableTargetSetlists.length > 0 && (
            <>
              <button
                type="button"
                data-testid="batch-copy-to-setlist-btn"
                onClick={() => setTargetMenu(targetMenu === 'copy' ? null : 'copy')}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-medium transition cursor-pointer ${
                  targetMenu === 'copy'
                    ? 'bg-amber-400 text-neutral-950'
                    : 'bg-[#333333] text-neutral-100 hover:bg-amber-400/25 hover:text-amber-200'
                }`}
              >
                <CopyPlus className="h-3 w-3" />
                <span>Copiar p/</span>
              </button>
              <button
                type="button"
                data-testid="batch-move-to-setlist-btn"
                onClick={() => setTargetMenu(targetMenu === 'move' ? null : 'move')}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-medium transition cursor-pointer ${
                  targetMenu === 'move'
                    ? 'bg-amber-400 text-neutral-950'
                    : 'bg-[#333333] text-neutral-100 hover:bg-amber-400/25 hover:text-amber-200'
                }`}
              >
                <ArrowRightLeft className="h-3 w-3" />
                <span>Mover p/</span>
              </button>
            </>
          )}

          <button
            type="button"
            data-testid={`batch-export-btn-${scope}`}
            onClick={() => setTargetMenu(targetMenu === 'export' ? null : 'export')}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-medium transition cursor-pointer ${
              targetMenu === 'export'
                ? 'bg-amber-400 text-neutral-950'
                : 'bg-[#333333] text-neutral-100 hover:bg-white/15'
            }`}
          >
            <Share2 className="h-3 w-3" />
            <span>Exportar</span>
          </button>

          {scope === 'setlist' && sourceSetlist && onRemoveFromSetlist && (
            <button
              type="button"
              data-testid="batch-remove-from-setlist-btn"
              onClick={() => {
                onRemoveFromSetlist(sourceSetlist.id, selectedSongIds);
                onClearSelection();
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#333333] px-2 py-1 text-[10.5px] font-medium text-amber-300 hover:bg-amber-400/20 transition cursor-pointer"
            >
              <X className="h-3 w-3" />
              <span>Remover</span>
            </button>
          )}

          {songs.length > 1 && (
            <button
              type="button"
              data-testid={`batch-delete-btn-${scope}`}
              onClick={() => {
                setTargetMenu(null);
                setConfirmDelete(true);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-500/20 px-2 py-1 text-[10.5px] font-medium text-rose-300 hover:bg-rose-500/35 transition cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              <span>Apagar</span>
            </button>
          )}
        </div>
      )}

      {/* Setlist target picker popover */}
      {(targetMenu === 'add' || targetMenu === 'copy' || targetMenu === 'move') && (
        <div
          role="menu"
          className="rounded-lg bg-[#1c1c1c] p-1.5 ring-1 ring-white/15 space-y-0.5 max-h-40 overflow-y-auto"
        >
          <div className="px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-neutral-400">
            {targetMenu === 'add'
              ? 'Adicionar à setlist:'
              : targetMenu === 'copy'
                ? 'Copiar para setlist (mantém tons):'
                : 'Mover para setlist (mantém tons):'}
          </div>
          {availableTargetSetlists.map((sl) => (
            <button
              key={sl.id}
              type="button"
              role="menuitem"
              data-testid={`batch-target-setlist-${sl.id}`}
              onClick={() => {
                if (targetMenu === 'add') {
                  onAddToSetlist(sl.id, selectedSongIds);
                } else if (sourceSetlist && onMoveOrCopyBetweenSetlists) {
                  onMoveOrCopyBetweenSetlists(
                    sourceSetlist.id,
                    sl.id,
                    selectedSongIds,
                    targetMenu,
                  );
                }
                setTargetMenu(null);
                onClearSelection();
              }}
              className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[11px] text-neutral-200 hover:bg-amber-400 hover:text-neutral-950 transition cursor-pointer"
            >
              <span className="truncate">{sl.name}</span>
              <span className="ml-2 text-[9.5px] opacity-65">
                {sl.entries?.length ?? 0}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Export format picker */}
      {targetMenu === 'export' && (
        <div
          role="menu"
          className="flex items-center gap-1 rounded-lg bg-[#1c1c1c] p-1.5 ring-1 ring-white/15"
        >
          <button
            type="button"
            role="menuitem"
            onClick={handleExportCifra}
            className="flex flex-1 items-center justify-center gap-1 rounded-md bg-[#2b2b2b] px-2 py-1 text-[10.5px] text-sky-300 hover:bg-sky-400/20 cursor-pointer"
          >
            <Share2 className="h-3 w-3" />
            <span>.cifra</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={exportingPdf}
            onClick={() => void handleExportPdf()}
            className="flex flex-1 items-center justify-center gap-1 rounded-md bg-[#2b2b2b] px-2 py-1 text-[10.5px] text-amber-300 hover:bg-amber-400/20 disabled:opacity-40 cursor-pointer"
          >
            <FileDown className="h-3 w-3" />
            <span>PDF</span>
          </button>
        </div>
      )}

      {/* Confirm delete dialog */}
      {confirmDelete && (
        <div className="rounded-lg bg-rose-500/15 p-2 ring-1 ring-rose-400/35 space-y-1.5">
          <div className="text-[11px] font-medium text-rose-200">
            Apagar {count} música{count > 1 ? 's' : ''} de toda a biblioteca?
          </div>
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="rounded-md bg-[#2b2b2b] px-2 py-0.5 text-[10.5px] text-neutral-300 hover:bg-white/15 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              data-testid={`batch-confirm-delete-${scope}`}
              onClick={() => {
                onDeleteSongs(selectedSongIds);
                setConfirmDelete(false);
                onClearSelection();
              }}
              className="rounded-md bg-rose-500 px-2.5 py-0.5 text-[10.5px] font-semibold text-white hover:bg-rose-400 cursor-pointer"
            >
              Apagar tudo
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
