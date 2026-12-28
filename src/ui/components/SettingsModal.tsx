import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Cloud,
  CloudDownload,
  CloudUpload,
  FileMusic,
  HardDrive,
  Headphones,
  Loader2,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatAudioLimitMb,
  LOCAL_AUDIO_LIMIT_STOPS_MB,
  localAudioLimitMbToStopIndex,
  useSettingsStore,
} from '../../store/useSettingsStore';
import { useGoogleSyncStore } from '../../sync/useGoogleSyncStore';
import { useCifraStore } from '../../store/useCifraStore';
import { formatBytesCompact } from '../../sync/audioDriveSync';
import {
  getLocalStorageUsage,
  subscribeLocalAudioStorageChange,
  type LocalStorageUsageStats,
} from '../../store/db';
import { AppSlider } from './CustomControls';

export const SettingsModal: React.FC = () => {
  const open = useSettingsStore((s) => s.settingsModalOpen);
  if (!open) return null;
  return <SettingsModalInner />;
};

const SettingsModalInner: React.FC = () => {
  const setOpen = useSettingsStore((s) => s.setSettingsModalOpen);
  const syncAudioWithDrive = useSettingsStore((s) => s.syncAudioWithDrive);
  const setSyncAudioWithDrive = useSettingsStore((s) => s.setSyncAudioWithDrive);
  const autoDownloadDriveAudio = useSettingsStore((s) => s.autoDownloadDriveAudio);
  const setAutoDownloadDriveAudio = useSettingsStore((s) => s.setAutoDownloadDriveAudio);
  const localAudioLimitMb = useSettingsStore((s) => s.localAudioLimitMb);
  const setLocalAudioLimitMb = useSettingsStore((s) => s.setLocalAudioLimitMb);

  const session = useGoogleSyncStore((s) => s.session);
  const login = useGoogleSyncStore((s) => s.login);
  const audioSyncProgress = useGoogleSyncStore((s) => s.audioSyncProgress);
  const audioUsage = useGoogleSyncStore((s) => s.audioUsage);
  const audioSyncError = useGoogleSyncStore((s) => s.audioSyncError);
  const syncAudiosNow = useGoogleSyncStore((s) => s.syncAudiosNow);
  const downloadAllDriveAudios = useGoogleSyncStore((s) => s.downloadAllDriveAudios);
  const refreshDriveAudioUsage = useGoogleSyncStore((s) => s.refreshDriveAudioUsage);
  const deleteDriveAudiosAndDisable = useGoogleSyncStore((s) => s.deleteDriveAudiosAndDisable);

  const songs = useCifraStore((s) => s.songs);
  const showToast = useCifraStore((s) => s.showToast);

  const [confirmDisableOpen, setConfirmDisableOpen] = useState(false);
  const [localUsage, setLocalUsage] = useState<LocalStorageUsageStats | null>(null);

  const driveLinkedSongCount = useMemo(
    () => songs.filter((s) => Boolean(s.audio?.driveAudioFileId)).length,
    [songs],
  );
  const isBusy = Boolean(audioSyncProgress);

  const refreshLocalUsage = useCallback(async () => {
    const driveBackedSongIds = new Set(
      songs.filter((s) => Boolean(s.audio?.driveAudioFileId)).map((s) => s.id),
    );
    const existingSongIds = new Set(songs.map((s) => s.id));
    const stats = await getLocalStorageUsage({
      fallbackSongs: songs,
      driveBackedSongIds,
      existingSongIds,
    });
    setLocalUsage(stats);
  }, [songs]);

  useEffect(() => {
    void refreshLocalUsage();
  }, [refreshLocalUsage, audioSyncProgress]);

  useEffect(() => {
    return subscribeLocalAudioStorageChange(() => {
      void refreshLocalUsage();
    });
  }, [refreshLocalUsage]);

  useEffect(() => {
    if (session) {
      void refreshDriveAudioUsage();
    }
  }, [session, refreshDriveAudioUsage]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setOpen]);

  const handleToggleAudioSync = () => {
    if (isBusy) return;
    if (!syncAudioWithDrive) {
      setSyncAudioWithDrive(true);
      setConfirmDisableOpen(false);
      if (session) {
        showToast('Sincronização de áudios ativada — enviando em segundo plano...');
        void syncAudiosNow();
      } else {
        showToast('Sincronização de áudios ativada. Conecte o Google Drive para enviar.');
      }
      return;
    }

    // Turning OFF -> ask whether to keep or delete files already uploaded to Drive
    const hasRemoteAudios =
      (audioUsage && audioUsage.fileCount > 0) || driveLinkedSongCount > 0;
    if (session && hasRemoteAudios) {
      setConfirmDisableOpen(true);
    } else {
      setSyncAudioWithDrive(false);
      showToast('Sincronização de áudios desligada.');
    }
  };

  const limitBytes = localAudioLimitMb * 1024 * 1024;
  const audioBytes = localUsage?.audioBytes ?? 0;
  const audioFillPct =
    limitBytes > 0 ? Math.min(100, Math.round((audioBytes / limitBytes) * 100)) : 0;
  const isOverLimit = audioBytes > limitBytes;
  const protectedLocalAudioBytes = Math.max(
    0,
    audioBytes - (localUsage?.evictableAudioBytes ?? 0),
  );
  const protectedLocalAudioCount = Math.max(
    0,
    (localUsage?.audioCount ?? 0) - (localUsage?.evictableAudioCount ?? 0),
  );
  const sliderStopIdx = localAudioLimitMbToStopIndex(localAudioLimitMb);
  const default500Pct =
    (localAudioLimitMbToStopIndex(500) / Math.max(1, LOCAL_AUDIO_LIMIT_STOPS_MB.length - 1)) * 100;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-4 safe-area-screen backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Configurações do Cifra"
        data-testid="settings-modal"
        className="flex flex-col w-full max-w-lg max-h-[88dvh] overflow-hidden rounded-2xl bg-[#2a2a2a] text-neutral-100 shadow-2xl ring-1 ring-white/15"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header — stays pinned visible when scrolling on short smartphone screens */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-4 sm:px-5 py-3">
          <div className="flex items-center gap-2">
            <Settings className="h-4.5 w-4.5 text-amber-400" />
            <h2 className="text-sm font-bold text-neutral-100">Configurações</h2>
          </div>
          <button
            type="button"
            aria-label="Fechar configurações"
            onClick={() => setOpen(false)}
            className="flex h-8 w-8 [@media(hover:none)]:h-10 [@media(hover:none)]:w-10 items-center justify-center rounded-lg text-neutral-400 hover:bg-white/10 hover:text-white transition cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4">

        {/* Section 1: Local Device Storage & Audio Cache Limiter */}
        <section
          data-testid="settings-local-storage-section"
          className="rounded-xl bg-[#222222] p-3.5 ring-1 ring-white/10 space-y-3"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
            <HardDrive className="h-4 w-4 shrink-0" />
            <span>Armazenamento Local no Dispositivo</span>
          </div>

          {/* Local Usage Summary: Cifras + Áudios */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div
              data-testid="settings-local-songs-usage"
              className="flex items-center justify-between gap-2 rounded-lg bg-[#2a2a2a] px-3 py-2 ring-1 ring-white/6"
            >
              <div className="flex items-center gap-2 min-w-0">
                <FileMusic className="h-4 w-4 shrink-0 text-amber-300/90" />
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-neutral-100">Cifras</div>
                  <div className="text-[10.5px] text-neutral-400 tabular-nums">
                    {localUsage
                      ? `${localUsage.songCount} ${localUsage.songCount === 1 ? 'cifra' : 'cifras'}`
                      : 'Calculando...'}
                  </div>
                </div>
              </div>
              <span className="shrink-0 font-mono text-xs font-semibold text-neutral-100 tabular-nums">
                {localUsage ? formatBytesCompact(localUsage.songsBytes) : '—'}
              </span>
            </div>

            <div
              data-testid="settings-local-audio-usage"
              className="flex items-center justify-between gap-2 rounded-lg bg-[#2a2a2a] px-3 py-2 ring-1 ring-white/6"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Headphones className="h-4 w-4 shrink-0 text-sky-300/90" />
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-neutral-100">Áudios</div>
                  <div className="text-[10.5px] text-neutral-400 tabular-nums">
                    {localUsage
                      ? `${localUsage.audioCount} ${localUsage.audioCount === 1 ? 'áudio' : 'áudios'}`
                      : 'Calculando...'}
                  </div>
                </div>
              </div>
              <span
                className={`shrink-0 font-mono text-xs font-semibold tabular-nums ${
                  isOverLimit ? 'text-amber-300' : 'text-neutral-100'
                }`}
              >
                {localUsage ? formatBytesCompact(localUsage.audioBytes) : '—'}
              </span>
            </div>
          </div>

          {/* Local Audio Storage Limiter (20 MB .. 2 GB) */}
          <div className="pt-2.5 border-t border-white/10 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-neutral-100">
                Limite de armazenamento para áudios
              </div>
              <span
                data-testid="settings-audio-limit-value"
                className="rounded-md bg-amber-400/15 px-2 py-0.5 font-mono text-xs font-bold text-amber-300 ring-1 ring-amber-400/35 tabular-nums"
              >
                {formatAudioLimitMb(localAudioLimitMb)}
              </span>
            </div>

            <div className="space-y-1">
              <AppSlider
                ariaLabel="Limite de armazenamento local para áudios"
                min={0}
                max={LOCAL_AUDIO_LIMIT_STOPS_MB.length - 1}
                step={1}
                value={sliderStopIdx}
                onChange={(idx) => {
                  const nextMb = LOCAL_AUDIO_LIMIT_STOPS_MB[idx] ?? 500;
                  setLocalAudioLimitMb(nextMb);
                }}
              />
              <div className="relative h-4 text-[10px] font-mono text-neutral-400 tabular-nums">
                <button
                  type="button"
                  onClick={() => setLocalAudioLimitMb(20)}
                  className="absolute left-0 top-0 hover:text-amber-300 transition cursor-pointer"
                >
                  20 MB
                </button>
                <button
                  type="button"
                  onClick={() => setLocalAudioLimitMb(500)}
                  style={{ left: `${default500Pct.toFixed(2)}%` }}
                  className="absolute top-0 -translate-x-1/2 hover:text-amber-300 transition cursor-pointer"
                >
                  500 MB
                </button>
                <button
                  type="button"
                  onClick={() => setLocalAudioLimitMb(2048)}
                  className="absolute right-0 top-0 hover:text-amber-300 transition cursor-pointer"
                >
                  2 GB
                </button>
              </div>
            </div>

            {/* Visual usage bar against configured audio limit */}
            {localUsage && (
              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className={`h-full rounded-full transition-all duration-200 ${
                      isOverLimit ? 'bg-amber-400' : 'bg-sky-400'
                    }`}
                    style={{ width: `${audioFillPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-neutral-400">
                  <span>
                    {formatBytesCompact(audioBytes)} de {formatAudioLimitMb(localAudioLimitMb)} usados
                  </span>
                  {isOverLimit && (
                    <span className="font-medium text-amber-300">
                      Acima do limite
                    </span>
                  )}
                </div>
              </div>
            )}

            <p className="text-[11px] leading-relaxed text-neutral-400">
              Ao baixar um novo áudio do Google Drive, os áudios tocados há mais tempo são
              apagados automaticamente do dispositivo para respeitar o limite. Áudios locais sem
              cópia no Drive são sempre preservados.
            </p>

            {protectedLocalAudioCount > 0 && protectedLocalAudioBytes > limitBytes && (
              <p className="rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[10.5px] text-amber-200 ring-1 ring-amber-400/25">
                {protectedLocalAudioCount} áudio(s) local(is) sem backup no Drive (
                {formatBytesCompact(protectedLocalAudioBytes)}) excedem o limite atual e estão
                protegidos contra exclusão.
              </p>
            )}
          </div>
        </section>

        {/* Section 2: Google Drive Audio Sync */}
        <section className="rounded-xl bg-[#222222] p-3.5 ring-1 ring-white/10 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
            <Cloud className="h-4 w-4 shrink-0" />
            <span>Sincronização de Áudios no Google Drive</span>
          </div>

          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-neutral-100">
                Sincronizar arquivos de áudio com o Google Drive
              </div>
              <p className="text-[11px] leading-relaxed text-neutral-400">
                Envia seus áudios locais e MP3s baixados do YouTube para{' '}
                <span className="ml-0.5 font-mono text-neutral-300">Meu Drive/Cifra/Audio</span>,
                permitindo ouvir as mesmas músicas no Android e em outros dispositivos.
              </p>
            </div>

            <button
              type="button"
              role="switch"
              data-testid="settings-sync-audio-toggle"
              aria-checked={syncAudioWithDrive}
              aria-label="Sincronizar arquivos de áudio com o Google Drive"
              disabled={isBusy}
              onClick={handleToggleAudioSync}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition cursor-pointer disabled:opacity-50 ${
                syncAudioWithDrive ? 'bg-emerald-500' : 'bg-[#3e3e3e]'
              }`}
            >
              <span
                className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow transition ${
                  syncAudioWithDrive ? 'translate-x-5.5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-start justify-between gap-3 pt-2 border-t border-white/10">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-neutral-100">
                Baixar MP3 do Google Drive automaticamente ao abrir cifra
              </div>
              <p className="text-[11px] leading-relaxed text-neutral-400">
                Quando desligado (padrão), o áudio do Drive só é baixado se você der{' '}
                <span className="text-neutral-200 font-medium">Play</span> (economiza dados no
                Android/celular). Áudios já em cache offline abrem na hora.
              </p>
            </div>

            <button
              type="button"
              role="switch"
              data-testid="settings-auto-download-drive-audio-toggle"
              aria-checked={autoDownloadDriveAudio}
              aria-label="Baixar MP3 do Google Drive automaticamente ao abrir cifra"
              onClick={() => {
                const next = !autoDownloadDriveAudio;
                setAutoDownloadDriveAudio(next);
                showToast(
                  next
                    ? 'Download automático de MP3 do Drive ativado.'
                    : 'MP3 do Drive será baixado apenas ao dar Play.',
                );
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition cursor-pointer ${
                autoDownloadDriveAudio ? 'bg-emerald-500' : 'bg-[#3e3e3e]'
              }`}
            >
              <span
                className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow transition ${
                  autoDownloadDriveAudio ? 'translate-x-5.5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Disable confirmation prompt: Keep vs Delete Drive audio files */}
          {confirmDisableOpen && (
            <div
              data-testid="settings-disable-audio-confirm"
              className="rounded-xl bg-[#1a1a1a] p-3 ring-1 ring-amber-400/40 space-y-2.5"
            >
              <div className="text-xs font-semibold text-amber-200">
                O que fazer com os áudios já enviados ao Google Drive?
              </div>
              <p className="text-[11px] text-neutral-400">
                Seus arquivos locais neste dispositivo nunca são apagados.
              </p>
              <div className="flex flex-col sm:flex-row gap-1.5">
                <button
                  type="button"
                  data-testid="settings-keep-drive-audio-btn"
                  onClick={() => {
                    setSyncAudioWithDrive(false);
                    setConfirmDisableOpen(false);
                    showToast('Sincronização de áudios desligada. Arquivos no Drive mantidos.');
                  }}
                  className="flex-1 rounded-lg bg-[#323232] px-2.5 py-2 text-xs font-semibold text-neutral-100 hover:bg-white/15 transition cursor-pointer"
                >
                  Manter no Drive
                </button>
                <button
                  type="button"
                  data-testid="settings-delete-drive-audio-btn"
                  onClick={() => {
                    setConfirmDisableOpen(false);
                    void deleteDriveAudiosAndDisable();
                  }}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-rose-500/20 px-2.5 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/35 transition cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Apagar do Drive</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDisableOpen(false)}
                  className="rounded-lg bg-[#272727] px-2.5 py-2 text-xs text-neutral-400 hover:text-neutral-200 transition cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {/* Account / Usage / Actions */}
          {!session ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#2b2b2b] px-3 py-2 text-[11px] text-neutral-300">
              <span>Conecte sua conta Google para sincronizar cifras e áudios.</span>
              <button
                type="button"
                onClick={() => void login()}
                className="shrink-0 rounded-lg bg-amber-400 px-3 py-1.5 [@media(hover:none)]:py-2 text-[11px] font-bold text-neutral-950 hover:bg-amber-300 transition cursor-pointer"
              >
                Conectar
              </button>
            </div>
          ) : (
            <div className="space-y-2.5 pt-1 border-t border-white/10">
              <div className="flex items-center justify-between gap-2 text-[11px] text-neutral-400">
                <span className="flex items-center gap-1.5">
                  <Cloud className="h-3.5 w-3.5 text-neutral-400 shrink-0" />
                  Espaço em Cifra/Audio (Drive)
                </span>
                <span className="font-mono font-semibold text-neutral-200 tabular-nums">
                  {audioUsage
                    ? `${audioUsage.fileCount} arquivo(s) · ${formatBytesCompact(audioUsage.totalBytes)}`
                    : `${driveLinkedSongCount} música(s) vinculada(s)`}
                </span>
              </div>

              {audioSyncProgress && (
                <div className="rounded-lg bg-[#2b2b2b] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-amber-300">
                    <span className="flex items-center gap-1.5 truncate">
                      <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                      <span className="truncate">
                        {audioSyncProgress.mode === 'upload'
                          ? 'Enviando'
                          : audioSyncProgress.mode === 'download'
                            ? 'Baixando'
                            : 'Removendo'}
                        {audioSyncProgress.currentFileName
                          ? `: ${audioSyncProgress.currentFileName}`
                          : '...'}
                      </span>
                    </span>
                    <span className="font-mono shrink-0 ml-2">
                      {audioSyncProgress.done}/{audioSyncProgress.total}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-amber-400 transition-all duration-150"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            (audioSyncProgress.done / Math.max(1, audioSyncProgress.total)) * 100,
                          ),
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {audioSyncError && (
                <div className="rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-300">
                  {audioSyncError}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                {syncAudioWithDrive && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void syncAudiosNow()}
                    className="flex flex-1 min-w-[140px] items-center justify-center gap-1.5 rounded-lg bg-[#333333] px-3 py-2 text-xs font-semibold text-neutral-100 hover:bg-white/15 disabled:opacity-45 transition cursor-pointer"
                  >
                    <CloudUpload className="h-3.5 w-3.5 text-emerald-300" />
                    <span>Sincronizar áudios</span>
                  </button>
                )}
                {(driveLinkedSongCount > 0 || (audioUsage?.fileCount ?? 0) > 0) && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void downloadAllDriveAudios()}
                    className="flex flex-1 min-w-[140px] items-center justify-center gap-1.5 rounded-lg bg-[#333333] px-3 py-2 text-xs font-semibold text-neutral-100 hover:bg-white/15 disabled:opacity-45 transition cursor-pointer"
                  >
                    <CloudDownload className="h-3.5 w-3.5 text-sky-300" />
                    <span>Baixar todos offline</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
        </div>
      </div>
    </div>
  );
};
