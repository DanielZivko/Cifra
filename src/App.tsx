import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronsRight, Headphones, Music, Pause, RotateCcw, X } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { useCifraStore } from './store/useCifraStore';
import { useSettingsStore } from './store/useSettingsStore';
import { cifraDb, flushPendingDbWrites, recordAudioPlayedAt } from './store/db';
import type { IrealPlaylistInput } from './core/library/libraryUtils';
import { isNativeMacApp } from './platform/tauriBridge';
import { useScreenWakeLock } from './platform/screenWakeLock';
import { triggerHaptic } from './platform/haptics';
import { CifraAudioController } from './audio/audioController';
import { useSongAudioLoader } from './audio/useSongAudioLoader';
import {
  attachLocalAudioFileToActiveSong,
  isSupportedAudioFile,
} from './audio/localAudioPersistence';
import { useKeyEngine } from './ui/keyboard/useKeyEngine';
import { useCompactViewport } from './ui/hooks/useCompactViewport';
import { Sidebar } from './ui/components/Sidebar';
import { Toolbar } from './ui/components/Toolbar';
import { Inspector } from './ui/components/Inspector';
import { PlayerDock } from './ui/components/PlayerDock';
import { RhythmDock } from './ui/components/RhythmDock';
import { StaffDock } from './ui/components/StaffDock';
import { StageViewBar } from './ui/components/StageViewBar';
import { StageMiniPlayer } from './ui/components/StageMiniPlayer';
import { UpdateCheckButton } from './ui/components/UpdateCheckButton';
import { GoogleOAuthSetupModal, GoogleSyncButton } from './ui/components/GoogleSyncButton';
import { SettingsModal } from './ui/components/SettingsModal';
import { DuplicateVersionsModal } from './ui/components/DuplicateVersionsModal';
import { useGoogleSyncStore } from './sync/useGoogleSyncStore';
import { SheetCanvas } from './ui/sheet/SheetCanvas';
import { LineStripCanvas } from './ui/sheet/LineStripCanvas';
import {
  CommandPaletteModal,
  ImportConflictModal,
  MobileChordBar,
  PatternCompactorModal,
} from './ui/components/Modals';

function isDesktopViewport(): boolean {
  if (typeof window === 'undefined') return true;
  if (window.innerWidth < 768) return false;
  // Short landscape smartphones (<= 520px tall) use compact drawer layout instead of permanent sidebars
  if (window.innerHeight > 0 && window.innerHeight <= 520) return false;
  // On touch tablets in portrait (< 1024px), default the Setlists sidebar collapsed so the sheet gets full width
  const isTouchDevice =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  if (isTouchDevice && window.innerWidth < 1024) return false;
  return true;
}

export const App: React.FC = () => {
  const initLibrary = useCifraStore((s) => s.initLibrary);
  const focusMode = useCifraStore((s) => s.focusMode);
  const stageTransposeSemitones = useCifraStore((s) => s.stageTransposeSemitones);
  const stagePreferFlat = useCifraStore((s) => s.stagePreferFlat);
  const stageZoom = useCifraStore((s) => s.stageZoom);
  const resetStageZoom = useCifraStore((s) => s.resetStageZoom);
  const stagePageLayout = useSettingsStore((s) => s.stagePageLayout);
  const audioVolume = useSettingsStore((s) => s.audioVolume);
  const stageLineZoom = useSettingsStore((s) => s.stageLineZoom);
  const resetStageLineZoom = useSettingsStore((s) => s.resetStageLineZoom);
  const stageAutoScrollActive = useCifraStore((s) => s.stageAutoScrollActive);
  const setStageAutoScrollActive = useCifraStore((s) => s.setStageAutoScrollActive);
  const stageTotalPages = useCifraStore((s) => s.stageTotalPages);
  const activeSongId = useCifraStore((s) => s.activeSongId);
  const activeSetlistId = useCifraStore((s) => s.activeSetlistId);
  const songs = useCifraStore((s) => s.songs);
  const setlists = useCifraStore((s) => s.setlists);
  const audioIsPlaying = useCifraStore((s) => s.audioRuntime.isPlaying);
  const audioBackend = useCifraStore((s) => s.audioRuntime.backend);
  const activeStageZoom = stagePageLayout === 'line' ? stageLineZoom : stageZoom;
  const sidebarOpen = useCifraStore((s) => s.sidebarOpen);
  const sidebarExpanded = useCifraStore((s) => s.sidebarExpanded);
  const inspectorOpen = useCifraStore((s) => s.inspectorOpen);
  const toastMessage = useCifraStore((s) => s.toastMessage);

  const audioRef = useRef<CifraAudioController | null>(null);
  const attachYouTubeContainer = useCallback((el: HTMLDivElement | null) => {
    audioRef.current?.attachYouTubeContainer(el);
  }, []);
  const dragDepthRef = useRef(0);
  const stageGestureRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const suppressStageClickUntilRef = useRef<number>(0);
  const [draggingAudio, setDraggingAudio] = useState(false);
  // Default open on desktop in Visualization Mode; collapsed slide-over drawer on mobile phones
  const [stageSidebarOpen, setStageSidebarOpen] = useState<boolean>(() => isDesktopViewport());
  const [stageFullscreen, setStageFullscreen] = useState<boolean>(false);
  const [singlePageHintVisible, setSinglePageHintVisible] = useState<boolean>(false);
  const [mobileDrawer, setMobileDrawer] = useState<'sidebar' | 'inspector' | null>(null);
  const [mobilePlayerOpen, setMobilePlayerOpen] = useState(false);
  const { isCompact, isLandscapePhone } = useCompactViewport();
  const hasModalChordEditor = useCifraStore(
    (s) =>
      s.staffEdit !== null ||
      s.rhythmEdit !== null ||
      s.inlineTextEdit !== null ||
      s.secondaryChordEdit !== null,
  );

  // Keep screen awake automatically whenever Visualization / Stage Mode is active
  useScreenWakeLock(focusMode);

  // One-time 2.5s touch zones hint the first time a touch user enters 1-page mode on a multi-page song
  useEffect(() => {
    if (!focusMode || stagePageLayout !== 'single' || stageTotalPages <= 1) {
      setSinglePageHintVisible(false);
      return;
    }
    const isTouch =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    if (!isTouch) return;
    const HINT_KEY = 'cifra_single_page_hint_seen_v1';
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem(HINT_KEY) === '1') {
        return;
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(HINT_KEY, '1');
      }
    } catch {
      // Ignore storage errors
    }
    setSinglePageHintVisible(true);
    const timer = setTimeout(() => setSinglePageHintVisible(false), 2500);
    return () => clearTimeout(timer);
  }, [focusMode, stagePageLayout, stageTotalPages]);

  // Sync active song metadata & hardware transport controls to OS MediaSession (lockscreen / Bluetooth)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !navigator.mediaSession) {
      return;
    }
    const ms = navigator.mediaSession;
    const activeSong = songs.find((s) => s.id === activeSongId) ?? songs[0];
    const activeSetlist = activeSetlistId
      ? setlists.find((sl) => sl.id === activeSetlistId)
      : undefined;
    try {
      if (activeSong && typeof MediaMetadata !== 'undefined') {
        ms.metadata = new MediaMetadata({
          title: activeSong.meta.title || 'Sem Título',
          artist: activeSong.meta.composer || 'Cifra',
          album: activeSetlist?.name || activeSong.meta.genre || 'Cifra',
        });
      }
      ms.playbackState = audioIsPlaying ? 'playing' : 'paused';
    } catch {
      // Ignore browser MediaSession metadata restrictions
    }
  }, [songs, setlists, activeSongId, activeSetlistId, audioIsPlaying]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !navigator.mediaSession) {
      return;
    }
    const ms = navigator.mediaSession;
    const safeSetHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Unsupported action on this browser
      }
    };
    safeSetHandler('play', () => audioRef.current?.play());
    safeSetHandler('pause', () => audioRef.current?.pause());
    safeSetHandler('seekbackward', (details) => {
      const offsetMs = (details?.seekOffset ?? 5) * 1000;
      audioRef.current?.rewindMs(offsetMs);
    });
    safeSetHandler('seekforward', (details) => {
      const ctrl = audioRef.current;
      if (!ctrl) return;
      const offsetMs = (details?.seekOffset ?? 5) * 1000;
      ctrl.seekToMs(ctrl.getCurrentTimeMs() + offsetMs);
    });
    safeSetHandler('previoustrack', () => useCifraStore.getState().stepActiveSongInSetlist(-1));
    safeSetHandler('nexttrack', () => useCifraStore.getState().stepActiveSongInSetlist(1));
    return () => {
      safeSetHandler('play', null);
      safeSetHandler('pause', null);
      safeSetHandler('seekbackward', null);
      safeSetHandler('seekforward', null);
      safeSetHandler('previoustrack', null);
      safeSetHandler('nexttrack', null);
    };
  }, []);

  // Android native hardware/gesture Back button handler: closes overlays/fullscreen cleanly instead of exiting the app
  const backStateRef = useRef({
    stageFullscreen,
    stageSidebarOpen,
    mobileDrawer,
    mobilePlayerOpen,
  });
  backStateRef.current = { stageFullscreen, stageSidebarOpen, mobileDrawer, mobilePlayerOpen };

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let handle: { remove: () => Promise<void> } | null = null;
    void CapApp.addListener('backButton', () => {
      const settings = useSettingsStore.getState();
      if (settings.settingsModalOpen) {
        settings.setSettingsModalOpen(false);
        return;
      }
      const st = useCifraStore.getState();
      if (st.commandPaletteOpen) {
        st.setCommandPaletteOpen(false);
        return;
      }
      if (st.patternModalOpen) {
        st.setPatternModalOpen(false);
        return;
      }
      if (st.duplicateModalOpen) {
        st.setDuplicateModalOpen(false);
        return;
      }
      if (st.pendingImportConflicts) {
        st.cancelImportConflict();
        return;
      }
      const ui = backStateRef.current;
      if (ui.mobileDrawer) {
        setMobileDrawer(null);
        return;
      }
      if (st.focusMode && ui.stageFullscreen) {
        setStageFullscreen(false);
        return;
      }
      if (st.focusMode && ui.stageSidebarOpen && typeof window !== 'undefined' && window.innerWidth < 768) {
        setStageSidebarOpen(false);
        return;
      }
      if (st.inlineTextEdit) {
        st.cancelInlineTextEdit();
        return;
      }
      if (st.secondaryChordEdit) {
        st.cancelSecondaryChordEdit();
        return;
      }
      if (st.staffEdit) {
        st.closeStaffEdit();
        return;
      }
      if (st.rhythmEdit) {
        if (st.rhythmEdit.selectedEventIndex !== null || st.rhythmEdit.selection !== null) {
          st.clearRhythmSelection();
        } else {
          st.closeRhythmEdit();
        }
        return;
      }
      if (ui.mobilePlayerOpen) {
        setMobilePlayerOpen(false);
        return;
      }
      if (!st.focusMode) {
        st.toggleFocusMode();
        return;
      }
      void CapApp.minimizeApp().catch(() => {});
    }).then((h) => {
      handle = h;
    });
    return () => {
      void handle?.remove();
    };
  }, []);

  useEffect(() => {
    if (focusMode) {
      setStageSidebarOpen(isDesktopViewport());
      setStageFullscreen(false);
      setMobileDrawer(null);
    } else {
      setStageFullscreen(false);
    }
  }, [focusMode]);

  if (!audioRef.current) {
    audioRef.current = new CifraAudioController({
      onTimeUpdate: (timeMs, durationMs) => {
        const st = useCifraStore.getState();
        st.updateAudioRuntime({ currentTimeMs: timeMs, durationMs });
        st.syncFollowTime(timeMs);
      },
      onPlayStateChange: (isPlaying) => {
        const st = useCifraStore.getState();
        st.updateAudioRuntime({ isPlaying });
        if (isPlaying) {
          recordAudioPlayedAt(st.activeSongId);
        }
        if (isPlaying && audioRef.current) {
          const nowMs = audioRef.current.getCurrentTimeMs();
          st.updateAudioRuntime({ currentTimeMs: nowMs });
          st.syncFollowTime(nowMs, true);
        }
      },
      onReady: (durationMs) => {
        useCifraStore.getState().updateAudioRuntime({ durationMs, ready: true, error: null });
      },
      onError: (error) => {
        useCifraStore.getState().updateAudioRuntime({ error, isPlaying: false });
      },
      onBackendChange: (backend) => {
        useCifraStore.getState().updateAudioRuntime({ backend });
      },
    });
    audioRef.current.setVolume(useSettingsStore.getState().audioVolume);
  }

  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      if (!useCifraStore.getState().initialized) {
        await initLibrary();
      }
      if (!cancelled) {
        void useGoogleSyncStore.getState().hydrateAuth();
      }
      if (cancelled || !isNativeMacApp()) return;
      try {
        const res = await fetch('/api/import-inbox', { cache: 'no-store' });
        if (res.status !== 200) return;
        const payload = (await res.json()) as {
          action?: string;
          playlists?: IrealPlaylistInput[];
          rawContent?: string;
          targetSetlistName?: string;
          skipExistingTitles?: boolean;
        };
        if (payload.action === 'recreateIrealPlaylists' && Array.isArray(payload.playlists)) {
          const summary = useCifraStore.getState().recreateIrealPlaylists(payload.playlists);
          await flushPendingDbWrites();
          const dbSongCount = await cifraDb.songs.count().catch(() => -1);
          const stateAfter = useCifraStore.getState();
          const setlistSnapshot = stateAfter.setlists.map((sl) => ({
            id: sl.id,
            name: sl.name,
            count: sl.entries?.length ?? 0,
          }));
          await fetch('/api/import-inbox/result', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ok: true,
              action: 'recreateIrealPlaylists',
              ...summary,
              dbSongCount,
              setlists: setlistSnapshot,
              importedAt: new Date().toISOString(),
            }),
          });
          await fetch('/api/import-inbox', { method: 'DELETE' });
          return;
        }
        if (!payload.rawContent) return;
        const summary = useCifraStore.getState().importCifraBundle(payload.rawContent, {
          targetSetlistName: payload.targetSetlistName,
          skipExistingTitles: payload.skipExistingTitles,
        });
        // Wait for queued Dexie IndexedDB writes to flush before acknowledging completion
        const dbSongCount = await cifraDb.songs.count().catch(() => -1);
        const stateAfter = useCifraStore.getState();
        const setlistSnapshot = stateAfter.setlists.map((sl) => ({
          id: sl.id,
          name: sl.name,
          count: sl.entries?.length ?? 0,
        }));
        await fetch('/api/import-inbox/result', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ok: true,
            ...summary,
            dbSongCount,
            setlists: setlistSnapshot,
            importedAt: new Date().toISOString(),
          }),
        });
        await fetch('/api/import-inbox', { method: 'DELETE' });
      } catch (err) {
        await fetch('/api/import-inbox/result', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        }).catch(() => {});
      }
    };
    void boot();
    const stopAutoSync = useGoogleSyncStore.getState().startAutoSyncListeners();
    return () => {
      cancelled = true;
      stopAutoSync();
      audioRef.current?.dispose();
    };
  }, [initLibrary]);

  // Keep saved song audio loaded across BOTH Visualization Mode & Editor Mode
  useSongAudioLoader(audioRef.current);

  // Automatic real-time audio pitch transposition in Visualization Mode matching the visual key
  // (only for local/decoded Web Audio files — YouTube IFrame audio always stays at original pitch!)
  useEffect(() => {
    const effectivePitch =
      focusMode && audioBackend === 'local' ? stageTransposeSemitones : 0;
    audioRef.current?.setPitchSemitones(effectivePitch);
  }, [focusMode, audioBackend, stageTransposeSemitones]);

  // Keep master playback volume synced with persisted user setting across Editor & Visualization modes
  useEffect(() => {
    audioRef.current?.setVolume(audioVolume);
  }, [audioVolume]);

  // Global ultra-fast keyboard engine
  useKeyEngine(audioRef.current);

  // Global window Drag & Drop for attaching local audio files directly to the active song
  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setDraggingAudio(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDraggingAudio(false);
      }
    };

    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setDraggingAudio(false);

      const files = Array.from(e.dataTransfer?.files ?? []);
      const st = useCifraStore.getState();

      const bundleFile = files.find((f) => /\.(cifra|json|html|htm)$/i.test(f.name));
      if (bundleFile) {
        void bundleFile
          .text()
          .then((text) => st.importCifraBundle(text))
          .catch((err) =>
            st.showToast(err instanceof Error ? err.message : 'Erro ao importar .cifra.'),
          );
        return;
      }

      const audioFile = files.find(isSupportedAudioFile);

      if (!audioFile) {
        if (files.length > 0) {
          st.showToast('Formato não suportado. Arraste um arquivo de áudio (MP3, WAV, M4A, FLAC, OGG).');
        }
        return;
      }

      const activeTitle = st.getActiveSong().meta.title.trim() || 'Sem Título';
      void attachLocalAudioFileToActiveSong(audioFile, audioRef.current).then(() => {
        const updatedTitle = useCifraStore.getState().getActiveSong().meta.title.trim() || activeTitle;
        useCifraStore.getState().showToast(`Áudio "${audioFile.name}" vinculado a "${updatedTitle}"!`);
      });
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  const dropOverlay = draggingAudio ? (
    <div
      data-testid="audio-drop-overlay"
      className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs"
    >
      <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-amber-400 bg-[#252525]/95 px-8 py-6 text-center shadow-2xl">
        <Music className="h-9 w-9 text-amber-400" />
        <div className="text-sm font-semibold text-neutral-100">
          Solte o arquivo de áudio aqui
        </div>
        <div className="text-xs text-neutral-300">
          Será vinculado à música{' '}
          <strong className="text-amber-300">
            {useCifraStore.getState().getActiveSong().meta.title.trim() || 'Sem Título'}
          </strong>
        </div>
      </div>
    </div>
  ) : null;

  const isInteractiveStageTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    return Boolean(
      target.closest(
        'button, a, input, textarea, select, [role="button"], [role="dialog"], [role="listbox"], [data-stage-interactive="true"]',
      ),
    );
  };

  const handleStageGestureStart = (clientX: number, clientY: number, target: EventTarget | null) => {
    if (isInteractiveStageTarget(target)) {
      stageGestureRef.current = null;
      return;
    }
    stageGestureRef.current = { x: clientX, y: clientY, time: performance.now() };
  };

  const handleStageGestureEnd = (clientX: number, clientY: number) => {
    const start = stageGestureRef.current;
    stageGestureRef.current = null;
    if (!start) return;
    const dx = clientX - start.x;
    const dy = clientY - start.y;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    // In "Em linha" mode, horizontal dragging scrolls/peeks the strip instead of switching songs
    if (useSettingsStore.getState().stagePageLayout === 'line') {
      if (absX >= 10 || absY >= 10) {
        suppressStageClickUntilRef.current = performance.now() + 300;
      }
      return;
    }

    // When zoomed in, dragging pans the zoomed sheet instead of swiping songs or toggling fullscreen
    if (useCifraStore.getState().stageZoom > 1.001) {
      if (absX >= 10 || absY >= 10) {
        suppressStageClickUntilRef.current = performance.now() + 300;
      }
      return;
    }

    // Horizontal drag / finger swipe (>48px and clearly horizontal):
    // In single-page mode with 2+ pages, turn pages first; at page boundaries (or 'all' mode), step song in setlist!
    if (absX >= 48 && absX > absY * 1.25) {
      suppressStageClickUntilRef.current = performance.now() + 400;
      const delta: -1 | 1 = dx < 0 ? 1 : -1;
      const st = useCifraStore.getState();
      if (st.stepStagePage(delta)) {
        triggerHaptic(12);
      } else {
        st.stepActiveSongInSetlist(delta);
        triggerHaptic(14);
      }
    }
  };

  const handleStageSheetClick = (e: React.MouseEvent<HTMLElement>) => {
    if (performance.now() < suppressStageClickUntilRef.current) return;
    if (isInteractiveStageTarget(e.target)) return;

    const st = useCifraStore.getState();
    const layout = useSettingsStore.getState().stagePageLayout;
    if (layout === 'single' && st.stageTotalPages > 1 && st.stageZoom <= 1.001) {
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width > 0) {
        const relX = (e.clientX - rect.left) / rect.width;
        if (relX >= 0.65) {
          if (st.stepStagePage(1)) triggerHaptic(12);
          return;
        }
        if (relX <= 0.35) {
          if (st.stepStagePage(-1)) triggerHaptic(12);
          return;
        }
      }
    }

    setStageFullscreen((v) => !v);
  };

  const handleStagePinchStart = useCallback(() => {
    stageGestureRef.current = null;
    suppressStageClickUntilRef.current = performance.now() + 500;
  }, []);

  const handleStagePinchEnd = useCallback(() => {
    stageGestureRef.current = null;
    suppressStageClickUntilRef.current = performance.now() + 450;
  }, []);

  const handleStageDragOrPanEnd = useCallback(() => {
    stageGestureRef.current = null;
    suppressStageClickUntilRef.current = performance.now() + 350;
  }, []);

  const handleToggleStageSidebar = useCallback(() => {
    setStageSidebarOpen((v) => !v);
  }, []);

  // Persistent subtle YouTube IFrame audio host (mounted ONCE across Editor & Visualization modes
  // so toggling modes or fullscreen never interrupts YouTube playback).
  // Kept at 200x112 so YouTube ABR selects lowest quality (144p/240p) for fast startup, and
  // positioned off-viewport (-9999px) so cross-origin GPU video compositor surfaces never paint
  // over any part of the UI.
  const youtubeAudioHost = (
    <div
      ref={attachYouTubeContainer}
      data-testid="youtube-audio-host"
      aria-hidden="true"
      style={{
        position: 'fixed',
        left: -9999,
        top: -9999,
        width: 200,
        height: 112,
        opacity: 0.001,
        pointerEvents: 'none',
        overflow: 'hidden',
      }}
    />
  );

  // Read-Only Visualization / Stage Mode: top stage bar + fit-to-screen cropped chord sheet + toggleable left songs/setlists drawer + compact bottom mini player!
  // 1 tap/click on sheet toggles full-bleed distraction-free fullscreen; horizontal swipe changes songs!
  const activeView = focusMode ? (
      <div
        data-testid="stage-root"
        data-fullscreen={stageFullscreen ? 'true' : 'false'}
        className={`relative flex h-[100dvh] w-screen flex-col overflow-hidden select-none ${
          stageFullscreen
            ? 'gap-0 bg-[#1e1e1e] safe-area-fullscreen'
            : 'gap-2 sm:gap-3 bg-[#262626] safe-area-screen'
        }`}
      >
        {!stageFullscreen && (
          <StageViewBar
            sidebarOpen={stageSidebarOpen}
            onToggleSidebar={handleToggleStageSidebar}
          />
        )}

        <div className="relative flex min-h-0 flex-1 gap-3">
          {/* Setlists panel: docked left on desktop (default open), slide-over drawer on mobile & landscape phones */}
          {!stageFullscreen && stageSidebarOpen && (
            <div
              data-testid="stage-sidebar-panel"
              className={
                isCompact
                  ? 'fixed inset-0 z-50 flex'
                  : `fixed inset-0 z-50 flex md:static md:inset-auto md:z-auto md:h-full md:shrink-0 ${
                      sidebarExpanded ? 'md:w-2/3' : ''
                    }`
              }
            >
              <div
                className={`absolute inset-0 bg-black/65 ${isCompact ? '' : 'md:hidden'}`}
                onClick={() => setStageSidebarOpen(false)}
              />
              <div
                className={`relative z-10 flex h-full max-w-[84vw] safe-area-drawer-left ${
                  isCompact ? '' : `md:max-w-none md:p-0 ${sidebarExpanded ? 'md:w-full' : ''}`
                }`}
              >
                <Sidebar resizable={!isCompact} />
                <button
                  type="button"
                  aria-label="Fechar lista de músicas"
                  onClick={() => setStageSidebarOpen(false)}
                  className={`ml-1.5 mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#252525]/95 text-neutral-200 shadow-lg ring-1 ring-white/15 ${
                    isCompact ? '' : 'md:hidden'
                  }`}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          <main
            data-testid="stage-sheet-area"
            onClick={handleStageSheetClick}
            onTouchStart={(e) => {
              if (e.touches.length >= 2) {
                stageGestureRef.current = null;
                suppressStageClickUntilRef.current = performance.now() + 500;
                return;
              }
              if (e.touches.length === 1) {
                handleStageGestureStart(e.touches[0].clientX, e.touches[0].clientY, e.target);
              }
            }}
            onTouchEnd={(e) => {
              if (e.changedTouches.length >= 1) {
                handleStageGestureEnd(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
              }
            }}
            onPointerDown={(e) => {
              if (e.pointerType !== 'touch' && e.button === 0) {
                handleStageGestureStart(e.clientX, e.clientY, e.target);
              }
            }}
            onPointerUp={(e) => {
              if (e.pointerType !== 'touch') {
                handleStageGestureEnd(e.clientX, e.clientY);
              }
            }}
            className={`relative flex min-w-0 flex-1 items-center justify-center overflow-hidden ${
              stagePageLayout === 'line'
                ? 'touch-none'
                : stageZoom > 1.001
                  ? 'touch-pan-x touch-pan-y'
                  : 'touch-pan-y cursor-pointer'
            } ${
              stageFullscreen
                ? 'rounded-lg bg-[#242424] p-0'
                : 'rounded-2xl bg-[#303030] p-1.5 sm:p-2'
            }`}
          >
            {/* Discreet top-right Google Drive sync + GitHub update checker (isolated from stage fullscreen taps) */}
            {!stageFullscreen && (
              <div
                data-stage-interactive="true"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                className="absolute right-2.5 top-2.5 z-20 flex items-center gap-1.5"
              >
                <GoogleSyncButton variant="floating" />
                <UpdateCheckButton variant="floating" />
              </div>
            )}

            {stagePageLayout === 'line' ? (
              <LineStripCanvas
                audioController={audioRef.current}
                transposeSemitones={stageTransposeSemitones}
                preferFlat={stagePreferFlat}
                onStagePinchStart={handleStagePinchStart}
                onStagePinchEnd={handleStagePinchEnd}
                onStageDragEnd={handleStageDragOrPanEnd}
              />
            ) : (
              <SheetCanvas
                audioController={audioRef.current}
                readOnly
                transposeSemitones={stageTransposeSemitones}
                preferFlat={stagePreferFlat}
                onStagePinchStart={handleStagePinchStart}
                onStagePinchEnd={handleStagePinchEnd}
                onStagePanEnd={handleStageDragOrPanEnd}
              />
            )}

            {/* Discreet bottom-left floating Auto-Scroll / Audio toggle while in Fullscreen "Em linha" mode */}
            {stageFullscreen && stagePageLayout === 'line' && (
              <button
                type="button"
                data-testid="stage-fullscreen-line-ctrl"
                aria-label={
                  audioIsPlaying
                    ? 'Pausar áudio'
                    : stageAutoScrollActive
                      ? 'Pausar auto-scroll'
                      : 'Iniciar auto-scroll'
                }
                title={
                  audioIsPlaying
                    ? 'Pausar áudio'
                    : stageAutoScrollActive
                      ? 'Pausar auto-scroll'
                      : 'Iniciar auto-scroll (sem áudio)'
                }
                onClick={(e) => {
                  e.stopPropagation();
                  if (audioIsPlaying) {
                    audioRef.current?.pause();
                  } else {
                    setStageAutoScrollActive(!stageAutoScrollActive);
                  }
                }}
                className={`absolute bottom-3 left-3 z-20 flex min-h-[40px] [@media(hover:none)]:min-h-[44px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold shadow-2xl backdrop-blur transition active:scale-95 cursor-pointer ${
                  audioIsPlaying
                    ? 'bg-amber-400/90 text-neutral-950 ring-1 ring-amber-300'
                    : stageAutoScrollActive
                      ? 'bg-emerald-400/90 text-neutral-950 ring-1 ring-emerald-300'
                      : 'bg-[#1f1f1f]/75 text-emerald-300 ring-1 ring-emerald-400/40 hover:bg-[#1f1f1f]/95'
                }`}
              >
                {audioIsPlaying ? (
                  <>
                    <Pause className="h-3.5 w-3.5 fill-current shrink-0" />
                    <span>Áudio</span>
                  </>
                ) : stageAutoScrollActive ? (
                  <>
                    <Pause className="h-3.5 w-3.5 fill-current shrink-0" />
                    <span>Auto-scroll</span>
                  </>
                ) : (
                  <>
                    <ChevronsRight className="h-4 w-4 shrink-0" />
                    <span>Auto-scroll</span>
                  </>
                )}
              </button>
            )}

            {/* One-time subtle 2.5s touch zones guide in 1-page multi-page mode */}
            {singlePageHintVisible && stagePageLayout === 'single' && stageTotalPages > 1 && (
              <div
                data-testid="single-page-touch-hint"
                className="pointer-events-none absolute bottom-4 left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#1a1a1a]/90 px-4 py-1.5 text-[11px] font-medium text-amber-200 shadow-2xl ring-1 ring-amber-400/40 backdrop-blur"
              >
                ‹ Anterior · Centro: tela cheia · Próxima ›
              </div>
            )}

            {/* Floating bottom-right button to reset zoom back to 100% whenever zoomed */}
            {Math.round(activeStageZoom * 100) !== 100 && (
              <button
                type="button"
                data-testid="stage-zoom-reset-btn"
                aria-label="Voltar visualização ao normal (100%)"
                title="Voltar visualização ao normal (100% · Ctrl+0)"
                onClick={(e) => {
                  e.stopPropagation();
                  if (stagePageLayout === 'line') {
                    resetStageLineZoom();
                  } else {
                    resetStageZoom();
                  }
                }}
                className="absolute bottom-3 right-3 z-20 flex [@media(hover:none)]:min-h-[42px] [@media(hover:none)]:px-4 [@media(hover:none)]:text-sm items-center gap-1.5 rounded-full bg-[#1f1f1f]/92 px-3 py-1.5 text-xs font-semibold text-amber-300 shadow-2xl ring-1 ring-amber-400/45 backdrop-blur hover:bg-[#2a2a2a] hover:text-amber-200 active:scale-95 transition cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                <span className="tabular-nums">{Math.round(activeStageZoom * 100)}%</span>
                <span className="font-medium text-neutral-300">· Normal</span>
              </button>
            )}
          </main>
        </div>

        {!stageFullscreen && <StageMiniPlayer audioController={audioRef.current} />}
        <ImportConflictModal />
        <DuplicateVersionsModal />
        <GoogleOAuthSetupModal />
        <SettingsModal />
        {dropOverlay}
        {toastMessage && (
          <div className="pointer-events-none fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full bg-[#1e1e1e]/95 px-4 py-1.5 text-xs font-medium text-amber-200 shadow-xl ring-1 ring-amber-400/35 backdrop-blur">
            {toastMessage}
          </div>
        )}
      </div>
    ) : (
    <div className="flex h-[100dvh] w-screen flex-col gap-2 sm:gap-3 bg-[#545454] safe-area-screen overflow-hidden select-none">
      {/* Main 3-column workspace (desktop) / collapsible slide-over drawers (mobile/Android) */}
      <div className="flex min-h-0 flex-1 gap-3">
        {/* Left Sidebar: Músicas / Setlists (Desktop & tall tablets only; phones & landscape phones use slide-over drawer) */}
        {!focusMode && sidebarOpen && !isCompact && (
          <div
            data-testid="editor-sidebar-panel"
            className={`hidden md:flex h-full ${sidebarExpanded ? 'md:w-2/3 md:shrink-0' : ''}`}
          >
            <Sidebar />
          </div>
        )}

        {/* Center Column: Top Toolbar + White Sheet Canvas Container */}
        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:gap-3">
          <Toolbar
            compactMode={isCompact}
            landscapeCompact={isLandscapePhone}
            onOpenMobileSidebar={() => setMobileDrawer('sidebar')}
            onOpenMobileInspector={() => setMobileDrawer('inspector')}
          />

          <div className="relative flex min-h-0 flex-1 flex-col">
            {isCompact && (
              <div
                data-testid="editor-floating-status"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                className="absolute right-2.5 top-2.5 z-20 flex items-center gap-1.5"
              >
                <GoogleSyncButton variant="floating" />
                <UpdateCheckButton variant="floating" />
              </div>
            )}
            <main className="relative flex-1 overflow-auto [overflow-anchor:none] rounded-2xl bg-[#383838] p-1.5 sm:p-2 shadow-inner">
              <SheetCanvas audioController={audioRef.current} />
            </main>
          </div>
        </div>

        {/* Right Inspector: Metadata + 4x8 iReal Symbol Palette (Desktop; hidden on compact mobile/landscape phones) */}
        {!focusMode && inspectorOpen && !sidebarExpanded && !isCompact && (
          <div data-testid="editor-inspector-panel" className="hidden lg:flex h-full">
            <Inspector />
          </div>
        )}
      </div>

      {/* Mobile/Tablet Slide-Over Drawers for Sidebar & Inspector */}
      {mobileDrawer && (
        <div className="fixed inset-0 z-40 flex" data-testid={`mobile-drawer-${mobileDrawer}`}>
          <div
            className="absolute inset-0 bg-black/65"
            onClick={() => setMobileDrawer(null)}
          />
          {mobileDrawer === 'sidebar' ? (
            <div className="relative z-10 flex h-full max-w-[86vw] safe-area-drawer-left">
              <Sidebar resizable={false} />
              <button
                type="button"
                aria-label="Fechar painel lateral"
                onClick={() => setMobileDrawer(null)}
                className="ml-1.5 mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#252525]/95 text-neutral-200 shadow-lg ring-1 ring-white/15"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="relative z-10 ml-auto flex h-full max-w-[90vw] safe-area-drawer-right">
              <button
                type="button"
                aria-label="Fechar inspetor"
                onClick={() => setMobileDrawer(null)}
                className="mr-1.5 mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#252525]/95 text-neutral-200 shadow-lg ring-1 ring-white/15"
              >
                <X className="h-4 w-4" />
              </button>
              <Inspector />
            </div>
          )}
        </div>
      )}

      {/* Tablature Rhythmic Notation Bottom Editor Dock */}
      <RhythmDock />

      {/* Occasional Staff (Ossia) Bottom Editor Dock with 2-octave Virtual Piano */}
      <StaffDock />

      {/* Touch Chord Keyboard on mobile/tablet portrait & collapsible pill on landscape phones */}
      <MobileChordBar
        defaultCollapsed={isLandscapePhone}
        collapsedTrailingAction={
          isLandscapePhone ? (
            !mobilePlayerOpen ? (
              <button
                type="button"
                data-testid="mobile-player-toggle"
                onClick={() => setMobilePlayerOpen(true)}
                className="flex h-8 items-center gap-1.5 rounded-xl bg-[#343434] px-3 text-xs font-medium text-neutral-200 shadow-inner ring-1 ring-white/10 active:bg-[#444444] transition cursor-pointer"
              >
                <Headphones className="h-3.5 w-3.5 text-amber-300 shrink-0" />
                <span>Áudio &amp; Sincronia</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setMobilePlayerOpen(false)}
                className="flex h-8 items-center gap-1 rounded-xl bg-[#2b2b2b] px-3 text-xs font-medium text-neutral-300 ring-1 ring-white/10 active:bg-[#3a3a3a] transition cursor-pointer"
              >
                <span>Recolher áudio ▾</span>
              </button>
            )
          ) : undefined
        }
      />

      {/* Mobile collapsible Audio Player toggle bar (hidden while StaffDock is active in compact mode, and shared in 1 row on landscape phones; collapse lives inside PlayerDock on portrait phones) */}
      {!(isLandscapePhone && !hasModalChordEditor) &&
        !(isCompact && hasModalChordEditor && !mobilePlayerOpen) &&
        !mobilePlayerOpen && (
          <div className={isCompact ? 'block' : 'md:hidden'}>
            <button
              type="button"
              data-testid="mobile-player-toggle"
              onClick={() => setMobilePlayerOpen(true)}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#343434] py-1.5 text-xs font-medium text-neutral-200 shadow-inner ring-1 ring-white/10"
            >
              <Headphones className="h-3.5 w-3.5 text-amber-300" />
              <span>Expandir Áudio &amp; Sincronia</span>
            </button>
          </div>
        )}

      {/* Bottom Audio Player & Beat Sync Dock (single mount so touch TAP overlay works cleanly on both desktop and mobile) */}
      <div className={mobilePlayerOpen ? 'block' : isCompact ? 'hidden' : 'hidden md:block'}>
        <PlayerDock
          audioController={audioRef.current}
          onCollapseMobile={
            isCompact && !isLandscapePhone && mobilePlayerOpen
              ? () => setMobilePlayerOpen(false)
              : undefined
          }
        />
      </div>

      {/* Modals & Overlays */}
      <PatternCompactorModal />
      <CommandPaletteModal />
      <ImportConflictModal />
      <DuplicateVersionsModal />
      <GoogleOAuthSetupModal />
      <SettingsModal />
      {dropOverlay}

      {/* Subtle Toast Notifications */}
      {toastMessage && (
        <div className="pointer-events-none fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full bg-[#1e1e1e]/95 px-4 py-1.5 text-xs font-medium text-amber-200 shadow-xl ring-1 ring-amber-400/35 backdrop-blur">
          {toastMessage}
        </div>
      )}
    </div>
  );

  return (
    <>
      {youtubeAudioHost}
      {activeView}
    </>
  );
};

export default App;
