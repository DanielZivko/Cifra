import { useEffect } from 'react';
import type { PitchStep, RhythmDuration } from '../../core/model/types';
import { useCifraStore } from '../../store/useCifraStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { parseChord } from '../../core/chord/chordEngine';
import type { CifraAudioController } from '../../audio/audioController';

const SECTION_CODE_MAP: Record<string, string> = {
  KeyI: 'In',
  KeyA: 'A',
  KeyB: 'B',
  KeyC: 'C',
  KeyD: 'D',
  KeyE: 'E',
  KeyV: 'V',
};

const VOLTA_CODE_MAP: Record<string, 1 | 2 | 3 | 4 | 5 | 6> = {
  Digit1: 1,
  Digit2: 2,
  Digit3: 3,
  Digit4: 4,
  Digit5: 5,
  Digit6: 6,
  Numpad1: 1,
  Numpad2: 2,
  Numpad3: 3,
  Numpad4: 4,
  Numpad5: 5,
  Numpad6: 6,
};

const PLAYBACK_RATE_STEP = 0.05;

function stepPlaybackRate(current: number, delta: number): number {
  const next = Math.round((current + delta) * 20) / 20;
  return Number(Math.max(0.25, Math.min(2.0, next)).toFixed(2));
}

function isInputFocused(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

type SidebarSongStepper = (delta: -1 | 1) => boolean;
let activeSidebarSongStepper: SidebarSongStepper | null = null;

/**
 * Registers the mounted Sidebar's arrow-key song stepper (respecting active filters,
 * search, sort order, and setlist pagination). Returns an unregister cleanup function.
 */
export function registerSidebarSongStepper(fn: SidebarSongStepper | null): () => void {
  activeSidebarSongStepper = fn;
  return () => {
    if (activeSidebarSongStepper === fn) {
      activeSidebarSongStepper = null;
    }
  };
}

export function useKeyEngine(audioController: CifraAudioController | null): void {
  useEffect(() => {
    // Bridge for native macOS Edit menu (Cmd+C, Cmd+V, Cmd+A, Cmd+Z, Cmd+Shift+Z)
    (window as unknown as Record<string, unknown>).__cifraAction = (action: string) => {
      const st = useCifraStore.getState();
      if (st.focusMode) return; // Read-only visualization mode blocks all edits
      if (action === 'copy') st.copySelection();
      else if (action === 'paste') st.pasteAtCursor();
      else if (action === 'pasteInsert') st.pasteInsertAfterSelection();
      else if (action === 'selectAll') st.selectAllMeasures();
      else if (action === 'undo') st.undo();
      else if (action === 'redo') st.redo();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const store = useCifraStore.getState();
      const mod = e.metaKey || e.ctrlKey;

      // Read-Only Visualization / Stage Mode: block all edits, allow Esc, Space (Play/Pause or Auto-Scroll), Ctrl/Cmd+0 (reset zoom) & Prev/Next page/song!
      if (store.focusMode) {
        if (mod && !e.altKey && (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0')) {
          e.preventDefault();
          const settings = useSettingsStore.getState();
          if (settings.stagePageLayout === 'line') {
            settings.resetStageLineZoom();
          } else {
            store.resetStageZoom();
          }
          return;
        }
        if (isInputFocused(e.target)) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          store.toggleFocusMode();
        } else if (e.code === 'Space') {
          e.preventDefault();
          const isLineLayout = useSettingsStore.getState().stagePageLayout === 'line';
          if (isLineLayout) {
            const activeSong = store.getActiveSong();
            const hasAudio = Boolean(
              activeSong.audio &&
                (activeSong.audio.localFileName ||
                  activeSong.audio.localAudioId ||
                  activeSong.audio.driveAudioFileId ||
                  activeSong.audio.videoId ||
                  activeSong.audio.resolvedYoutubeId ||
                  activeSong.audio.url),
            );
            if (store.stageAutoScrollActive) {
              store.setStageAutoScrollActive(false);
            } else if (!hasAudio) {
              store.setStageAutoScrollActive(true);
            } else {
              audioController?.togglePlayPause();
            }
          } else {
            audioController?.togglePlayPause();
          }
        } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
          e.preventDefault();
          if (useSettingsStore.getState().stagePageLayout === 'line') {
            const activeSong = store.getActiveSong();
            const stepBeats = Math.max(2, (activeSong.meta.timeSignature.beats || 4) * 2);
            store.seekStageAutoScrollBeat(store.stageAutoScrollBeat + stepBeats);
          } else if (!store.stepStagePage(1)) {
            store.stepActiveSongInSetlist(1);
          }
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          e.preventDefault();
          if (useSettingsStore.getState().stagePageLayout === 'line') {
            const activeSong = store.getActiveSong();
            const stepBeats = Math.max(2, (activeSong.meta.timeSignature.beats || 4) * 2);
            store.seekStageAutoScrollBeat(store.stageAutoScrollBeat - stepBeats);
          } else if (!store.stepStagePage(-1)) {
            store.stepActiveSongInSetlist(-1);
          }
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (!activeSidebarSongStepper?.(1)) {
            store.stepActiveSongInSetlist(1);
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (!activeSidebarSongStepper?.(-1)) {
            store.stepActiveSongInSetlist(-1);
          }
        }
        return;
      }

      // Ctrl+K / Cmd+K: Add or edit iReal Pro Secondary / Alternate Chord directly above current beat!
      if (mod && e.code === 'KeyK' && !store.commandPaletteOpen && !store.patternModalOpen) {
        if (!isInputFocused(e.target) || store.secondaryChordEdit !== null) {
          e.preventDefault();
          if (store.secondaryChordEdit !== null) {
            store.commitSecondaryChordEdit(false);
          } else {
            store.startSecondaryChordEdit();
          }
          return;
        }
      }

      // If Command Palette or Pattern Modal is open, let them handle keys (Esc closes)
      if (store.commandPaletteOpen || store.patternModalOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          store.setCommandPaletteOpen(false);
          store.setPatternModalOpen(false);
        }
        return;
      }

      // Inline on-sheet text or secondary chord editing handles its own typing, Enter, Tab, and Esc!
      if (store.inlineTextEdit !== null || store.secondaryChordEdit !== null) {
        return;
      }

      // When a D.S. / D.C. label is clicked on the sheet, ArrowDown moves it below staff & ArrowUp moves it above!
      if (store.selectedNavJumpMeasure !== null) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          store.setMeasureNavJumpPosition(store.selectedNavJumpMeasure, 'below');
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          store.setMeasureNavJumpPosition(store.selectedNavJumpMeasure, 'above');
          return;
        }
        if (e.key === 'Escape' || e.key === 'Enter') {
          e.preventDefault();
          store.setSelectedNavJumpMeasure(null);
          return;
        }
      }

      // If focus is inside a text input / metadata field, Esc returns immediately to chord sheet!
      if (isInputFocused(e.target)) {
        if (e.key === 'Escape') {
          (e.target as HTMLElement).blur();
          store.setEditorMode('chord');
        }
        return;
      }

      // F9 toggles Sync Recording Mode ("Sincroniza")
      if (e.key === 'F9') {
        e.preventDefault();
        if (store.syncMode === 'recording') {
          const usedMeasureClicks = store.syncCheckpoints.length > 0;
          audioController?.pause();
          const taps = store.getActiveSong().audio?.syncMap?.timestampsMs.length ?? 0;
          if (usedMeasureClicks && taps > 0) {
            store.setSyncMode('active');
            store.showToast(`${taps} pontos sincronizados nos compassos! Modo Sincronia ativo.`);
          } else {
            store.setSyncMode('off');
            if (taps > 0) {
              store.setPickingAnchor(true);
              store.showToast(`${taps} batidas gravadas! Clique no compasso inicial para ancorar.`);
            }
          }
        } else {
          store.setSyncMode('recording');
          audioController?.play();
          store.showToast('Sincronizando: clique nos compassos na folha (ou aperte ".")!');
        }
        return;
      }

      // Spacebar: Global Play/Pause (Shift+Space: Rewind 2s and play!)
      if (e.code === 'Space' && !mod && !e.altKey) {
        e.preventDefault();
        if (e.shiftKey) {
          audioController?.rewindMs(2000);
          audioController?.play();
        } else {
          audioController?.togglePlayPause();
        }
        return;
      }

      // SYNC RECORDING MODE: dedicated ultra-responsive '.' tap listener
      if (store.syncMode === 'recording') {
        if (e.key === '.') {
          e.preventDefault();
          const nowMs = audioController ? audioController.getCurrentTimeMs() : store.audioRuntime.currentTimeMs;
          store.recordSyncTapNow(nowMs);
          return;
        }
        if (e.key === 'Backspace') {
          e.preventDefault();
          store.undoSyncTap();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          const usedMeasureClicks = store.syncCheckpoints.length > 0;
          audioController?.pause();
          const taps = store.getActiveSong().audio?.syncMap?.timestampsMs.length ?? 0;
          if (usedMeasureClicks && taps > 0) {
            store.setSyncMode('active');
            store.showToast(`${taps} pontos sincronizados nos compassos! Modo Sincronia ativo.`);
          } else {
            store.setSyncMode('off');
            if (taps > 0) {
              store.setPickingAnchor(true);
              store.showToast(`${taps} batidas gravadas! Clique no compasso âncora na folha.`);
            }
          }
          return;
        }
        return;
      }

      // Escape clears multi-selection inside staff first, or exits staff edit / rhythm edit / anchor picking / selection
      if (e.key === 'Escape') {
        e.preventDefault();
        if (store.staffEdit) {
          if (store.staffEdit.selection) {
            store.clearStaffSelection();
          } else {
            store.closeStaffEdit();
          }
        } else if (store.rhythmEdit) {
          if (
            store.rhythmEdit.selectedEventIndex !== null ||
            store.rhythmEdit.selection !== null
          ) {
            store.clearRhythmSelection();
          } else {
            store.closeRhythmEdit();
          }
        } else if (store.pickingAnchor) {
          store.setPickingAnchor(false);
        } else if (store.ghostSectionPaste) {
          store.dismissGhostSectionPaste();
        } else if (store.selection) {
          store.clearSelection();
        }
        return;
      }

      // MODO PAUTA (Occasional Staff / Ossia): MuseScore-style fast note entry!
      if (store.staffEdit && !e.altKey) {
        // Ctrl/Cmd + 3 toggles Triplet mode
        if (mod && (e.code === 'Digit3' || e.code === 'Numpad3')) {
          e.preventDefault();
          store.toggleStaffTriplet();
          return;
        }
        // Ctrl/Cmd + A selects the entire contiguous ossia passage!
        if (mod && e.code === 'KeyA') {
          e.preventDefault();
          store.selectAllStaffPassage();
          return;
        }
        // Let Cmd/Ctrl+Z (undo/redo) fall through to global undo handler
        if (!mod) {
          const STAFF_DUR_MAP: Record<string, RhythmDuration> = {
            Digit1: 'whole',
            Digit2: 'half',
            Digit3: 'quarter',
            Digit4: 'eighth',
            Digit5: 'sixteenth',
            Numpad1: 'whole',
            Numpad2: 'half',
            Numpad3: 'quarter',
            Numpad4: 'eighth',
            Numpad5: 'sixteenth',
          };
          const STAFF_NOTE_MAP: Record<string, PitchStep> = {
            KeyC: 'C',
            KeyD: 'D',
            KeyE: 'E',
            KeyF: 'F',
            KeyG: 'G',
            KeyA: 'A',
            KeyB: 'B',
          };

          if (e.key === '>') {
            e.preventDefault();
            store.toggleSelectedStaffArticulation('accent');
            return;
          }
          if (e.key === '#' || e.key === '+') {
            e.preventDefault();
            store.setSelectedStaffAccidental(1);
            return;
          }
          if (e.key === '-') {
            e.preventDefault();
            store.setSelectedStaffAccidental(-1);
            return;
          }
          if (e.key === '=' || e.code === 'KeyN') {
            e.preventDefault();
            store.setSelectedStaffAccidental(0);
            return;
          }
          if (e.key === '.') {
            e.preventDefault();
            store.toggleStaffDotted();
            return;
          }
          if (!e.shiftKey && STAFF_DUR_MAP[e.code]) {
            e.preventDefault();
            store.setStaffDuration(STAFF_DUR_MAP[e.code]);
            return;
          }
          if (STAFF_NOTE_MAP[e.code]) {
            e.preventDefault();
            store.inputStaffNote(STAFF_NOTE_MAP[e.code], e.shiftKey);
            return;
          }
          if (e.code === 'Digit0' || e.code === 'Numpad0' || e.code === 'KeyR') {
            e.preventDefault();
            store.inputStaffRest();
            return;
          }
          if (e.code === 'KeyT') {
            e.preventDefault();
            store.toggleSelectedStaffTie();
            return;
          }
          if (e.code === 'KeyS') {
            e.preventDefault();
            store.toggleSelectedStaffArticulation('staccato');
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (e.shiftKey) store.shiftSelectedStaffPitchOctave(1);
            else store.shiftSelectedStaffPitchSemitone(1);
            return;
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (e.shiftKey) store.shiftSelectedStaffPitchOctave(-1);
            else store.shiftSelectedStaffPitchSemitone(-1);
            return;
          }
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            store.stepStaffCursor(-1, e.shiftKey);
            return;
          }
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            store.stepStaffCursor(1, e.shiftKey);
            return;
          }
          if (e.key === 'Backspace') {
            e.preventDefault();
            store.backspaceStaffEvent();
            return;
          }
          if (e.key === 'Delete') {
            e.preventDefault();
            if (e.shiftKey) store.deleteOssiaMeasure();
            else store.backspaceStaffEvent();
            return;
          }
          // Block printable keys from accidentally mutating chords while Modo Pauta is active
          if (e.key.length === 1) {
            e.preventDefault();
            return;
          }
        }
      }

      // Alt/Option + Letter (I, A, B, C, D, E, V): Section Markers + Smart Section Paste!
      // Alt/Option + Digit (1..6): Toggle Volta Endings (supports grouped voltas like 1. 2. 3.)!
      // Uses e.code to prevent macOS Option dead-keys (å, ∫, ç, ∂, ´, ¡, ™, £, ¢, ∞, §)
      if (e.altKey && !mod && !e.shiftKey) {
        const secLabel = SECTION_CODE_MAP[e.code];
        if (secLabel) {
          e.preventDefault();
          store.triggerSectionMarker(secLabel);
          return;
        }
        const voltaNum = VOLTA_CODE_MAP[e.code];
        if (voltaNum) {
          e.preventDefault();
          store.setMeasureVolta(store.cursor.measureIndex, voltaNum);
          return;
        }
      }

      // MODO ESCRITA RÍTMICA (RhythmDock — MuseScore / StaffDock-inspired fast entry & in-place editing!)
      if (store.rhythmEdit && !e.altKey) {
        // Ctrl/Cmd + A selects all rhythmic figures in the active block (and contiguous bars on 2nd press)
        if (mod && e.code === 'KeyA') {
          e.preventDefault();
          store.selectAllRhythmEvents();
          return;
        }
        // Let Ctrl/Cmd shortcuts (Undo/Redo, Ctrl+R close, Ctrl+T inline text, etc.) fall through cleanly
        if (!mod) {
          const RHYTHM_DUR_MAP: Record<string, RhythmDuration> = {
            Digit1: 'whole',
            Digit2: 'half',
            Digit3: 'quarter',
            Digit4: 'eighth',
            Digit5: 'sixteenth',
            Numpad1: 'whole',
            Numpad2: 'half',
            Numpad3: 'quarter',
            Numpad4: 'eighth',
            Numpad5: 'sixteenth',
          };
          if (RHYTHM_DUR_MAP[e.code]) {
            e.preventDefault();
            store.inputRhythmFigure(RHYTHM_DUR_MAP[e.code], { insertBefore: e.shiftKey });
            return;
          }
          if (e.key === '.') {
            e.preventDefault();
            store.toggleSelectedRhythmDot();
            return;
          }
          if (e.code === 'KeyT') {
            e.preventDefault();
            store.toggleSelectedRhythmTie();
            return;
          }
          if (e.code === 'Digit0' || e.code === 'Numpad0' || e.code === 'KeyR') {
            e.preventDefault();
            store.toggleSelectedRhythmRest();
            return;
          }
          if (e.code === 'KeyI') {
            e.preventDefault();
            store.toggleRhythmInsertMode();
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            store.setRhythmPosition('above');
            return;
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            store.setRhythmPosition('below');
            return;
          }
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            store.stepRhythmCursor(-1, e.shiftKey);
            return;
          }
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            store.stepRhythmCursor(1, e.shiftKey);
            return;
          }
          if (e.key === 'Backspace') {
            e.preventDefault();
            store.backspaceRhythmEvent();
            return;
          }
          if (e.key === 'Delete') {
            e.preventDefault();
            if (e.shiftKey) store.deleteRhythmAnnotation();
            else store.backspaceRhythmEvent();
            return;
          }
          // Block printable keys from accidentally mutating chords while RhythmDock is open
          if (e.key.length === 1) {
            e.preventDefault();
            return;
          }
        }
      }

      // Standard OS & Editor shortcuts with Ctrl/Cmd
      if (mod) {
        if (e.code === 'KeyZ') {
          e.preventDefault();
          if (e.shiftKey) store.redo();
          else store.undo();
          return;
        }
        if (e.code === 'KeyY') {
          e.preventDefault();
          store.redo();
          return;
        }
        if (e.code === 'KeyT') {
          e.preventDefault();
          store.startInlineTextEdit();
          return;
        }
        if (e.code === 'KeyR') {
          e.preventDefault();
          if (store.rhythmEdit) store.closeRhythmEdit();
          else store.startRhythmEdit();
          return;
        }
        if (e.code === 'KeyC') {
          e.preventDefault();
          store.copySelection();
          return;
        }
        if (e.code === 'KeyV') {
          e.preventDefault();
          if (e.shiftKey) store.pasteInsertAfterSelection();
          else store.pasteAtCursor();
          return;
        }
        if (e.code === 'KeyA') {
          e.preventDefault();
          store.selectAllMeasures();
          return;
        }
        if (e.code === 'KeyD') {
          e.preventDefault();
          store.duplicateSelection();
          return;
        }
        if (e.code === 'Backslash') {
          e.preventDefault();
          store.toggleSidebar();
          return;
        }
        if (e.shiftKey && (e.key === '+' || e.key === '=')) {
          e.preventDefault();
          store.insertMeasureAfter(store.cursor.measureIndex);
          return;
        }
        if (e.shiftKey && (e.key === '-' || e.key === '_')) {
          e.preventDefault();
          store.deleteMeasureAt(store.cursor.measureIndex);
          return;
        }
        if (e.key === '[') {
          e.preventDefault();
          const nextRate = stepPlaybackRate(store.audioRuntime.playbackRate, -PLAYBACK_RATE_STEP);
          audioController?.setPlaybackRate(nextRate);
          store.updateAudioRuntime({ playbackRate: nextRate });
          store.showToast(`Velocidade: ${nextRate}x`);
          return;
        }
        if (e.key === ']') {
          e.preventDefault();
          const nextRate = stepPlaybackRate(store.audioRuntime.playbackRate, PLAYBACK_RATE_STEP);
          audioController?.setPlaybackRate(nextRate);
          store.updateAudioRuntime({ playbackRate: nextRate });
          store.showToast(`Velocidade: ${nextRate}x`);
          return;
        }
        return;
      }

      // Navigation & Beat Flow
      if (e.key === 'Tab') {
        e.preventDefault();
        if (store.ghostSectionPaste && !e.shiftKey) {
          store.acceptGhostSectionPaste();
        } else {
          store.advanceMeasure(e.shiftKey);
        }
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.shiftKey) {
          store.subdivideCurrentSlot();
        } else {
          store.advanceBeat();
        }
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (store.sidebarNavActive) store.setSidebarNavActive(false);
        store.moveCursor('right', e.shiftKey);
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (store.sidebarNavActive) store.setSidebarNavActive(false);
        store.moveCursor('left', e.shiftKey);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (store.sidebarNavActive && !mod && !e.altKey && !e.shiftKey) {
          if (!activeSidebarSongStepper?.(1)) {
            store.stepActiveSongInSetlist(1);
          }
          return;
        }
        store.moveCursor('down', e.shiftKey);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (store.sidebarNavActive && !mod && !e.altKey && !e.shiftKey) {
          if (!activeSidebarSongStepper?.(-1)) {
            store.stepActiveSongInSetlist(-1);
          }
          return;
        }
        store.moveCursor('up', e.shiftKey);
        return;
      }

      if (e.key === 'Backspace') {
        e.preventDefault();
        if (e.shiftKey) store.deleteSelectedMeasures();
        else store.backspaceCurrentSlot();
        return;
      }
      if (e.key === 'Delete') {
        e.preventDefault();
        if (e.shiftKey) store.deleteSelectedMeasures();
        else store.clearCurrentSlot();
        return;
      }

      // A-B Loop Shortcuts: [ set A, ] set B, \ clear loop
      const song = store.getActiveSong();
      const currentSlotText =
        song.measures[store.cursor.measureIndex]?.slots[store.cursor.slotIndex]?.rawText ?? '';

      if (e.key === '[' && currentSlotText === '') {
        e.preventDefault();
        const t = audioController ? audioController.getCurrentTimeMs() : store.audioRuntime.currentTimeMs;
        store.updateAudioRuntime({ loopA: t });
        audioController?.setLoop(t, store.audioRuntime.loopB);
        store.showToast(`Loop A marcado (${(t / 1000).toFixed(1)}s)`);
        return;
      }
      if (e.key === ']' && currentSlotText === '') {
        e.preventDefault();
        const t = audioController ? audioController.getCurrentTimeMs() : store.audioRuntime.currentTimeMs;
        store.updateAudioRuntime({ loopB: t });
        audioController?.setLoop(store.audioRuntime.loopA, t);
        store.showToast(`Loop B marcado (${(t / 1000).toFixed(1)}s)`);
        return;
      }
      if (e.key === '\\' && currentSlotText === '') {
        e.preventDefault();
        store.updateAudioRuntime({ loopA: null, loopB: null });
        audioController?.setLoop(null, null);
        store.showToast('Loop A–B limpo');
        return;
      }

      // === iREAL PRO & CUSTOM ULTRA-FAST SHORTHANDS ===
      // ':' -> Contextual repeat barline on nearest barline ({: if left half, :} if right half)
      if (e.key === ':') {
        e.preventDefault();
        store.toggleContextualRepeatBarline();
        return;
      }

      // '%' (on empty slot) -> Single-bar repeat (%) and advance measure!
      if (e.key === '%' && currentSlotText === '') {
        e.preventDefault();
        store.applyQuickOneBarRepeat();
        return;
      }

      // 'x' (on empty slot) -> Two-bar repeat (//) and advance 2 measures!
      if ((e.key === 'x' || e.key === 'X') && currentSlotText === '') {
        e.preventDefault();
        store.applyQuickTwoBarRepeat();
        return;
      }

      // 'n' (on empty slot) -> N.C. (No Chord — seamlessly reverts if user keeps typing a prose word!)
      if (e.key === 'n' && currentSlotText === '') {
        e.preventDefault();
        store.applyQuickNoChord();
        return;
      }

      // ',' -> Subdivide beat slot when empty or after a parsed chord (otherwise allow literal comma in free text)
      if (e.key === ',') {
        const parsed = parseChord(currentSlotText);
        if (currentSlotText === '' || parsed.isChord || parsed.isNoChord) {
          e.preventDefault();
          store.subdivideCurrentSlot();
          return;
        }
      }

      // Half-diminished 'ø' direct input (macOS Option+O / Shift+Option+O or literal ø key)
      if (e.key === 'ø' || e.key === 'Ø' || (e.altKey && !mod && e.code === 'KeyO')) {
        e.preventDefault();
        store.appendCharToCurrentSlot('ø');
        return;
      }

      // Any printable single character -> direct free-form typing (accepts literally ANY character!)
      if (e.key.length === 1 && !e.altKey) {
        e.preventDefault();
        store.appendCharToCurrentSlot(e.key);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [audioController]);
}
