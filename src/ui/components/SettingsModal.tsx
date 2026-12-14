import React, { useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  CloudDownload,
  CloudUpload,
  HardDrive,
  Highlighter,
  Loader2,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { FORM_HIGHLIGHT_GROUP_ITEMS } from '../../core/render/formHighlight';
import {
  useSettingsStore,
  type FormHighlightColor,
} from '../../store/useSettingsStore';
import { useGoogleSyncStore } from '../../sync/useGoogleSyncStore';
import { useCifraStore } from '../../store/useCifraStore';
import { formatBytesCompact } from '../../sync/audioDriveSync';

const HIGHLIGHT_OPTIONS: Array<{
  id: FormHighlightColor | null;
  label: string;
  swatchClass: string;
}> = [
  { id: null, label: 'Desligado', swatchClass: 'bg-neutral-600' },
  { id: 'yellow', label: 'Amarelo', swatchClass: 'bg-[#fef08a]' },
  { id: 'orange', label: 'Laranja', swatchClass: 'bg-[#fed7aa]' },
  { id: 'green', label: 'Verde', swatchClass: 'bg-[#bbf7d0]' },
  { id: 'blue', label: 'Azul', swatchClass: 'bg-[#bae6fd]' },
];

export const SettingsModal: React.FC = () => {
  const open = useSettingsStore((s) => s.settingsModalOpen);
  const setOpen = useSettingsStore((s) => s.setSettingsModalOpen);
  const syncAudioWithDrive = useSettingsStore((s) => s.syncAudioWithDrive);
  const setSyncAudioWithDrive = useSettingsStore((s) => s.setSyncAudioWithDrive);
  const autoDownloadDriveAudio = useSettingsStore((s) => s.autoDownloadDriveAudio);
  const setAutoDownloadDriveAudio = useSettingsStore((s) => s.setAutoDownloadDriveAudio);
  const formHighlightColor = useSettingsStore((s) => s.formHighlightColor);
  const formHighlightGroups = useSettingsStore((s) => s.formHighlightGroups);
  const setFormHighlightColor = useSettingsStore((s) => s.setFormHighlightColor);
  const toggleFormHighlightGroup = useSettingsStore((s) => s.toggleFormHighlightGroup);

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

  const driveLinkedSongCount = songs.filter((s) => Boolean(s.audio?.driveAudioFileId)).length;
  const isBusy = Boolean(audioSyncProgress);

  useEffect(() => {
    if (!open) {
      setConfirmDisableOpen(false);
      return;
    }
    if (session) {
      void refreshDriveAudioUsage();
    }
  }, [open, session, refreshDriveAudioUsage]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  if (!open) return null;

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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 safe-area-screen backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Configurações do Cifra"
        data-testid="settings-modal"
        className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl bg-[#2a2a2a] p-5 text-neutral-100 shadow-2xl ring-1 ring-white/15 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Settings className="h-4.5 w-4.5 text-amber-400" />
            <h2 className="text-sm font-bold text-neutral-100">Configurações</h2>
          </div>
          <button
            type="button"
            aria-label="Fechar configurações"
            onClick={() => setOpen(false)}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-400 hover:bg-white/10 hover:text-white transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Section 1: Google Drive Audio Sync */}
        <section className="rounded-xl bg-[#222222] p-3.5 ring-1 ring-white/10 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
            <Cloud className="h-4 w-4" />
            <span>Sincronização de Áudios no Google Drive</span>
          </div>

          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-neutral-100">
                Sincronizar arquivos de áudio com o Google Drive
              </div>
              <p className="text-[11px] leading-relaxed text-neutral-400">
                Envia seus áudios locais e MP3s baixados do YouTube para{' '}
                <span className="font-mono text-neutral-300">Meu Drive/Cifra/Audio</span>,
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
                  className="flex-1 rounded-lg bg-[#323232] px-2.5 py-2 text-xs font-semibold text-neutral-100 hover:bg-white/15 transition"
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
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-rose-500/20 px-2.5 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/35 transition"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Apagar do Drive</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDisableOpen(false)}
                  className="rounded-lg bg-[#272727] px-2.5 py-2 text-xs text-neutral-400 hover:text-neutral-200 transition"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {/* Account / Usage / Actions */}
          {!session ? (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-[#2b2b2b] px-3 py-2 text-[11px] text-neutral-300">
              <span>Conecte sua conta Google para sincronizar cifras e áudios.</span>
              <button
                type="button"
                onClick={() => void login()}
                className="shrink-0 rounded-lg bg-amber-400 px-2.5 py-1 text-[11px] font-bold text-neutral-950 hover:bg-amber-300 transition"
              >
                Conectar
              </button>
            </div>
          ) : (
            <div className="space-y-2.5 pt-1 border-t border-white/10">
              <div className="flex items-center justify-between text-[11px] text-neutral-400">
                <span className="flex items-center gap-1.5">
                  <HardDrive className="h-3.5 w-3.5 text-neutral-400" />
                  Espaço em Cifra/Audio
                </span>
                <span className="font-mono font-semibold text-neutral-200">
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
                    className="flex flex-1 min-w-[140px] items-center justify-center gap-1.5 rounded-lg bg-[#333333] px-3 py-2 text-xs font-semibold text-neutral-100 hover:bg-white/15 disabled:opacity-45 transition"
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
                    className="flex flex-1 min-w-[140px] items-center justify-center gap-1.5 rounded-lg bg-[#333333] px-3 py-2 text-xs font-semibold text-neutral-100 hover:bg-white/15 disabled:opacity-45 transition"
                  >
                    <CloudDownload className="h-3.5 w-3.5 text-sky-300" />
                    <span>Baixar todos offline</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Section 2: Visualization Mode Preferences */}
        <section className="rounded-xl bg-[#222222] p-3.5 ring-1 ring-white/10 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
            <Highlighter className="h-4 w-4" />
            <span>Modo Visualizador — Destaque de Símbolos de Forma</span>
          </div>
          <p className="text-[11px] text-neutral-400">
            Aplica marca-texto pastel atrás de Segno, Coda, D.S./D.C., Fine, retornellos e casas
            apenas no modo visualizador (não altera a cifra nem o PDF).
          </p>
          <div className="flex flex-wrap gap-1.5">
            {HIGHLIGHT_OPTIONS.map((opt) => {
              const active = formHighlightColor === opt.id;
              return (
                <button
                  key={opt.id ?? 'off'}
                  type="button"
                  onClick={() => setFormHighlightColor(opt.id)}
                  className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/60'
                      : 'bg-[#2f2f2f] text-neutral-300 hover:bg-white/10'
                  }`}
                >
                  <span className={`h-3 w-3 rounded-full ${opt.swatchClass} ring-1 ring-black/20`} />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
          <div className="pt-1.5 border-t border-white/10 space-y-1">
            {FORM_HIGHLIGHT_GROUP_ITEMS.map((grp) => {
              const checked = formHighlightGroups[grp.id];
              return (
                <button
                  key={grp.id}
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  onClick={() => toggleFormHighlightGroup(grp.id)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-white/5 transition"
                >
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                      checked
                        ? 'border-amber-400 bg-amber-400 text-neutral-950'
                        : 'border-neutral-600 bg-transparent'
                    }`}
                  >
                    {checked && <Check className="h-3 w-3 stroke-[3]" />}
                  </span>
                  <span className="font-medium text-neutral-200">{grp.label}</span>
                  <span className="text-[10.5px] text-neutral-400 truncate">· {grp.hint}</span>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
