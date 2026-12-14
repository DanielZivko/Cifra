import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  Headphones,
  Layers,
  ListMusic,
  Sparkles,
  X,
} from 'lucide-react';
import { useCifraStore } from '../../store/useCifraStore';
import {
  buildDuplicateVersionGroups,
  pickBestIdenticalKeeper,
  type DuplicateVersionGroup,
} from '../../core/library/libraryUtils';

function formatShortDate(epochMs: number | undefined): string {
  if (!epochMs || !Number.isFinite(epochMs)) return '—';
  try {
    return new Date(epochMs).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
    });
  } catch {
    return '—';
  }
}

export const DuplicateVersionsModal: React.FC = () => {
  const open = useCifraStore((s) => s.duplicateModalOpen);
  if (!open) return null;
  return <DuplicateVersionsModalInner />;
};

const DuplicateVersionsModalInner: React.FC = () => {
  const setOpen = useCifraStore((s) => s.setDuplicateModalOpen);
  const songs = useCifraStore((s) => s.songs);
  const setlists = useCifraStore((s) => s.setlists);
  const selectSong = useCifraStore((s) => s.selectSong);
  const mergeDuplicateVersions = useCifraStore((s) => s.mergeDuplicateVersions);
  const showToast = useCifraStore((s) => s.showToast);

  const [confirmMerge, setConfirmMerge] = useState<{
    groupKey: string;
    keepSongId: string;
    removeSongIds: string[];
    keepLabel: string;
  } | null>(null);

  const groups = useMemo(
    () => buildDuplicateVersionGroups(songs, setlists),
    [songs, setlists],
  );

  const identicalGroups = useMemo(
    () => groups.filter((g) => g.allIdentical),
    [groups],
  );

  const handleCleanAllIdentical = () => {
    if (identicalGroups.length === 0) return;
    let totalRemoved = 0;
    for (const grp of identicalGroups) {
      const keeper = pickBestIdenticalKeeper(grp.items);
      const removeIds = grp.items
        .filter((it) => it.song.id !== keeper.song.id)
        .map((it) => it.song.id);
      if (removeIds.length > 0) {
        mergeDuplicateVersions(keeper.song.id, removeIds);
        totalRemoved += removeIds.length;
      }
    }
    setConfirmMerge(null);
    if (totalRemoved > 0) {
      showToast(
        `${totalRemoved} cópia${totalRemoved > 1 ? 's' : ''} idêntica${totalRemoved > 1 ? 's' : ''} removida${totalRemoved > 1 ? 's' : ''} com setlists preservadas!`,
      );
    }
  };

  const renderGroupCard = (group: DuplicateVersionGroup) => {
    return (
      <div
        key={group.key}
        data-testid={`duplicate-group-${group.key}`}
        className="rounded-xl bg-[#262626] p-3 ring-1 ring-white/8 space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-xs font-semibold text-neutral-100">{group.title}</h3>
            <p className="text-[10.5px] text-neutral-400">
              {group.items.length} versões com o mesmo título
            </p>
          </div>
          {group.allIdentical ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-400/30">
              <CheckCircle2 className="h-3 w-3" />
              Idênticas
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300 ring-1 ring-amber-400/30">
              <AlertTriangle className="h-3 w-3" />
              {group.hasAnyIdenticalPair ? 'Parcialmente iguais' : 'Diferentes'}
            </span>
          )}
        </div>

        <div className="space-y-1.5">
          {group.items.map((item) => {
            const otherIds = group.items
              .filter((other) => other.song.id !== item.song.id)
              .map((other) => other.song.id);
            const isConfirming =
              confirmMerge?.groupKey === group.key &&
              confirmMerge.keepSongId === item.song.id;

            return (
              <div
                key={item.song.id}
                data-testid={`duplicate-item-${item.song.id}`}
                className="rounded-lg bg-[#1e1e1e] px-2.5 py-2 ring-1 ring-white/5 space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-neutral-100">
                        {item.versionLabel}
                      </span>
                      <span className="rounded bg-[#2f2f2f] px-1.5 py-0.2 text-[10px] font-semibold text-amber-300">
                        {item.writtenKey}
                      </span>
                      <span className="text-[10px] text-neutral-400">
                        {item.measureCount} comp.
                      </span>
                      {item.audioStatus !== 'none' && (
                        <span
                          className={`inline-flex items-center gap-0.5 rounded px-1 py-0.2 text-[9.5px] font-medium ${
                            item.audioStatus === 'synced'
                              ? 'bg-amber-400/15 text-amber-300'
                              : 'bg-sky-400/15 text-sky-300'
                          }`}
                        >
                          <Headphones className="h-2.5 w-2.5" />
                          {item.audioStatus === 'synced' ? 'Sincronizado' : 'Áudio'}
                        </span>
                      )}
                      {!group.allIdentical && item.identicalCount > 1 && (
                        <span className="rounded bg-emerald-500/15 px-1 py-0.2 text-[9.5px] text-emerald-300">
                          Cópia idêntica ({item.identicalCount}x)
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-neutral-400">
                      <span>Editada: {formatShortDate(item.song.updatedAt)}</span>
                      <span className="inline-flex items-center gap-1">
                        <ListMusic className="h-2.5 w-2.5 shrink-0" />
                        {item.setlists.length === 0
                          ? 'Sem setlist'
                          : item.setlists.map((sl) => sl.name).join(', ')}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title="Abrir esta versão na folha para conferir"
                      onClick={() => {
                        selectSong(item.song.id, null);
                        setOpen(false);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#2c2c2c] px-2 py-1 text-[10.5px] text-neutral-200 hover:bg-white/15 transition cursor-pointer"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>Abrir</span>
                    </button>
                    {!isConfirming && (
                      <button
                        type="button"
                        data-testid={`duplicate-keep-btn-${item.song.id}`}
                        onClick={() =>
                          setConfirmMerge({
                            groupKey: group.key,
                            keepSongId: item.song.id,
                            removeSongIds: otherIds,
                            keepLabel: item.versionLabel,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-400/15 px-2 py-1 text-[10.5px] font-semibold text-amber-300 ring-1 ring-amber-400/30 hover:bg-amber-400 hover:text-neutral-950 transition cursor-pointer"
                      >
                        <Check className="h-3 w-3" />
                        <span>Manter esta</span>
                      </button>
                    )}
                  </div>
                </div>

                {isConfirming && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-400/10 px-2.5 py-1.5 text-[10.5px] text-amber-200 ring-1 ring-amber-400/30">
                    <span>
                      Manter <strong>{item.versionLabel}</strong>, redirecionar setlists e apagar{' '}
                      {otherIds.length} outra{otherIds.length > 1 ? 's' : ''}?
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmMerge(null)}
                        className="rounded-md bg-[#2b2b2b] px-2 py-0.5 text-neutral-300 hover:bg-white/15 cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        data-testid={`duplicate-confirm-merge-${item.song.id}`}
                        onClick={() => {
                          mergeDuplicateVersions(item.song.id, otherIds);
                          setConfirmMerge(null);
                        }}
                        className="rounded-md bg-amber-400 px-2.5 py-0.5 font-semibold text-neutral-950 hover:bg-amber-300 cursor-pointer"
                      >
                        Confirmar mesclagem
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="duplicate-versions-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 safe-area-screen backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Revisar versões duplicadas"
        className="flex max-h-[84vh] w-full max-w-2xl flex-col rounded-2xl bg-[#323232] p-5 text-neutral-100 shadow-2xl ring-1 ring-white/15"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Layers className="h-4 w-4 shrink-0 text-amber-400" />
            <h2 className="truncate text-sm font-semibold">
              Revisar Versões e Duplicatas ({groups.length})
            </h2>
          </div>
          <button
            type="button"
            aria-label="Fechar revisão de duplicatas"
            onClick={() => setOpen(false)}
            className="rounded-lg p-1 text-neutral-400 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-3 text-xs text-neutral-400">
          Compare músicas com o mesmo título. Ao clicar em <strong className="text-neutral-200">Manter esta</strong>,
          todas as setlists que apontavam para as versões descartadas são redirecionadas automaticamente
          (preservando os tons da setlist).
        </p>

        {identicalGroups.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200 ring-1 ring-emerald-400/25">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-emerald-300" />
              <span>
                {identicalGroups.length} grupo{identicalGroups.length > 1 ? 's' : ''} com cópias{' '}
                <strong>100% idênticas</strong> no conteúdo musical.
              </span>
            </div>
            <button
              type="button"
              data-testid="duplicate-clean-all-identical-btn"
              onClick={handleCleanAllIdentical}
              className="rounded-lg bg-emerald-400 px-3 py-1 text-[11px] font-semibold text-neutral-950 hover:bg-emerald-300 transition cursor-pointer"
            >
              Limpar todas as idênticas ({identicalGroups.length})
            </button>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto space-y-2.5 pr-0.5">
          {groups.length === 0 ? (
            <div className="rounded-xl bg-[#262626] p-8 text-center text-xs text-neutral-400">
              Nenhuma música com versões duplicadas encontrada na sua biblioteca!
            </div>
          ) : (
            groups.map(renderGroupCard)
          )}
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-xl bg-[#262626] px-4 py-1.5 text-xs font-medium text-neutral-200 hover:bg-white/15 transition cursor-pointer"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
};
