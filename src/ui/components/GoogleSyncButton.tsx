import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  CloudOff,
  ExternalLink,
  LogOut,
  RefreshCw,
  Settings2,
  X,
} from 'lucide-react';
import {
  detectSyncPlatform,
  getGoogleOAuthCredentials,
  loadGoogleOAuthOverride,
  saveGoogleOAuthOverride,
} from '../../sync/googleConfig';
import { useGoogleSyncStore } from '../../sync/useGoogleSyncStore';
import { useSettingsStore } from '../../store/useSettingsStore';

interface GoogleSyncButtonProps {
  variant?: 'toolbar' | 'floating';
}

function formatSyncTime(ts: number | null): string {
  if (!ts) return 'Ainda não sincronizado';
  try {
    return new Date(ts).toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'Sincronizado';
  }
}

function getUserInitials(name?: string, email?: string): string {
  const src = (name || email || 'G').trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return src.slice(0, 2).toUpperCase();
}

export const GoogleOAuthSetupModal: React.FC = () => {
  const open = useGoogleSyncStore((s) => s.setupModalOpen);
  const setOpen = useGoogleSyncStore((s) => s.setSetupModalOpen);
  const login = useGoogleSyncStore((s) => s.login);

  const platform = detectSyncPlatform();
  const [desktopClientId, setDesktopClientId] = useState('');
  const [desktopClientSecret, setDesktopClientSecret] = useState('');
  const [iosClientId, setIosClientId] = useState('');
  const [androidClientId, setAndroidClientId] = useState('');
  const [webClientId, setWebClientId] = useState('');

  useEffect(() => {
    if (!open) return;
    const ov = loadGoogleOAuthOverride();
    const currentDesk = getGoogleOAuthCredentials('macos');
    const currentIos = getGoogleOAuthCredentials('ios');
    const currentAnd = getGoogleOAuthCredentials('android');
    const currentWeb = getGoogleOAuthCredentials('web');
    setDesktopClientId(ov.desktopClientId ?? currentDesk.clientId ?? '');
    setDesktopClientSecret(ov.desktopClientSecret ?? currentDesk.clientSecret ?? '');
    setIosClientId(ov.iosClientId ?? currentIos.clientId ?? '');
    setAndroidClientId(ov.androidClientId ?? currentAnd.clientId ?? '');
    setWebClientId(ov.webClientId ?? currentWeb.clientId ?? '');
  }, [open]);

  if (!open) return null;

  const handleSave = (andLogin: boolean) => {
    saveGoogleOAuthOverride({
      desktopClientId,
      desktopClientSecret,
      iosClientId,
      androidClientId,
      webClientId,
    });
    setOpen(false);
    if (andLogin) {
      void login();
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
        aria-label="Configurar Google OAuth"
        className="w-full max-w-lg rounded-2xl bg-[#2c2c2c] p-5 text-neutral-100 shadow-2xl ring-1 ring-white/15"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-neutral-100">
              Configurar Google OAuth (Meu Drive/Cifra)
            </h2>
            <p className="mt-1 text-[11.5px] leading-relaxed text-neutral-400">
              100% gratuito e sem banco externo. Cole os Client IDs gerados no seu projeto gratuito
              do Google Cloud Console (escopo <code className="text-amber-300">drive.file</code>).
            </p>
          </div>
          <button
            type="button"
            aria-label="Fechar configuração Google OAuth"
            onClick={() => setOpen(false)}
            className="rounded-lg p-1 text-neutral-400 hover:bg-white/10 hover:text-white transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <div className="rounded-xl bg-[#222222] p-3 ring-1 ring-white/5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-amber-300">
                Desktop (macOS & Windows)
              </span>
              {(platform === 'macos' || platform === 'windows') && (
                <span className="rounded-full bg-amber-400/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                  Este aparelho
                </span>
              )}
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-neutral-400">
                Desktop Client ID
              </label>
              <input
                type="text"
                value={desktopClientId}
                onChange={(e) => setDesktopClientId(e.target.value)}
                placeholder="xxxx.apps.googleusercontent.com"
                className="w-full rounded-lg bg-[#191919] px-2.5 py-1.5 font-mono text-[11px] text-neutral-100 ring-1 ring-white/10 focus:outline-none focus:ring-amber-400/60"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-neutral-400">
                Desktop Client Secret (opcional no mobile, exigido pelo Google no Desktop)
              </label>
              <input
                type="password"
                value={desktopClientSecret}
                onChange={(e) => setDesktopClientSecret(e.target.value)}
                placeholder="GOCSPX-..."
                className="w-full rounded-lg bg-[#191919] px-2.5 py-1.5 font-mono text-[11px] text-neutral-100 ring-1 ring-white/10 focus:outline-none focus:ring-amber-400/60"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="rounded-xl bg-[#222222] p-3 ring-1 ring-white/5">
              <label className="mb-1 flex items-center justify-between text-[11px] text-neutral-300">
                <span>iOS Client ID</span>
                {platform === 'ios' && (
                  <span className="text-[10px] text-amber-300">Este aparelho</span>
                )}
              </label>
              <input
                type="text"
                value={iosClientId}
                onChange={(e) => setIosClientId(e.target.value)}
                placeholder="xxxx.apps.googleusercontent.com"
                className="w-full rounded-lg bg-[#191919] px-2.5 py-1.5 font-mono text-[11px] text-neutral-100 ring-1 ring-white/10 focus:outline-none focus:ring-amber-400/60"
              />
            </div>

            <div className="rounded-xl bg-[#222222] p-3 ring-1 ring-white/5">
              <label className="mb-1 flex items-center justify-between text-[11px] text-neutral-300">
                <span>Android Client ID</span>
                {platform === 'android' && (
                  <span className="text-[10px] text-amber-300">Este aparelho</span>
                )}
              </label>
              <input
                type="text"
                value={androidClientId}
                onChange={(e) => setAndroidClientId(e.target.value)}
                placeholder="xxxx.apps.googleusercontent.com"
                className="w-full rounded-lg bg-[#191919] px-2.5 py-1.5 font-mono text-[11px] text-neutral-100 ring-1 ring-white/10 focus:outline-none focus:ring-amber-400/60"
              />
            </div>
          </div>

          <div className="rounded-xl bg-[#222222] p-3 ring-1 ring-white/5">
            <label className="mb-1 flex items-center justify-between text-[11px] text-neutral-300">
              <span>Web Client ID (opcional — navegador local)</span>
              {platform === 'web' && (
                <span className="text-[10px] text-amber-300">Este aparelho</span>
              )}
            </label>
            <input
              type="text"
              value={webClientId}
              onChange={(e) => setWebClientId(e.target.value)}
              placeholder="xxxx.apps.googleusercontent.com"
              className="w-full rounded-lg bg-[#191919] px-2.5 py-1.5 font-mono text-[11px] text-neutral-100 ring-1 ring-white/10 focus:outline-none focus:ring-amber-400/60"
            />
          </div>
        </div>

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => handleSave(false)}
            className="rounded-xl bg-[#3a3a3a] px-3.5 py-2 text-xs font-medium text-neutral-200 hover:bg-[#4a4a4a] transition"
          >
            Salvar
          </button>
          <button
            type="button"
            onClick={() => handleSave(true)}
            className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-neutral-950 hover:bg-amber-300 transition"
          >
            Salvar e Entrar com Google
          </button>
        </div>
      </div>
    </div>
  );
};

export const GoogleSyncButton: React.FC<GoogleSyncButtonProps> = ({ variant = 'toolbar' }) => {
  const session = useGoogleSyncStore((s) => s.session);
  const status = useGoogleSyncStore((s) => s.status);
  const lastSyncedAt = useGoogleSyncStore((s) => s.lastSyncedAt);
  const rootFolderId = useGoogleSyncStore((s) => s.rootFolderId);
  const pendingChanges = useGoogleSyncStore((s) => s.pendingChanges);
  const error = useGoogleSyncStore((s) => s.error);
  const progress = useGoogleSyncStore((s) => s.progress);
  const lastConflicts = useGoogleSyncStore((s) => s.lastConflicts);
  const login = useGoogleSyncStore((s) => s.login);
  const logout = useGoogleSyncStore((s) => s.logout);
  const syncNow = useGoogleSyncStore((s) => s.syncNow);
  const cancelSync = useGoogleSyncStore((s) => s.cancelSync);
  const setSetupModalOpen = useGoogleSyncStore((s) => s.setSetupModalOpen);

  const [menuOpen, setMenuOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [menuOpen]);

  const handleDisconnectedClick = () => {
    const creds = getGoogleOAuthCredentials();
    if (!creds.configured) {
      setSetupModalOpen(true);
      return;
    }
    void login();
  };

  const renderStatusIcon = () => {
    if (status === 'syncing') {
      return <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-300" />;
    }
    if (status === 'offline') {
      return <CloudOff className="h-3.5 w-3.5 text-neutral-400" />;
    }
    if (status === 'error') {
      return <AlertCircle className="h-3.5 w-3.5 text-rose-400" />;
    }
    return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />;
  };

  const driveFolderUrl = rootFolderId
    ? `https://drive.google.com/drive/folders/${encodeURIComponent(rootFolderId)}`
    : 'https://drive.google.com/drive/my-drive';

  const baseButtonCls =
    variant === 'floating'
      ? 'flex h-8 [@media(hover:none)]:h-9 items-center gap-1.5 rounded-full bg-[#252525]/90 px-2.5 text-[11px] font-medium text-neutral-200 shadow-lg ring-1 ring-white/10 backdrop-blur hover:bg-[#353535] transition cursor-pointer'
      : 'flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[#2a2a2a] px-2.5 text-[11px] font-medium text-neutral-200 hover:bg-[#444444] transition cursor-pointer';

  if (!session) {
    return (
      <div
        className="relative shrink-0"
        ref={wrapperRef}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          data-testid="google-sync-login-btn"
          title="Conectar Google Drive (Meu Drive/Cifra)"
          aria-label="Conectar Google Drive"
          onClick={(e) => {
            e.stopPropagation();
            handleDisconnectedClick();
          }}
          className={baseButtonCls}
        >
          <Cloud className="h-3.5 w-3.5 text-amber-300 shrink-0" />
          <span className="hidden xl:inline">Google Drive</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className="relative shrink-0"
      ref={wrapperRef}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        data-testid="google-sync-status-btn"
        aria-label="Conta Google Drive"
        aria-expanded={menuOpen}
        title={`Google Drive (${session.user.email}) — ${
          status === 'syncing'
            ? 'Sincronizando...'
            : status === 'offline'
              ? 'Offline (alterações salvas localmente)'
              : status === 'error'
                ? error || 'Erro de sincronização'
                : `Sincronizado (${formatSyncTime(lastSyncedAt)})`
        }`}
        onClick={(e) => {
          e.stopPropagation();
          setMenuOpen((v) => !v);
        }}
        className={baseButtonCls}
      >
        {renderStatusIcon()}
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-400/20 text-[10px] font-bold text-amber-300">
          {getUserInitials(session.user.name, session.user.email)}
        </span>
        {pendingChanges > 0 && status !== 'syncing' && (
          <span className="rounded-full bg-amber-400/20 px-1.5 text-[10px] font-semibold text-amber-300">
            {pendingChanges}
          </span>
        )}
      </button>

      {menuOpen && (
        <div
          role="dialog"
          aria-label="Menu da conta Google Drive"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute right-0 top-[calc(100%+6px)] z-50 w-72 max-w-[calc(100vw-24px)] max-h-[75dvh] overflow-y-auto rounded-2xl bg-[#282828] p-3.5 text-left text-neutral-100 shadow-2xl ring-1 ring-white/15"
        >
          <div className="flex items-center gap-2.5 border-b border-white/10 pb-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-400/20 text-xs font-bold text-amber-300 ring-1 ring-amber-400/30">
              {getUserInitials(session.user.name, session.user.email)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-neutral-100">
                {session.user.name}
              </div>
              <div className="truncate text-[11px] text-neutral-400">{session.user.email}</div>
            </div>
          </div>

          <div className="mt-3 space-y-2 text-[11.5px]">
            <div className="flex items-center justify-between text-neutral-300">
              <span className="flex items-center gap-1.5">
                {renderStatusIcon()}
                <span>
                  {status === 'syncing'
                    ? 'Sincronizando…'
                    : status === 'offline'
                      ? 'Modo offline'
                      : status === 'error'
                        ? 'Erro no sync'
                        : 'Sincronizado'}
                </span>
              </span>
              <span className="text-[10.5px] text-neutral-400">
                {formatSyncTime(lastSyncedAt)}
              </span>
            </div>

            {progress && status === 'syncing' && (
              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-amber-400 transition-all"
                    style={{
                      width: `${Math.min(100, Math.round((progress.done / Math.max(1, progress.total)) * 100))}%`,
                    }}
                  />
                </div>
                <div className="text-[10px] text-neutral-400">
                  {progress.phase === 'checking'
                    ? 'Verificando Meu Drive/Cifra…'
                    : progress.phase === 'finalizing'
                      ? 'Atualizando manifesto…'
                      : `${progress.done} de ${progress.total} arquivos`}
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-lg bg-rose-500/15 px-2.5 py-2 text-[11px] text-rose-200 ring-1 ring-rose-500/30">
                {error}
              </div>
            )}

            {lastConflicts.length > 0 && (
              <div className="rounded-lg bg-amber-500/15 px-2.5 py-2 text-[11px] text-amber-200 ring-1 ring-amber-400/30">
                {lastConflicts.length} conflito(s) offline preservado(s) como nova versão sem perda.
              </div>
            )}

            <div className="pt-1 flex flex-col gap-1.5">
              {status === 'syncing' ? (
                <button
                  type="button"
                  onClick={() => cancelSync()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-amber-400/20 px-3 py-1.5 text-xs font-semibold text-amber-200 ring-1 ring-amber-400/40 hover:bg-amber-400/30 transition"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Cancelar sincronização</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void syncNow('manual')}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-3 py-1.5 text-xs font-bold text-neutral-950 hover:bg-amber-300 disabled:opacity-50 transition"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Sincronizar agora</span>
                </button>
              )}

              <a
                href={driveFolderUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex w-full items-center justify-between rounded-xl bg-[#343434] px-3 py-1.5 text-[11.5px] text-neutral-200 hover:bg-[#404040] transition"
              >
                <span>Abrir Meu Drive/Cifra</span>
                <ExternalLink className="h-3.5 w-3.5 text-neutral-400" />
              </a>

              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  useSettingsStore.getState().setSettingsModalOpen(true);
                }}
                className="flex w-full items-center justify-between rounded-xl bg-[#343434] px-3 py-1.5 text-[11.5px] text-neutral-200 hover:bg-[#404040] transition"
              >
                <span>Configurações de áudio no Drive</span>
                <Settings2 className="h-3.5 w-3.5 text-amber-300" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setSetupModalOpen(true);
                }}
                className="flex w-full items-center justify-between rounded-xl bg-[#343434] px-3 py-1.5 text-[11.5px] text-neutral-300 hover:bg-[#404040] transition"
              >
                <span>Credenciais Google OAuth</span>
                <Settings2 className="h-3.5 w-3.5 text-neutral-400" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void logout();
                }}
                className="mt-1 flex w-full items-center justify-between rounded-xl bg-rose-500/10 px-3 py-1.5 text-[11.5px] text-rose-300 hover:bg-rose-500/20 transition"
              >
                <span>Desconectar conta</span>
                <LogOut className="h-3.5 w-3.5" />
              </button>
              <p className="px-1 text-[10px] text-neutral-500">
                Desconectar mantém todas as cifras e setlists salvas neste aparelho.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
