import React, { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, CheckCircle2, ExternalLink, RefreshCw, X } from 'lucide-react';
import {
  APP_VERSION,
  checkForAppUpdate,
  GITHUB_RELEASES_PAGE,
  installAppUpdate,
  platformDisplayName,
  type UpdateCheckResult,
} from '../../core/updates/appUpdater';
import { useCifraStore } from '../../store/useCifraStore';
import { useViewportClamp } from '../hooks/useViewportClamp';

interface UpdateCheckButtonProps {
  /** 'toolbar' sits cleanly beside Comandos in Editor Mode; 'floating' sits discreetly top-right in Visualization Mode */
  variant?: 'toolbar' | 'floating';
}

export const UpdateCheckButton: React.FC<UpdateCheckButtonProps> = ({ variant = 'toolbar' }) => {
  const showToast = useCifraStore((s) => s.showToast);

  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  useViewportClamp(popoverRef, open);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const runCheck = async () => {
    setChecking(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const info = await checkForAppUpdate();
      setResult(info);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao checar atualizações.');
    } finally {
      setChecking(false);
    }
  };

  const handleToggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen && !checking) {
      void runCheck();
    }
  };

  const handleInstall = async () => {
    if (!result || installing) return;
    setInstalling(true);
    setErrorMsg(null);
    setStatusMsg('Baixando atualização...');
    try {
      const outcome = await installAppUpdate(result);
      setStatusMsg(outcome.message);
      showToast(outcome.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao instalar atualização.';
      setErrorMsg(msg);
      setStatusMsg(null);
    } finally {
      setInstalling(false);
    }
  };

  const hasUpdate = Boolean(result?.hasUpdate);

  const buttonCls =
    variant === 'floating'
      ? 'relative flex h-7 w-7 [@media(hover:none)]:h-9 [@media(hover:none)]:w-9 items-center justify-center rounded-full bg-neutral-900/55 text-neutral-400/80 ring-1 ring-white/10 backdrop-blur-sm hover:bg-neutral-900/85 hover:text-neutral-100 transition cursor-pointer'
      : 'relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#2a2a2a] text-neutral-400 hover:bg-[#444444] hover:text-neutral-100 transition cursor-pointer';

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        data-testid={`update-check-btn-${variant}`}
        title={`Verificar atualizações (v${APP_VERSION})`}
        aria-label="Verificar atualizações"
        aria-expanded={open}
        onClick={handleToggle}
        className={buttonCls}
      >
        <RefreshCw className={`h-3.5 w-3.5 ${checking || installing ? 'animate-spin text-amber-300' : ''}`} />
        {hasUpdate && (
          <span
            aria-label="Atualização disponível"
            className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]"
          />
        )}
      </button>

      {open && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="Verificar atualizações"
          data-testid="update-check-popover"
          className="absolute right-0 top-[calc(100%+6px)] z-50 w-64 max-w-[calc(100vw-24px)] max-h-[75dvh] overflow-y-auto rounded-xl bg-[#252525] p-3 text-xs text-neutral-200 shadow-2xl ring-1 ring-white/15"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
              Atualizações · v{APP_VERSION}
            </span>
            <button
              type="button"
              aria-label="Fechar"
              onClick={() => setOpen(false)}
              className="rounded p-0.5 text-neutral-400 hover:bg-white/10 hover:text-white transition"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {checking ? (
            <div className="flex items-center gap-2 py-2 text-neutral-300">
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-300" />
              <span>Verificando no GitHub...</span>
            </div>
          ) : errorMsg ? (
            <div className="space-y-2">
              <p className="text-[11px] text-rose-300">{errorMsg}</p>
              <button
                type="button"
                onClick={() => void runCheck()}
                className="w-full rounded-lg bg-[#353535] py-1.5 text-[11px] font-medium text-neutral-100 hover:bg-white/15 transition"
              >
                Tentar novamente
              </button>
            </div>
          ) : result ? (
            <div className="space-y-2">
              {result.hasUpdate ? (
                <>
                  <div className="rounded-lg bg-amber-500/15 px-2.5 py-2 ring-1 ring-amber-400/30">
                    <div className="font-semibold text-amber-300">
                      Nova versão v{result.latestVersion} disponível!
                    </div>
                    <div className="mt-0.5 text-[10.5px] text-neutral-300">
                      Plataforma: {platformDisplayName(result.platform)}
                      {result.assetName ? ` · ${result.assetName}` : ''}
                    </div>
                  </div>

                  {statusMsg && (
                    <div className="text-[11px] text-emerald-300">{statusMsg}</div>
                  )}

                  <button
                    type="button"
                    data-testid="update-install-btn"
                    disabled={installing}
                    onClick={() => void handleInstall()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-400 py-1.5 text-xs font-bold text-neutral-950 hover:bg-amber-300 disabled:opacity-50 transition"
                  >
                    <ArrowDownToLine className="h-3.5 w-3.5" />
                    <span>{installing ? 'Instalando...' : 'Baixar e instalar'}</span>
                  </button>
                </>
              ) : (
                <div className="flex items-center gap-2 rounded-lg bg-emerald-500/10 px-2.5 py-2 text-emerald-300 ring-1 ring-emerald-500/20">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Você está na versão mais recente (v{result.currentVersion}).</span>
                </div>
              )}

              <div className="flex items-center justify-between pt-1 text-[10.5px] text-neutral-400">
                <button
                  type="button"
                  onClick={() => void runCheck()}
                  className="hover:text-neutral-200 transition"
                >
                  Verificar novamente
                </button>
                <a
                  href={result.releaseUrl || GITHUB_RELEASES_PAGE}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                >
                  <span>GitHub</span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};
