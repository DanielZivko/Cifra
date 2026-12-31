import React from 'react';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { App } from '../src/App';
import { useCifraStore } from '../src/store/useCifraStore';
import { getDefaultStagePageLayout, useSettingsStore } from '../src/store/useSettingsStore';
import { useGoogleSyncStore } from '../src/sync/useGoogleSyncStore';
import * as googleConfig from '../src/sync/googleConfig';
import { createDemoLibrary } from '../src/core/model/defaults';
import { getSongWrittenKey } from '../src/core/chord/chordEngine';
import {
  buildSongSetlistMap,
  getLibrarySongIndex,
  partitionSetlistsForDisplay,
} from '../src/core/library/libraryUtils';
import {
  isCompactViewportSize,
  isLandscapePhoneSize,
} from '../src/ui/hooks/useCompactViewport';
import { layoutSongScene } from '../src/core/render/layoutEngine';
import { obfuscateIrealProgression } from '../src/core/import/irealObfuscate';
import { Capacitor } from '@capacitor/core';
import * as pdfExporter from '../src/core/pdf/pdfExporter';
const { triggerDownload } = pdfExporter;
import { CifraAudioController, resetYouTubeApiForTests } from '../src/audio/audioController';
import {
  ensureYouTubeMp3Cached,
  isYouTubeMp3DownloadSupported,
  resetYtCacheManagerForTests,
} from '../src/audio/ytCacheManager';

interface StubYTPlayerInstance {
  videoId: string;
  width?: number;
  height?: number;
  playerVars?: Record<string, number | string>;
  currentTimeSec: number;
  durationSec: number;
  playerState: number;
  playbackRate: number;
  volume: number;
  cueCalls: unknown[];
  loadCalls: unknown[];
  seekCalls: number[];
  emitReady: (durationSec?: number) => void;
  emitState: (state: number) => void;
  emitError: (code: number) => void;
}

let createdStubYtPlayers: StubYTPlayerInstance[] = [];

function installStubYouTubeApi(): void {
  resetYouTubeApiForTests();
  createdStubYtPlayers = [];
  class StubYTPlayer implements StubYTPlayerInstance {
    public videoId: string;
    public width?: number;
    public height?: number;
    public playerVars?: Record<string, number | string>;
    public currentTimeSec = 0;
    public durationSec = 180;
    public playerState = 5;
    public playbackRate = 1;
    public volume = 100;
    public cueCalls: unknown[] = [];
    public loadCalls: unknown[] = [];
    public seekCalls: number[] = [];
    private events: {
      onReady?: (e: { target: StubYTPlayer }) => void;
      onStateChange?: (e: { data: number; target: StubYTPlayer }) => void;
      onError?: (e: { data: number }) => void;
    };

    constructor(
      _el: HTMLElement | string,
      opts: {
        videoId: string;
        width?: number;
        height?: number;
        playerVars?: Record<string, number | string>;
        events?: {
          onReady?: (e: { target: StubYTPlayer }) => void;
          onStateChange?: (e: { data: number; target: StubYTPlayer }) => void;
          onError?: (e: { data: number }) => void;
        };
      },
    ) {
      this.videoId = opts.videoId;
      this.width = opts.width;
      this.height = opts.height;
      this.playerVars = opts.playerVars;
      this.events = opts.events ?? {};
      createdStubYtPlayers.push(this);
    }
    emitReady(durationSec = 180): void {
      this.durationSec = durationSec;
      this.events.onReady?.({ target: this });
    }
    emitState(state: number): void {
      this.playerState = state;
      this.events.onStateChange?.({ data: state, target: this });
    }
    emitError(code: number): void {
      this.events.onError?.({ data: code });
    }
    playVideo(): void {
      this.playerState = 1;
    }
    pauseVideo(): void {
      this.playerState = 2;
    }
    stopVideo(): void {
      this.playerState = 5;
    }
    seekTo(sec: number): void {
      this.seekCalls.push(sec);
      this.currentTimeSec = sec;
    }
    setPlaybackRate(rate: number): void {
      this.playbackRate = rate;
    }
    setPlaybackQuality(): void {}
    setVolume(vol: number): void {
      this.volume = vol;
    }
    getCurrentTime(): number {
      return this.currentTimeSec;
    }
    getDuration(): number {
      return this.durationSec;
    }
    getPlayerState(): number {
      return this.playerState;
    }
    loadVideoById(arg: string | { videoId: string }): void {
      this.loadCalls.push(arg);
      this.videoId = typeof arg === 'string' ? arg : arg.videoId;
      this.currentTimeSec = 0;
      this.playerState = 1;
    }
    cueVideoById(arg: string | { videoId: string }): void {
      this.cueCalls.push(arg);
      this.videoId = typeof arg === 'string' ? arg : arg.videoId;
      this.currentTimeSec = 0;
      this.playerState = 5;
    }
    destroy(): void {}
  }

  window.YT = {
    Player: StubYTPlayer as unknown as NonNullable<Window['YT']>['Player'],
    PlayerState: {
      UNSTARTED: -1,
      ENDED: 0,
      PLAYING: 1,
      PAUSED: 2,
      BUFFERING: 3,
      CUED: 5,
    },
  };
}

describe('Cifra App UI & KeyEngine integration', () => {
  beforeEach(() => {
    installStubYouTubeApi();
    useSettingsStore.getState().resetSettingsForTests();
    const demo = createDemoLibrary();
    useCifraStore.setState({
      initialized: true,
      setlists: demo.setlists,
      songs: demo.songs,
      activeSongId: demo.songs[0].id,
      cursor: { measureIndex: 0, slotIndex: 0 },
      selection: null,
      ghostSectionPaste: null,
      undoStack: [],
      redoStack: [],
      focusMode: false,
      stageZoom: 1.0,
      stageCurrentPage: 0,
      stageTotalPages: 1,
      stageAutoScrollActive: false,
      stageAutoScrollBeat: 0,
      stageAutoScrollTotalBeats: 1,
      stageAutoScrollEffectiveBpm: 100,
      stageAutoScrollCountInBeat: null,
      stageAutoScrollCountInBar: null,
      stageAutoScrollCountInTotalBars: 1,
      stageAutoScrollSeekNonce: 0,
      stageAutoScrollSeekTargetBeat: null,
      stageTransposeSemitones: 0,
      stagePreferFlat: false,
      inlineTextEdit: null,
      patternModalOpen: false,
      commandPaletteOpen: false,
      audioRuntime: {
        ...useCifraStore.getState().audioRuntime,
        backend: 'none',
        isPlaying: false,
        currentTimeMs: 0,
        durationMs: 0,
        error: null,
      },
    });
  });

  it('renders O Mar Serenou with SVG sheet, sidebar, inspector, and player dock', () => {
    const { container } = render(<App />);
    expect(screen.getByText('Músicas')).toBeTruthy();
    // SVG sheet renders title & chord primitives
    const svgTexts = Array.from(container.querySelectorAll('svg text')).map((el) => el.textContent);
    expect(svgTexts).toContain('O Mar Serenou');
    expect(svgTexts).toContain('Clara Nunes');
    expect(svgTexts).toContain('D');
    expect(svgTexts).toContain('B');
    expect(svgTexts).toContain('E');
    expect(svgTexts).toContain('7sus');
  });

  it('handles real KeyboardEvents: typing chords, Tab, %, x, w/g, n, :, and Alt+A smart section paste', () => {
    render(<App />);

    // Create new empty song so we test clean entry from scratch
    act(() => {
      useCifraStore.getState().addSong('setlist_1', 'Samba Novo', 'Samba');
    });

    // Type 'd' -> 'D', Tab -> next measure, '%' -> single-bar repeat (advances to m2)
    fireEvent.keyDown(window, { key: 'd', code: 'KeyD' });
    fireEvent.keyDown(window, { key: 'Tab', code: 'Tab' });
    fireEvent.keyDown(window, { key: '%', code: 'Digit5', shiftKey: true });

    // On m2: 'x' -> two-bar repeat (advances to m4)
    fireEvent.keyDown(window, { key: 'x', code: 'KeyX' });

    // On m4: type 'w/g', Enter -> slot 1, press 'n' -> N.C., press ':' -> repeat-end on right half!
    fireEvent.keyDown(window, { key: 'w', code: 'KeyW' });
    fireEvent.keyDown(window, { key: '/', code: 'Slash' });
    fireEvent.keyDown(window, { key: 'g', code: 'KeyG' });
    fireEvent.keyDown(window, { key: 'Enter', code: 'Enter' });
    fireEvent.keyDown(window, { key: 'n', code: 'KeyN' });
    fireEvent.keyDown(window, { key: ':', code: 'Semicolon', shiftKey: true });

    // Mark section [A] on measure 0 via Alt+KeyA, then repeat Alt+KeyA on measure 6 -> Ghost Paste!
    act(() => {
      useCifraStore.getState().setCursor({ measureIndex: 0, slotIndex: 0 });
    });
    fireEvent.keyDown(window, { key: 'å', code: 'KeyA', altKey: true }); // macOS Option+A produces 'å'!
    act(() => {
      useCifraStore.getState().setCursor({ measureIndex: 6, slotIndex: 0 });
    });
    fireEvent.keyDown(window, { key: 'å', code: 'KeyA', altKey: true });

    const st = useCifraStore.getState();
    const song = st.getActiveSong();
    expect(song.measures[0].section).toBe('A');
    expect(song.measures[0].slots[0].rawText).toBe('D');
    expect(song.measures[1].repeatSymbol).toBe('one-bar');
    expect(song.measures[2].repeatSymbol).toBe('two-bar');
    expect(song.measures[4].slots[0].rawText).toBe('w/G');
    expect(song.measures[4].slots[1].rawText).toBe('N.C.');
    expect(song.measures[4].rightBarline).toBe('repeat-end');
    expect(st.ghostSectionPaste?.sectionLabel).toBe('A');
  });

  it('supports inline on-sheet text editing (Ctrl+T, ArrowUp/ArrowDown above/below, Enter) and measure width resizing', () => {
    render(<App />);

    // Ctrl+T opens direct inline text input on the staff (no popup!)
    fireEvent.keyDown(window, { key: 't', code: 'KeyT', ctrlKey: true });
    const inlineInput = screen.getByPlaceholderText('Texto na pauta...');
    expect(inlineInput).toBeTruthy();

    fireEvent.change(inlineInput, { target: { value: 'só percussão' } });
    // ArrowDown flips position to 'below', ArrowUp flips back to 'above'
    fireEvent.keyDown(inlineInput, { key: 'ArrowDown' });
    expect(useCifraStore.getState().inlineTextEdit?.position).toBe('below');
    fireEvent.keyDown(inlineInput, { key: 'Enter' });

    const song = useCifraStore.getState().getActiveSong();
    expect(song.measures[0].annotations[0]).toMatchObject({
      text: 'só percussão',
      position: 'below',
    });

    // Per-measure width resize
    act(() => {
      useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 1.45 }]);
    });
    expect(useCifraStore.getState().getActiveSong().measures[0].widthScale).toBe(1.45);
  });

  it('enters Read-Only Visualization Mode: hides UI, blocks editing, transposes key live, navigates setlist, and exits with Esc', () => {
    const { container } = render(<App />);

    // Enter Visualization Mode
    act(() => {
      useCifraStore.getState().toggleFocusMode();
    });

    // Editing chrome (Toolbar / Inspector) is hidden; StageViewBar ("Editor" button) and Setlists panel are shown
    expect(screen.queryByRole('button', { name: /Visualizar/i })).toBeNull();
    expect(screen.getByRole('button', { name: /Abrir modo Editor/i })).toBeTruthy();
    expect(screen.getByLabelText('Selecionar tonalidade')).toBeTruthy();
    expect(screen.getByTestId('stage-sidebar-panel')).toBeTruthy();
    expect(screen.getByTestId('update-check-btn-floating')).toBeTruthy();

    // Typing chord letters must NOT mutate the song while in Visualization Mode!
    const beforeChord = useCifraStore.getState().getActiveSong().measures[0].slots[0].rawText;
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ' });
    fireEvent.keyDown(window, { key: 'Backspace', code: 'Backspace' });
    expect(useCifraStore.getState().getActiveSong().measures[0].slots[0].rawText).toBe(beforeChord);

    // Live key selection (D -> F = +3 semitones) transposes SVG view without mutating saved song!
    const keySelectBtn = screen.getByRole('button', { name: 'Selecionar tonalidade' });
    fireEvent.click(keySelectBtn);
    const stageKeyListbox = screen.getByRole('listbox', { name: 'Selecionar tonalidade' });
    fireEvent.click(within(stageKeyListbox).getByRole('option', { name: 'F' }));
    const svgTexts = Array.from(container.querySelectorAll('svg text')).map((el) => el.textContent);
    expect(svgTexts).toContain('F');
    expect(useCifraStore.getState().getActiveSong().measures[0].slots[0].rawText).toBe('D');

    // ArrowRight moves to next song in setlist
    const firstId = useCifraStore.getState().activeSongId;
    fireEvent.keyDown(window, { key: 'ArrowRight', code: 'ArrowRight' });
    expect(useCifraStore.getState().activeSongId).not.toBe(firstId);

    // Esc exits Visualization Mode cleanly
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(useCifraStore.getState().focusMode).toBe(false);
    expect(screen.getByText('Músicas')).toBeTruthy();
  });

  it('displays floating suggestion bubbles and yellow span lines directly on the sheet for individual approval/dismissal', () => {
    const { container } = render(<App />);

    // Create a clean Bossa Nova song (4/4, 4 bars per row) and populate:
    // Bars 0..7: F | G | A | B | F | G | A | B  (triggers simple-repeat across 2 rows!)
    // Bars 8..9: C | C                          (triggers one-bar-repeat % on bar 9!)
    act(() => {
      const st = useCifraStore.getState();
      st.addSong('setlist_1', 'Teste Sugestões', 'Bossa Nova');
      // Add 2 extra measures so we have 10 measures
      useCifraStore.getState().insertMeasureAt(8);
      useCifraStore.getState().insertMeasureAt(9);
      const chords = ['F', 'G', 'A', 'B', 'F', 'G', 'A', 'B', 'C', 'C'];
      chords.forEach((ch, idx) => {
        useCifraStore.getState().setSlotText(idx, 0, ch, false);
      });
    });

    // Both suggestions should appear simultaneously as floating bubbles with SVG yellow span lines!
    const suggestions = useCifraStore.getState().liveSuggestions;
    const repeatSug = suggestions.find((s) => s.kind === 'simple-repeat');
    const oneBarSug = suggestions.find((s) => s.kind === 'one-bar-repeat');
    expect(repeatSug).toBeDefined();
    expect(oneBarSug).toBeDefined();

    expect(screen.getByTestId(`suggestion-bubble-${repeatSug!.id}`)).toBeTruthy();
    expect(screen.getByTestId(`suggestion-bubble-${oneBarSug!.id}`)).toBeTruthy();
    expect(container.querySelector(`[data-suggestion-span="${repeatSug!.id}"]`)).toBeTruthy();
    expect(container.querySelector(`[data-suggestion-span="${oneBarSug!.id}"]`)).toBeTruthy();

    // Entering Visualization Mode hides all bubbles and yellow span lines cleanly
    act(() => {
      useCifraStore.getState().toggleFocusMode();
    });
    expect(screen.queryByTestId(`suggestion-bubble-${repeatSug!.id}`)).toBeNull();
    expect(container.querySelector(`[data-suggestion-span="${repeatSug!.id}"]`)).toBeNull();

    // Exit Visualization Mode back to Editor
    act(() => {
      useCifraStore.getState().toggleFocusMode();
    });

    // Dismiss ONLY the % suggestion without mutating the chart
    fireEvent.click(screen.getByLabelText(`Ignorar sugestão: ${oneBarSug!.title}`));
    expect(screen.queryByTestId(`suggestion-bubble-${oneBarSug!.id}`)).toBeNull();
    expect(screen.getByTestId(`suggestion-bubble-${repeatSug!.id}`)).toBeTruthy();
    expect(useCifraStore.getState().getActiveSong().measures[9].repeatSymbol).toBeUndefined();

    // Approve the Retornello suggestion directly from its floating bubble!
    fireEvent.click(screen.getByLabelText(`Aprovar sugestão: ${repeatSug!.title}`));
    const compacted = useCifraStore.getState().getActiveSong();
    expect(compacted.measures[0].leftBarline).toBe('repeat-start');
    expect(compacted.measures[3].rightBarline).toBe('repeat-end');
    expect(compacted.measures.length).toBe(6); // 4 bars in repeat + 2 C bars

    // Even after compacting earlier bars (shifting the C|C bars from 8..9 to 4..5), the dismissed % suggestion stays dismissed!
    expect(useCifraStore.getState().liveSuggestions.some((s) => s.kind === 'one-bar-repeat')).toBe(false);
  });

  it('remembers dismissed pattern suggestions per song across song switches, edits, undo, and reload, with restore in modal', () => {
    render(<App />);

    let songAId = '';
    let otherSongId = '';
    act(() => {
      const st = useCifraStore.getState();
      otherSongId = st.songs[0].id;
      st.addSong('setlist_1', 'Cifra Com Sugestões', 'Bossa Nova');
      songAId = useCifraStore.getState().activeSongId;
      useCifraStore.getState().insertMeasureAt(8);
      useCifraStore.getState().insertMeasureAt(9);
      const chords = ['F', 'G', 'A', 'B', 'F', 'G', 'A', 'B', 'C', 'C'];
      chords.forEach((ch, idx) => {
        useCifraStore.getState().setSlotText(idx, 0, ch, false);
      });
    });

    const initialSugs = useCifraStore.getState().liveSuggestions;
    const repeatSug = initialSugs.find((s) => s.kind === 'simple-repeat');
    const oneBarSug = initialSugs.find((s) => s.kind === 'one-bar-repeat');
    expect(repeatSug).toBeDefined();
    expect(oneBarSug).toBeDefined();

    // Dismiss BOTH suggestions on Song A
    fireEvent.click(screen.getByLabelText(`Ignorar sugestão: ${repeatSug!.title}`));
    fireEvent.click(screen.getByLabelText(`Ignorar sugestão: ${oneBarSug!.title}`));
    expect(useCifraStore.getState().liveSuggestions).toHaveLength(0);
    expect(useCifraStore.getState().getActiveSong().dismissedSuggestionIds?.length).toBe(2);

    // Switch to another song and come back to Song A -> dismissed suggestions MUST stay dismissed!
    act(() => {
      useCifraStore.getState().selectSong(otherSongId);
    });
    expect(useCifraStore.getState().activeSongId).toBe(otherSongId);

    act(() => {
      useCifraStore.getState().selectSong(songAId);
    });
    expect(useCifraStore.getState().activeSongId).toBe(songAId);
    expect(useCifraStore.getState().liveSuggestions).toHaveLength(0);
    expect(screen.queryByTestId(`suggestion-bubble-${repeatSug!.id}`)).toBeNull();
    expect(screen.queryByTestId(`suggestion-bubble-${oneBarSug!.id}`)).toBeNull();

    // Editing a chord and pressing Undo preserves dismissed suggestions
    act(() => {
      useCifraStore.getState().setSlotText(0, 0, 'Fmaj7', false);
      useCifraStore.getState().undo();
    });
    expect(useCifraStore.getState().liveSuggestions).toHaveLength(0);

    // Simulated reload / library sync hydration preserves dismissed suggestions from SongDocument
    act(() => {
      const { setlists, songs } = useCifraStore.getState();
      const persistedCopy = JSON.parse(JSON.stringify(songs));
      useCifraStore.getState().applySyncedLibrary(setlists, persistedCopy);
    });
    expect(useCifraStore.getState().liveSuggestions).toHaveLength(0);

    // Opening PatternCompactorModal lets the user restore dismissed suggestions if desired
    act(() => {
      useCifraStore.getState().setPatternModalOpen(true);
    });
    expect(screen.getByText(/2 sugestões ignoradas nesta cifra/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));
    expect(useCifraStore.getState().liveSuggestions.length).toBeGreaterThanOrEqual(2);
    expect(useCifraStore.getState().getActiveSong().dismissedSuggestionIds).toBeUndefined();
  });

  it('opens playback speed slider popover snapping gradually in 0.05x steps (slider, +/- buttons, Ctrl+[ / ], and quick marks)', () => {
    render(<App />);

    const speedBtn = screen.getByLabelText('Velocidade de reprodução');
    expect(speedBtn.textContent).toBe('1x');
    expect(screen.queryByLabelText('Slider de velocidade')).toBeNull();

    // Open popover
    fireEvent.click(speedBtn);
    const slider = screen.getByLabelText('Slider de velocidade') as HTMLInputElement;
    expect(slider.min).toBe('0.25');
    expect(slider.max).toBe('2');
    expect(slider.step).toBe('0.05');

    // Drag to fine 0.05x values (0.95x, 1.35x, and verify non-multiple snaps to nearest 0.05)
    fireEvent.change(slider, { target: { value: '0.95' } });
    expect(useCifraStore.getState().audioRuntime.playbackRate).toBe(0.95);
    expect(speedBtn.textContent).toBe('0.95x');

    fireEvent.change(slider, { target: { value: '1.35' } });
    expect(useCifraStore.getState().audioRuntime.playbackRate).toBe(1.35);
    expect(speedBtn.textContent).toBe('1.35x');

    // Fine -0.05x and +0.05x buttons adjust smoothly by 0.05
    const minusBtns = screen.getAllByLabelText('Diminuir velocidade em 0.05x');
    const plusBtns = screen.getAllByLabelText('Aumentar velocidade em 0.05x');
    fireEvent.click(minusBtns[0]);
    expect(useCifraStore.getState().audioRuntime.playbackRate).toBe(1.3);
    expect(speedBtn.textContent).toBe('1.3x');

    fireEvent.click(plusBtns[0]);
    expect(useCifraStore.getState().audioRuntime.playbackRate).toBe(1.35);

    // Keyboard Ctrl+[ and Ctrl+] step gradually by 0.05x
    fireEvent.keyDown(window, { key: '[', ctrlKey: true });
    expect(useCifraStore.getState().audioRuntime.playbackRate).toBe(1.3);
    fireEvent.keyDown(window, { key: ']', ctrlKey: true });
    expect(useCifraStore.getState().audioRuntime.playbackRate).toBe(1.35);

    // Click 2x quick mark directly
    fireEvent.click(screen.getByTitle('2x'));
    expect(useCifraStore.getState().audioRuntime.playbackRate).toBe(2);
    expect(speedBtn.textContent).toBe('2x');

    // Pressing Escape closes the popover cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByLabelText('Slider de velocidade')).toBeNull();
  });

  it('toggles non-destructive Linear View preserving all manual repeat symbols and keeping sync aligned', () => {
    render(<App />);
    const origSong = useCifraStore.getState().getActiveSong();
    const origMeasuresSnapshot = JSON.stringify(origSong.measures);

    const linearBtn = screen.getByLabelText('Alternar visão linear');
    fireEvent.click(linearBtn);

    expect(useCifraStore.getState().linearView).toBe(true);
    expect(screen.getByTestId('linear-view-banner')).toBeTruthy();

    // Original song measures & repeat symbols are 100% untouched!
    expect(JSON.stringify(useCifraStore.getState().getActiveSong().measures)).toBe(
      origMeasuresSnapshot,
    );

    // Toggle back to Normal View with symbols
    fireEvent.click(linearBtn);
    expect(useCifraStore.getState().linearView).toBe(false);
    expect(screen.queryByTestId('linear-view-banner')).toBeNull();
    expect(JSON.stringify(useCifraStore.getState().getActiveSong().measures)).toBe(
      origMeasuresSnapshot,
    );
  });

  it('applies unfolded Linear View permanently via "Aplicar" button (removing all repeats, voltas, D.S./Coda, %/ //) with Undo support', () => {
    render(<App />);
    const origSong = useCifraStore.getState().getActiveSong();
    const origLen = origSong.measures.length;

    // Add a D.S. al Coda text annotation and nav marker to ensure they are completely stripped too
    act(() => {
      const st = useCifraStore.getState();
      st.toggleMeasureNavMarker(0, 'segno');
      st.addAnnotation(origLen - 1, 'D.S. al Coda', 'above');
    });

    fireEvent.click(screen.getByLabelText('Alternar visão linear'));
    const banner = screen.getByTestId('linear-view-banner');
    const applyBtn = within(banner).getByTestId('linear-view-apply-btn');
    expect(applyBtn.textContent?.trim()).toBe('Aplicar');

    fireEvent.click(applyBtn);

    // Exits preview mode and materializes all unfolded bars permanently without any form symbols!
    expect(useCifraStore.getState().linearView).toBe(false);
    const appliedSong = useCifraStore.getState().getActiveSong();
    expect(appliedSong.measures.length).toBeGreaterThan(origLen);
    for (const m of appliedSong.measures) {
      expect(m.leftBarline).not.toBe('repeat-start');
      expect(m.rightBarline).not.toBe('repeat-end');
      expect(m.volta).toBeUndefined();
      expect(m.navMarkers).toBeUndefined();
      expect(m.repeatSymbol).toBeUndefined();
      expect(m.annotations.some((a) => /D\.S\. al Coda/i.test(a.text))).toBe(false);
    }

    // Undo cleanly restores the original compact chart with symbols!
    act(() => {
      useCifraStore.getState().undo();
    });
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(origLen);
  });

  it('opens D.C. and D.S. complement popovers (al Fine, al Coda, 2x–4x) and renders them on the SVG sheet', () => {
    const { container } = render(<App />);

    // Click D.C. button -> popover appears
    fireEvent.click(screen.getByLabelText('D.C.'));
    const dcDialog = screen.getByLabelText('Opções de D.C.');
    expect(dcDialog).toBeTruthy();

    // Select 2x repeat count, then click "D.C. al Coda"
    fireEvent.click(within(dcDialog).getByText('2x'));
    fireEvent.click(within(dcDialog).getByText('D.C. al Coda'));

    const m0 = useCifraStore.getState().getActiveSong().measures[0];
    expect(m0.navMarkers).toContain('dc-al-coda');
    expect(m0.navRepeatCount).toBe(2);
    let svgTexts = Array.from(container.querySelectorAll('svg text')).map((el) => el.textContent);
    expect(svgTexts).toContain('D.C. al Coda (2x)');

    // Click D.S. button -> pick 3x + "D.S. al Fine" (replaces D.C. cleanly!)
    fireEvent.click(screen.getByLabelText('D.S.'));
    const dsDialog = screen.getByLabelText('Opções de D.S.');
    expect(dsDialog).toBeTruthy();
    fireEvent.click(within(dsDialog).getByText('3x'));
    fireEvent.click(within(dsDialog).getByText('D.S. al Fine'));

    const updated = useCifraStore.getState().getActiveSong().measures[0];
    expect(updated.navMarkers).toContain('ds-al-fine');
    expect(updated.navMarkers).not.toContain('dc-al-coda');
    expect(updated.navRepeatCount).toBe(3);
    svgTexts = Array.from(container.querySelectorAll('svg text')).map((el) => el.textContent);
    expect(svgTexts).toContain('D.S. al Fine (3x)');

    // Click the rendered D.S. text annotation -> opens inline text editor where ArrowDown/ArrowUp moves it AND user can add comments!
    const annHit = screen.getByTestId('ann-hit-0');
    fireEvent.pointerDown(annHit);
    const inlineInput = screen.getByPlaceholderText('Texto na pauta...') as HTMLInputElement;
    expect(inlineInput.value).toBe('D.S. al Fine (3x)');
    fireEvent.keyDown(inlineInput, { key: 'ArrowDown' });
    fireEvent.change(inlineInput, { target: { value: 'D.S. al Fine (3x) (só voz)' } });
    fireEvent.keyDown(inlineInput, { key: 'Enter' });

    const finalM0 = useCifraStore.getState().getActiveSong().measures[0];
    expect(finalM0.annotations[0].position).toBe('below');
    expect(finalM0.annotations[0].text).toBe('D.S. al Fine (3x) (só voz)');
    expect(finalM0.navMarkers).toContain('ds-al-fine');
    expect(finalM0.navRepeatCount).toBe(3);

    // Bold recognized directive + regular trailing comment in SVG
    const boldNode = Array.from(container.querySelectorAll('svg text')).find(
      (el) => el.textContent === 'D.S. al Fine (3x)',
    );
    const commentNode = Array.from(container.querySelectorAll('svg text')).find(
      (el) => el.textContent === ' (só voz)',
    );
    expect(boldNode?.getAttribute('font-weight')).toBe('600');
    expect(commentNode?.getAttribute('font-weight')).toBe('500');
  });

  it('opens repeat-end (:}) popover with 2x/3x/4x + custom count, bolds recognized Nx text, and highlights active barlines & symbols', () => {
    const { container } = render(<App />);

    // Measure 0 in O Mar Serenou has leftBarline: 'double'
    expect(screen.getByLabelText('Barra dupla esquerda').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('Barra simples esquerda').getAttribute('aria-pressed')).toBe('false');

    // Toggle Fermata, Diamond, and N.C. -> each highlights as active (aria-pressed="true")
    const fermataBtn = screen.getByLabelText('Fermata');
    const diamondBtn = screen.getByLabelText('Nota longa');
    const ncBtn = screen.getByLabelText('Sem acorde N.C.');
    expect(fermataBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(fermataBtn);
    expect(fermataBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(diamondBtn);
    expect(diamondBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(ncBtn);
    // Note: N.C. advances beat, so move cursor back to bar 0 slot 0 to verify N.C. active highlight
    act(() => {
      useCifraStore.getState().setCursor({ measureIndex: 0, slotIndex: 0 });
    });
    expect(ncBtn.getAttribute('aria-pressed')).toBe('true');

    // Click Retornello fim (:}) -> opens popover with 2x, 3x, 4x + custom input
    fireEvent.click(screen.getByLabelText('Retornello fim'));
    const repDialog = screen.getByLabelText('Repetições do retornello final');
    expect(repDialog).toBeTruthy();

    // Enter custom repeat count 5 -> saves 5x editable annotation & bolds "5x"
    const customInput = within(repDialog).getByLabelText('Mais repetições');
    fireEvent.change(customInput, { target: { value: '5' } });
    fireEvent.click(within(repDialog).getByRole('button', { name: 'OK' }));

    const m0 = useCifraStore.getState().getActiveSong().measures[0];
    expect(m0.rightBarline).toBe('repeat-end');
    expect(m0.repeatCount).toBe(5);
    expect(screen.getByLabelText('Retornello fim').getAttribute('aria-pressed')).toBe('true');

    const bold5x = Array.from(container.querySelectorAll('svg text')).find(
      (el) => el.textContent === '5x',
    );
    expect(bold5x?.getAttribute('font-weight')).toBe('600');
  });

  it('adds and transposes iReal Pro secondary chords above measures via Ctrl+K (without opening Command Palette)', () => {
    const { container } = render(<App />);

    // Ctrl+K opens inline secondary chord editor, NOT Command Palette!
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', ctrlKey: true });
    expect(useCifraStore.getState().commandPaletteOpen).toBe(false);
    const input = screen.getByLabelText('Acorde secundário') as HTMLInputElement;
    expect(input).toBeTruthy();

    // Type 'b7' -> Tab -> 'bb7' -> Enter!
    fireEvent.change(input, { target: { value: 'b7' } });
    fireEvent.keyDown(input, { key: 'Tab', code: 'Tab' });
    const nextInput = screen.getByLabelText('Acorde secundário') as HTMLInputElement;
    fireEvent.change(nextInput, { target: { value: 'bb7' } });
    fireEvent.keyDown(nextInput, { key: 'Enter', code: 'Enter' });

    const m0 = useCifraStore.getState().getActiveSong().measures[0];
    expect(m0.slots[0].secondaryChord).toBe('B7');
    expect(m0.slots[1].secondaryChord).toBe('Bb7');

    // Rendered on SVG sheet directly above the measure!
    const svgTexts = Array.from(container.querySelectorAll('svg text')).map((el) => el.textContent);
    expect(svgTexts).toContain('B');

    // Transposing +2 semitones also transposes secondary chords (B7 -> C#7, Bb7 -> C7)
    act(() => {
      useCifraStore.getState().transpose(2, false);
    });
    const m0After = useCifraStore.getState().getActiveSong().measures[0];
    expect(m0After.slots[0].secondaryChord).toBe('C#7');
    expect(m0After.slots[1].secondaryChord).toBe('C7');
  });

  it('supports Shift+Backspace / Shift+Delete to delete measures and Ctrl+Shift+V to insert-paste after selection', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      st.addSong('setlist_1', 'Edição Avançada', 'Bossa Nova'); // 8 measures
      ['C', 'D', 'E', 'F', 'G', 'A', 'B', 'C6'].forEach((ch, idx) => {
        useCifraStore.getState().setSlotText(idx, 0, ch, false);
      });
    });

    // Select bars 1..2 (D, E) and copy via Ctrl+C
    act(() => {
      useCifraStore.getState().setSelectionRange({ startMeasure: 1, endMeasure: 2 });
    });
    fireEvent.keyDown(window, { key: 'c', code: 'KeyC', ctrlKey: true });

    // Ctrl+Shift+V inserts D, E AFTER bar 2 (without overwriting F!)
    fireEvent.keyDown(window, { key: 'v', code: 'KeyV', ctrlKey: true, shiftKey: true });
    let chords = useCifraStore
      .getState()
      .getActiveSong()
      .measures.map((m) => m.slots[0].rawText);
    expect(chords).toEqual(['C', 'D', 'E', 'D', 'E', 'F', 'G', 'A', 'B', 'C6']);

    // Selection is now on the 2 inserted bars (3..4); Shift+Backspace deletes both bars completely!
    fireEvent.keyDown(window, { key: 'Backspace', code: 'Backspace', shiftKey: true });
    chords = useCifraStore
      .getState()
      .getActiveSong()
      .measures.map((m) => m.slots[0].rawText);
    expect(chords).toEqual(['C', 'D', 'E', 'F', 'G', 'A', 'B', 'C6']);

    // Shift+Delete on cursor (bar 3 = F) deletes bar 3 completely!
    fireEvent.keyDown(window, { key: 'Delete', code: 'Delete', shiftKey: true });
    chords = useCifraStore
      .getState()
      .getActiveSong()
      .measures.map((m) => m.slots[0].rawText);
    expect(chords).toEqual(['C', 'D', 'E', 'G', 'A', 'B', 'C6']);

    // Plain Backspace with a multi-measure selection (bars 1..3 = D, E, G) clears ALL selected bars' content (keeping the bars)!
    act(() => {
      useCifraStore.getState().setSelectionRange({ startMeasure: 1, endMeasure: 3 });
    });
    fireEvent.keyDown(window, { key: 'Backspace', code: 'Backspace' });
    chords = useCifraStore
      .getState()
      .getActiveSong()
      .measures.map((m) => m.slots[0].rawText);
    expect(chords).toEqual(['C', '', '', '', 'A', 'B', 'C6']);

    // Section buttons (including unified E) highlight when active and toggle OFF via button click or repeating Alt+Letter!
    act(() => {
      useCifraStore.getState().setCursor({ measureIndex: 0, slotIndex: 0 });
    });
    const secABtn = screen.getByLabelText('Seção A');
    const secEBtn = screen.getByLabelText('Seção E');
    expect(secABtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(secABtn);
    expect(useCifraStore.getState().getActiveSong().measures[0].section).toBe('A');
    expect(secABtn.getAttribute('aria-pressed')).toBe('true');

    // Repeating Alt+A toggles Section A OFF cleanly!
    fireEvent.keyDown(window, { key: 'å', code: 'KeyA', altKey: true });
    expect(useCifraStore.getState().getActiveSong().measures[0].section).toBeUndefined();
    expect(secABtn.getAttribute('aria-pressed')).toBe('false');

    // Section E toggles ON and OFF via button click
    fireEvent.click(secEBtn);
    expect(secEBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(secEBtn);
    expect(secEBtn.getAttribute('aria-pressed')).toBe('false');
  });

  it('controls page zoom via top toolbar slider, reset button, and Ctrl+Scroll wheel events', () => {
    render(<App />);
    const slider = screen.getByLabelText('Zoom da página') as HTMLInputElement;
    expect(useCifraStore.getState().sheetZoom).toBe(1);
    expect(slider.value).toBe('1');

    // Change via top slider
    fireEvent.change(slider, { target: { value: '1.4' } });
    expect(useCifraStore.getState().sheetZoom).toBe(1.4);
    expect(screen.getByTitle('Restaurar zoom para 100%').textContent).toBe('140%');

    // Zoom via Ctrl+Scroll wheel on page container
    const pageEl = screen.getAllByTestId('sheet-page')[0];
    const wheelEv = new window.WheelEvent('wheel', {
      deltaY: -100,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(wheelEv, 'ctrlKey', { value: true });
    act(() => {
      pageEl.dispatchEvent(wheelEv);
    });
    expect(useCifraStore.getState().sheetZoom).toBeGreaterThan(1.4);

    // Click % pill to reset cleanly back to 100%
    fireEvent.click(screen.getByTitle('Restaurar zoom para 100%'));
    expect(useCifraStore.getState().sheetZoom).toBe(1);
    expect(screen.getByTitle('Restaurar zoom para 100%').textContent).toBe('100%');
  });

  it('attaches an audio file dropped anywhere onto the app window and shows the Áudio Local badge', async () => {
    render(<App />);
    const wavFile = new File([new Uint8Array([82, 73, 70, 70])], 'arruda_de_guine.wav', {
      type: 'audio/wav',
    });

    const dragEnterEv = new Event('dragenter', { bubbles: true, cancelable: true });
    Object.defineProperty(dragEnterEv, 'dataTransfer', {
      value: { types: ['Files'], files: [] },
    });
    act(() => {
      window.dispatchEvent(dragEnterEv);
    });
    expect(screen.getByTestId('audio-drop-overlay')).toBeTruthy();

    const dropEv = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(dropEv, 'dataTransfer', {
      value: { types: ['Files'], files: [wavFile] },
    });
    await act(async () => {
      window.dispatchEvent(dropEv);
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(screen.queryByTestId('audio-drop-overlay')).toBeNull();
    const audio = useCifraStore.getState().getActiveSong().audio;
    expect(audio?.sourceType).toBe('local');
    expect(audio?.localFileName).toBe('arruda_de_guine.wav');
    expect(audio?.localAudioId).toBeTruthy();
    expect(screen.getByText('Áudio Local')).toBeTruthy();
  });

  it('manages "Todas as músicas" tab, Remove-from-Setlist vs Delete-Everywhere modal, and Inspector key settings', () => {
    render(<App />);

    // Open "Todas as músicas" tab and confirm every demo song is listed
    fireEvent.click(screen.getByRole('tab', { name: /Todas as músicas/i }));
    expect(screen.getByText('Estudo de Baixo & Breques')).toBeTruthy();

    // Add "Estudo de Baixo & Breques" to Setlist 1 too (many-to-many without duplicating song!)
    const totalSongsBefore = useCifraStore.getState().songs.length;
    fireEvent.click(screen.getByLabelText('Adicionar Estudo de Baixo & Breques a uma setlist'));
    fireEvent.click(screen.getByRole('button', { name: /Setlist 1/i }));
    expect(useCifraStore.getState().songs.length).toBe(totalSongsBefore);

    // Switch back to Setlists tab and click delete on "Rascunho Linear (Enxugar)" -> offers choice!
    fireEvent.click(screen.getByRole('tab', { name: /Setlists/i }));
    fireEvent.click(screen.getByLabelText('Excluir Rascunho Linear (Enxugar) da setlist'));
    expect(screen.getByRole('dialog', { name: 'Opções ao excluir música' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Remover só de "Setlist 1"/i }));

    // Removed from Setlist 1, still intact in Todas as músicas!
    expect(
      useCifraStore
        .getState()
        .setlists.find((s) => s.id === 'setlist_1')
        ?.entries?.some((e) => e.songId === 'song_rascunho_linear'),
    ).toBe(false);
    expect(
      useCifraStore.getState().songs.some((s) => s.id === 'song_rascunho_linear'),
    ).toBe(true);

    // Inspector key controls: Nominal vs Transpor + Playlist key override (via custom AppSelect popovers)
    const keySelectBtn = screen.getByRole('button', { name: 'Tonalidade da música' });
    fireEvent.click(screen.getByRole('button', { name: 'Nominal' }));
    fireEvent.click(keySelectBtn);
    const keyListbox = screen.getByRole('listbox', { name: 'Tonalidade da música' });
    fireEvent.click(within(keyListbox).getByRole('option', { name: 'A' }));
    expect(useCifraStore.getState().getActiveSong().meta.key).toBe('A');
    // Chords stay in D because mode was Nominal!
    expect(useCifraStore.getState().getActiveSong().measures[0].slots[0].rawText).toBe('D');

    // Playlist key override updates only Setlist 1 entry
    const plKeySelectBtn = screen.getByRole('button', { name: 'Tonalidade na playlist' });
    fireEvent.click(plKeySelectBtn);
    const plListbox = screen.getByRole('listbox', { name: 'Tonalidade na playlist' });
    fireEvent.click(within(plListbox).getByRole('option', { name: 'Eb' }));
    const entry = useCifraStore
      .getState()
      .setlists.find((s) => s.id === 'setlist_1')
      ?.entries?.find((e) => e.songId === 'song_o_mar_serenou');
    expect(entry?.targetKey).toBe('Eb');
  });

  it('exposes grouped split toolbar actions (Del vs Shift+Del, Paste Insert, Insert Measure) and prominent Visualizar button', () => {
    render(<App />);
    const initialCount = useCifraStore.getState().getActiveSong().measures.length;

    // Primary Del button clears content of bar 0 without deleting the measure
    fireEvent.click(screen.getByLabelText('Limpar conteúdo'));
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(initialCount);
    expect(useCifraStore.getState().getActiveSong().measures[0].slots[0].rawText).toBe('');

    // Split dropdown under Del exposes "Excluir compasso(s) inteiro(s)" (Shift+Del)
    fireEvent.click(screen.getByLabelText('Mais opções de exclusão'));
    fireEvent.click(screen.getByRole('menuitem', { name: /Excluir compasso\(s\) inteiro\(s\)/i }));
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(initialCount - 1);

    // Split dropdown under Measures exposes Insert Measure
    fireEvent.click(screen.getByLabelText('Opções de compassos'));
    fireEvent.click(screen.getByRole('menuitem', { name: /Inserir novo compasso/i }));
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(initialCount);

    // Prominent "Visualizar" button enters Visualization Mode cleanly
    fireEvent.click(screen.getByRole('button', { name: /Visualizar/i }));
    expect(useCifraStore.getState().focusMode).toBe(true);
  });

  it('supports tablature rhythmic notation via Ctrl+R and bottom RhythmDock with direct figure selection, in-place editing, insert mode, keyboard shortcuts & auto-flow', () => {
    render(<App />);

    // Open RhythmDock with Ctrl+R
    fireEvent.keyDown(window, { key: 'r', code: 'KeyR', ctrlKey: true });
    expect(screen.getByTestId('rhythm-dock')).toBeTruthy();

    // Verify all 8 core figure & modifier buttons exist inside RhythmDock
    for (const id of [
      'rhythm-btn-whole',
      'rhythm-btn-half',
      'rhythm-btn-quarter',
      'rhythm-btn-eighth',
      'rhythm-btn-sixteenth',
      'rhythm-btn-dot',
      'rhythm-btn-tie',
      'rhythm-btn-rest',
    ]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }

    // Add 4 sixteenths + 1 quarter, convert the last quarter into an equivalent rest
    fireEvent.click(screen.getByTestId('rhythm-btn-sixteenth'));
    fireEvent.click(screen.getByTestId('rhythm-btn-sixteenth'));
    fireEvent.click(screen.getByTestId('rhythm-btn-sixteenth'));
    fireEvent.click(screen.getByTestId('rhythm-btn-sixteenth'));
    fireEvent.click(screen.getByTestId('rhythm-btn-quarter'));
    fireEvent.click(screen.getByTestId('rhythm-btn-rest'));

    let rhy = useCifraStore.getState().getActiveSong().measures[0].rhythmAnnotations?.[0];
    expect(rhy).toBeTruthy();
    expect(rhy?.position).toBe('above');
    expect(rhy?.events.length).toBe(5);
    expect(rhy?.events[4]).toMatchObject({ duration: 'quarter', isRest: true });

    // --- NEW WORKFLOW: click an earlier figure (index 1) and edit it IN-PLACE without restarting! ---
    fireEvent.pointerDown(screen.getByTestId('rhythm-event-0-1'), { button: 0 });
    expect(useCifraStore.getState().rhythmEdit?.selectedEventIndex).toBe(1);
    expect(screen.getByTestId('rhythm-selection-badge').textContent).toContain('Editando fig. 2/5');

    // Change figure #2 from sixteenth -> eighth in-place using keyboard key '4', and dot it with '.'
    fireEvent.keyDown(window, { key: '4', code: 'Digit4' });
    fireEvent.keyDown(window, { key: '.', code: 'Period' });
    rhy = useCifraStore.getState().getActiveSong().measures[0].rhythmAnnotations?.[0];
    expect(rhy?.events.length).toBe(5);
    expect(rhy?.events[1]).toMatchObject({ duration: 'eighth', dotted: true });
    // Earlier and later figures remain completely untouched!
    expect(rhy?.events[0].duration).toBe('sixteenth');
    expect(rhy?.events[4]).toMatchObject({ duration: 'quarter', isRest: true });

    // Insert a missing quarter note BEFORE figure #2 using Insert Mode (toggle 'I' + press '3')
    fireEvent.click(screen.getByTestId('rhythm-insert-mode-btn'));
    expect(useCifraStore.getState().rhythmEdit?.insertMode).toBe(true);
    expect(screen.getByTestId('rhythm-insert-before-caret')).toBeTruthy();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    rhy = useCifraStore.getState().getActiveSong().measures[0].rhythmAnnotations?.[0];
    expect(rhy?.events.length).toBe(6);
    expect(rhy?.events[1].duration).toBe('quarter');
    expect(rhy?.events[2]).toMatchObject({ duration: 'eighth', dotted: true });

    // Delete ONLY the selected figure (now index 2) with Backspace -> leaves 5 figures intact!
    fireEvent.keyDown(window, { key: 'Backspace' });
    rhy = useCifraStore.getState().getActiveSong().measures[0].rhythmAnnotations?.[0];
    expect(rhy?.events.length).toBe(5);
    expect(rhy?.events[1].duration).toBe('quarter');

    // First Esc clears figure selection back to live append caret; second Esc closes RhythmDock
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useCifraStore.getState().rhythmEdit?.selectedEventIndex).toBeNull();
    expect(screen.getByTestId('rhythm-dock')).toBeTruthy();
    expect(screen.getByTestId('rhythm-append-caret')).toBeTruthy();

    // Move below measure using ArrowDown -> position flips to 'below'
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    rhy = useCifraStore.getState().getActiveSong().measures[0].rhythmAnnotations?.[0];
    expect(rhy?.position).toBe('below');

    // Backspace at append caret pops last event (the quarter rest), leaving 4 figures
    fireEvent.keyDown(window, { key: 'Backspace' });
    rhy = useCifraStore.getState().getActiveSong().measures[0].rhythmAnnotations?.[0];
    expect(rhy?.events.length).toBe(4);

    // Toggle dot & tie on the last figure
    fireEvent.click(screen.getByTestId('rhythm-btn-dot'));
    fireEvent.click(screen.getByTestId('rhythm-btn-tie'));
    rhy = useCifraStore.getState().getActiveSong().measures[0].rhythmAnnotations?.[0];
    expect(rhy?.events[3]).toMatchObject({ duration: 'sixteenth', dotted: true, tieToNext: true });

    // Close with Escape, then click rendered rhythm hitbox on sheet to re-open and delete whole bar with Shift+Delete
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('rhythm-dock')).toBeNull();

    fireEvent.pointerDown(screen.getByTestId('rhythm-hit-0'), { button: 0 });
    expect(screen.getByTestId('rhythm-dock')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Delete', shiftKey: true });
    expect(useCifraStore.getState().getActiveSong().measures[0].rhythmAnnotations?.length ?? 0).toBe(0);
    // Dock stays open after deleting so the user can keep writing rhythms!
    expect(screen.getByTestId('rhythm-dock')).toBeTruthy();

    // Auto-advance across measures by real rhythmic value (O Mar Serenou is 2/4 = 2 quarter beats per bar!)
    fireEvent.click(screen.getByTestId('rhythm-btn-quarter')); // bar 0: 1/2t
    fireEvent.click(screen.getByTestId('rhythm-btn-eighth')); // bar 0: 1.5/2t
    fireEvent.click(screen.getByTestId('rhythm-btn-eighth')); // bar 0: 2/2t (full!)
    fireEvent.click(screen.getByTestId('rhythm-btn-quarter')); // auto-flows to bar 1: 1/2t!

    const m0Rhy = useCifraStore.getState().getActiveSong().measures[0].rhythmAnnotations?.[0];
    const m1Rhy = useCifraStore.getState().getActiveSong().measures[1].rhythmAnnotations?.[0];
    expect(m0Rhy?.events.length).toBe(3);
    expect(m1Rhy?.events.length).toBe(1);
    expect(m1Rhy?.events[0].duration).toBe('quarter');
    expect(useCifraStore.getState().rhythmEdit?.measureIndex).toBe(1);

    // ArrowLeft navigates figure-by-figure back across the barline into measure 0!
    fireEvent.keyDown(window, { key: 'ArrowLeft' }); // bar 1 fig 0
    expect(useCifraStore.getState().rhythmEdit?.measureIndex).toBe(1);
    expect(useCifraStore.getState().rhythmEdit?.selectedEventIndex).toBe(0);
    fireEvent.keyDown(window, { key: 'ArrowLeft' }); // bar 0 fig 2
    expect(useCifraStore.getState().rhythmEdit?.measureIndex).toBe(0);
    expect(useCifraStore.getState().rhythmEdit?.selectedEventIndex).toBe(2);

    // Inserting another element (e.g. Ctrl+T inline text) automatically closes RhythmDock
    fireEvent.keyDown(window, { key: 't', code: 'KeyT', ctrlKey: true });
    expect(screen.queryByTestId('rhythm-dock')).toBeNull();
  });

  it('allows renaming setlists inline and picking playlist song keys via custom popover (no native select)', () => {
    render(<App />);

    // Rename Setlist 1 inline via the ⋯ setlist menu
    fireEvent.click(screen.getByLabelText('Mais opções da setlist Setlist 1'));
    const slMenu = screen.getByRole('menu', { name: 'Opções da setlist Setlist 1' });
    fireEvent.click(within(slMenu).getByRole('menuitem', { name: /Renomear setlist/i }));
    const renameInput = screen.getByLabelText('Renomear setlist Setlist 1') as HTMLInputElement;
    fireEvent.change(renameInput, { target: { value: 'Roda de Samba' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(useCifraStore.getState().setlists.find((s) => s.id === 'setlist_1')?.name).toBe(
      'Roda de Samba',
    );

    // Click borderless key button on "O Mar Serenou" inside "Roda de Samba" -> opens custom listbox popover
    const keyBtn = screen.getByLabelText('Tom de O Mar Serenou na setlist Roda de Samba');
    expect(keyBtn.tagName).toBe('BUTTON');
    fireEvent.click(keyBtn);

    const picker = screen.getByRole('listbox', { name: /Selecionar tom na setlist Roda de Samba/i });
    expect(picker).toBeTruthy();
    const fOption = Array.from(picker.querySelectorAll('[role="option"]')).find(
      (el) => el.textContent === 'F',
    ) as HTMLElement;
    expect(fOption).toBeTruthy();
    fireEvent.click(fOption);

    const entry = useCifraStore
      .getState()
      .setlists.find((s) => s.id === 'setlist_1')
      ?.entries?.find((e) => e.songId === 'song_o_mar_serenou');
    expect(entry?.targetKey).toBe('F');
    // Original written chords remain unchanged in D
    expect(useCifraStore.getState().getActiveSong().measures[0].slots[0].rawText).toBe('D');
  });

  it('in Visualization Mode: toggles left songs/setlists sidebar, crops unused bottom whitespace, and blocks zoom/scroll', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Visualizar/i }));
    expect(useCifraStore.getState().focusMode).toBe(true);

    // On desktop, Setlists sidebar starts OPEN by default in Visualization Mode!
    expect(screen.getByTestId('stage-sidebar-panel')).toBeTruthy();

    // Switch song directly from the open sidebar in Visualization Mode
    fireEvent.click(screen.getByText('Rascunho Linear (Enxugar)'));
    expect(useCifraStore.getState().activeSongId).toBe('song_rascunho_linear');

    // Collapse sidebar and re-expand via Setlists toggle button
    fireEvent.click(screen.getByTestId('stage-sidebar-toggle'));
    expect(screen.queryByTestId('stage-sidebar-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('stage-sidebar-toggle'));
    expect(screen.getByTestId('stage-sidebar-panel')).toBeTruthy();

    // Bottom whitespace is cropped on the SVG viewBox in Visualization Mode (< full 1056pt height)
    const svg = screen.getByTestId('sheet-page').querySelector('svg')!;
    const vb = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number);
    expect(vb[3]).toBeGreaterThan(200);
    expect(vb[3]).toBeLessThan(1056);

    // Ctrl+Scroll zoom is disabled in Visualization Mode
    const zoomBefore = useCifraStore.getState().sheetZoom;
    fireEvent.wheel(screen.getByTestId('sheet-page'), { ctrlKey: true, deltaY: -120 });
    expect(useCifraStore.getState().sheetZoom).toBe(zoomBefore);

    // Clicking "Editor" switches cleanly to Editor Mode where the toolbar update button is right beside Comandos
    fireEvent.click(screen.getByRole('button', { name: /Abrir modo Editor/i }));
    expect(useCifraStore.getState().focusMode).toBe(false);
    expect(screen.getAllByTestId('update-check-btn-toolbar').length).toBeGreaterThanOrEqual(1);
  });

  it('audio sync UX: unified play/pause with restart on left, "Cabeça do compasso" label, large touch TAP button, and full-measure anchor hover', () => {
    render(<App />);

    // 1. Unified Play/Pause button with Restart ("Voltar ao início") directly to its left
    const restartBtn = screen.getByTestId('transport-restart-btn');
    const playPauseBtn = screen.getByTestId('transport-play-pause-btn');
    expect(restartBtn.nextElementSibling).toBe(playPauseBtn);
    expect(screen.queryByRole('button', { name: /^Pausar$/i })).toBeNull();

    // 2. Attach local audio metadata so sync controls (Tap mode, Sincroniza, Ancorar) are enabled
    act(() => {
      useCifraStore.getState().setAudioConfig({
        sourceType: 'local',
        url: '',
        localFileName: 'Faixa Teste.mp3',
      });
    });

    // 3. Activate "Sincroniza" -> opens sync strip + large touchscreen TAP button overlay
    const syncBtn = screen.getByRole('button', { name: /Sincroniza/i });
    fireEvent.click(syncBtn);
    expect(useCifraStore.getState().syncMode).toBe('recording');
    expect(screen.getByTestId('touch-tap-overlay')).toBeTruthy();

    // 4. Toggle tap mode -> text switches to "Tap: Cabeça do compasso"
    const tapModeBtn = screen.getByRole('button', { name: /Tap: por tempo/i });
    fireEvent.click(tapModeBtn);
    expect(screen.getByRole('button', { name: /Tap: Cabeça do compasso/i })).toBeTruthy();

    // 5. Tap the large touchscreen TAP button -> records taps cleanly, then stop recording
    const touchTapBtn = screen.getByTestId('touch-tap-btn');
    fireEvent.pointerDown(touchTapBtn);
    expect(
      useCifraStore.getState().getActiveSong().audio?.syncMap?.timestampsMs.length ?? 0,
    ).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByTestId('touch-tap-stop-btn'));
    expect(useCifraStore.getState().syncMode).not.toBe('recording');
    expect(screen.queryByTestId('touch-tap-overlay')).toBeNull();
    // Finishing recording with >=1 tap automatically enters Anchor Picking mode!
    expect(useCifraStore.getState().pickingAnchor).toBe(true);

    // 6. Verify "Ancorar" toggle off/on + full-measure cursor-pointer hover & click anchoring
    const anchorBtn = screen.getByRole('button', { name: /Ancorar/i });
    fireEvent.click(anchorBtn);
    expect(useCifraStore.getState().pickingAnchor).toBe(false);
    fireEvent.click(anchorBtn);
    expect(useCifraStore.getState().pickingAnchor).toBe(true);

    const slot01 = screen.getByTestId('anchor-slot-0-1');
    expect(slot01.getAttribute('class')).toContain('cursor-pointer');
    fireEvent.pointerEnter(slot01);
    const hoverHighlight = screen.getByTestId('anchor-hover-highlight');
    expect(hoverHighlight.textContent).toContain('c.1');
    expect(hoverHighlight.textContent).toContain('t.2');

    // Click to anchor -> exits pickingAnchor cleanly
    fireEvent.pointerDown(slot01, { button: 0 });
    expect(useCifraStore.getState().pickingAnchor).toBe(false);
    expect(screen.queryByTestId('anchor-hover-highlight')).toBeNull();
  });

  it('inserting a mid-song time signature via Inspector with selected measures automatically restores original meter on the following measure', () => {
    const { container } = render(<App />);

    // Zero native <select> controls anywhere in the app (all replaced by custom AppSelect!)
    expect(container.querySelectorAll('select').length).toBe(0);

    // Descriptive labels "Fórmula de compasso" & "Quebra de linha" present in Inspector
    expect(screen.getByText('Fórmula de compasso')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Quebra de linha' })).toBeTruthy();

    // Select measures 2..3 (1-based: compassos 3–4) on O Mar Serenou (2/4)
    act(() => {
      useCifraStore.getState().setSelectionRange({ startMeasure: 2, endMeasure: 3 });
    });

    const meterBtn = screen.getByRole('button', { name: 'Mudança de compasso neste compasso' });
    fireEvent.click(meterBtn);
    const meterListbox = screen.getByRole('listbox', { name: 'Mudança de compasso neste compasso' });
    fireEvent.click(within(meterListbox).getByRole('option', { name: '3/4' }));

    const measures = useCifraStore.getState().getActiveSong().measures;
    expect(measures[2].timeSignature).toEqual({ beats: 3, beatType: 4 });
    expect(measures[3].timeSignature).toBeUndefined();
    expect(measures[2].slots.length).toBe(3);
    expect(measures[3].slots.length).toBe(3);
    // Measure 4 (next after selection) automatically reverts to 2/4
    expect(measures[4].timeSignature).toEqual({ beats: 2, beatType: 4 });
    expect(measures[4].slots.length).toBe(2);
  });

  it('auto-populates song BPM from synced audio average BPM and allows manual override afterwards', () => {
    const { container } = render(<App />);
    const bpmInput = screen.getByLabelText('BPM') as HTMLInputElement;
    expect(bpmInput.value).toBe('');

    // Attach synced audio with beats every 500ms -> 120 BPM average
    act(() => {
      useCifraStore.getState().setAudioConfig({
        sourceType: 'local',
        url: '',
        localFileName: 'samba.mp3',
        syncMap: {
          mode: 'per-beat',
          anchorUnrolledIndex: 0,
          anchorBeat: 1,
          latencyOffsetMs: 0,
          timestampsMs: [1000, 1500, 2000, 2500, 3000],
        },
      });
    });

    // BPM input and rendered SVG sheet automatically show 120 BPM with "Sync" badge!
    expect(bpmInput.value).toBe('120');
    expect(screen.getByTestId('bpm-sync-badge')).toBeTruthy();
    const svgTexts = Array.from(container.querySelectorAll('svg text')).map((el) => el.textContent);
    expect(svgTexts.some((t) => t?.includes('120 bpm'))).toBe(true);

    // User can still override BPM manually at any time
    fireEvent.focus(bpmInput);
    fireEvent.change(bpmInput, { target: { value: '128' } });
    fireEvent.blur(bpmInput);
    expect(bpmInput.value).toBe('128');
    expect(useCifraStore.getState().getActiveSong().meta.bpm).toBe(128);
    expect(screen.queryByTestId('bpm-sync-badge')).toBeNull();
  });

  it('shows automatic section line breaks as active ("Auto") in Inspector and lets the user toggle them off/on', () => {
    render(<App />);

    // Move cursor to measure 2 (3rd bar of row 0 in O Mar Serenou, which has 8 bars/system)
    act(() => {
      useCifraStore.getState().setCursor({ measureIndex: 2, slotIndex: 0 });
    });

    const lineBreakBtn = screen.getByRole('button', { name: 'Quebra de linha' });
    expect(lineBreakBtn.getAttribute('aria-pressed')).toBe('false');
    expect(lineBreakBtn.textContent).toContain('Off');

    // Insert section marker [B] on measure 2 -> automatically breaks onto row 1 & lights up "Quebra de linha" as Auto!
    fireEvent.click(screen.getByLabelText('Seção B'));
    expect(lineBreakBtn.getAttribute('aria-pressed')).toBe('true');
    expect(lineBreakBtn.textContent).toContain('Auto');

    let scene = layoutSongScene(useCifraStore.getState().getActiveSong());
    const m1Before = scene.pages[0].measureBoxes.find((mb) => mb.measureIndex === 1)!;
    const m2Before = scene.pages[0].measureBoxes.find((mb) => mb.measureIndex === 2)!;
    expect(m2Before.systemIndex).toBeGreaterThan(m1Before.systemIndex);

    // Click "Quebra de linha" to disable the automatic section break -> [B] stays on the SAME row as measure 1!
    fireEvent.click(lineBreakBtn);
    expect(lineBreakBtn.getAttribute('aria-pressed')).toBe('false');
    expect(lineBreakBtn.textContent).toContain('Off');

    scene = layoutSongScene(useCifraStore.getState().getActiveSong());
    const m1After = scene.pages[0].measureBoxes.find((mb) => mb.measureIndex === 1)!;
    const m2After = scene.pages[0].measureBoxes.find((mb) => mb.measureIndex === 2)!;
    expect(m2After.systemIndex).toBe(m1After.systemIndex);

    // Moving cursor to preceding measure 1 shows the same suppressed state, and clicking re-enables the auto break!
    act(() => {
      useCifraStore.getState().setCursor({ measureIndex: 1, slotIndex: 0 });
    });
    expect(lineBreakBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(lineBreakBtn);
    expect(lineBreakBtn.getAttribute('aria-pressed')).toBe('true');
    expect(lineBreakBtn.textContent).toContain('Auto');

    scene = layoutSongScene(useCifraStore.getState().getActiveSong());
    const m1Restored = scene.pages[0].measureBoxes.find((mb) => mb.measureIndex === 1)!;
    const m2Restored = scene.pages[0].measureBoxes.find((mb) => mb.measureIndex === 2)!;
    expect(m2Restored.systemIndex).toBeGreaterThan(m1Restored.systemIndex);
  });

  it('imports an iReal Pro setlist link (irealb://) directly from the Sidebar Import menu', () => {
    render(<App />);

    const prog = obfuscateIrealProgression(
      '[*AT24<*68 Samba Teste>G |x |E-7 |A7 |D7 |x |G |x Z',
    );
    const songBody = ['Samba Teste', 'Compositor X', '', 'Samba', 'G', '', prog, '', '190', '0'].join('=');
    const irealUrl = `irealb://${encodeURIComponent(`${songBody}===Setlist iReal UI`)}`;

    // Open Sidebar Import popover -> choose "Colar link iReal (irealb://)" -> paste -> submit!
    fireEvent.click(screen.getByLabelText('Importar música ou setlist'));
    const dialog = screen.getByRole('dialog', { name: 'Opções de importação' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Colar link iReal/i }));

    const textarea = within(dialog).getByLabelText('Link iReal Pro');
    fireEvent.change(textarea, { target: { value: irealUrl } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Importar' }));

    const state = useCifraStore.getState();
    const importedSetlist = state.setlists.find((sl) => sl.name === 'Setlist iReal UI');
    expect(importedSetlist).toBeTruthy();
    const active = state.getActiveSong();
    expect(active.meta.title).toBe('Samba Teste');
    expect(active.meta.bpm).toBe(190);
    expect(active.measures[0].slots[0].rawText).toBe('G');

    // Merge another iReal bundle into the existing "Setlist iReal UI", skipping duplicate title
    const progNew = obfuscateIrealProgression('[*AT24C |G7 |C |x Z');
    const dupBody = ['samba teste', 'Compositor X', '', 'Samba', 'G', '', prog, '', '190', '0'].join('=');
    const newBody = ['Nova Música', 'Compositor Y', '', 'Samba', 'C', '', progNew, '', '180', '0'].join('=');
    const mergeUrl = `irealb://${encodeURIComponent(`${dupBody}===${newBody}===Setlist iReal UI`)}`;

    let mergeRes!: ReturnType<typeof state.importCifraBundle>;
    act(() => {
      mergeRes = useCifraStore.getState().importCifraBundle(mergeUrl, {
        targetSetlistName: 'Setlist iReal UI',
        skipExistingTitles: true,
      });
    });
    expect(mergeRes.importedCount).toBe(1);
    expect(mergeRes.skippedCount).toBe(1);
    expect(mergeRes.totalInSetlist).toBe(2);
    const mergedSetlist = useCifraStore
      .getState()
      .setlists.find((sl) => sl.name === 'Setlist iReal UI');
    expect(mergedSetlist?.entries).toHaveLength(2);
  });

  it('renders StageViewBar at top, compact StageMiniPlayer at bottom, and auto-transposes audio pitch with Stage key (D -> E = +2 st)', () => {
    const { container } = render(<App />);

    // Set song key to D major with linked audio and switch into Visualization Mode (focusMode = true)
    act(() => {
      const st = useCifraStore.getState();
      st.updateMeta({ key: 'D' });
      st.setAudioConfig({
        sourceType: 'local',
        url: '',
        localFileName: 'samba-em-re.mp3',
        localAudioId: 'audio_test_d',
      });
      st.updateAudioRuntime({ durationMs: 180000, currentTimeMs: 15000, ready: true, isPlaying: false });
      if (!st.focusMode) {
        st.toggleFocusMode();
      }
    });

    const topBar = screen.getByTestId('stage-top-bar');
    const mainCanvas = container.querySelector('main')!;
    const miniPlayer = screen.getByTestId('stage-mini-player');

    // Verify vertical order: StageViewBar (top) -> main sheet canvas -> StageMiniPlayer (bottom)
    expect(topBar.compareDocumentPosition(mainCanvas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mainCanvas.compareDocumentPosition(miniPlayer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Verify StageMiniPlayer has ONLY Restart (left of Play/Pause), unified Play/Pause, Volume button, and Progress Slider
    const restartBtn = within(miniPlayer).getByRole('button', { name: 'Voltar ao começo' });
    const playBtn = within(miniPlayer).getByRole('button', { name: 'Tocar áudio' });
    const volumeBtn = within(miniPlayer).getByTestId('stage-volume-btn');
    const slider = within(miniPlayer).getByRole('slider', { name: 'Progresso do áudio' });
    expect(within(miniPlayer).getAllByRole('button')).toHaveLength(3);
    expect(restartBtn.compareDocumentPosition(playBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(volumeBtn).toBeTruthy();
    expect(slider).toBeTruthy();
    expect(screen.queryByTestId('stage-audio-pitch-badge')).toBeNull();

    // Transpose from D major to E major (+2 semitones / +1 tom acima) via top StageViewBar!
    fireEvent.click(within(topBar).getByRole('button', { name: 'Selecionar tonalidade' }));
    fireEvent.click(screen.getByRole('option', { name: 'E' }));

    expect(useCifraStore.getState().stageTransposeSemitones).toBe(2);
    const pitchBadge = screen.getByTestId('stage-audio-pitch-badge');
    expect(pitchBadge.textContent).toBe('+2 st');

    // Returning to Original resets transposition to 0 semitones
    fireEvent.click(within(topBar).getByTitle('Voltar ao tom original'));
    expect(useCifraStore.getState().stageTransposeSemitones).toBe(0);
    expect(screen.queryByTestId('stage-audio-pitch-badge')).toBeNull();
  });

  it('toggles distraction-free fullscreen on 1 click on stage sheet and navigates songs via horizontal touch swipe', () => {
    render(<App />);

    // Ensure at least 2 songs in the active setlist and enter Visualization Mode
    act(() => {
      const st = useCifraStore.getState();
      const slId = st.activeSetlistId ?? st.setlists[0]?.id ?? null;
      st.addSong(slId, 'Segunda Música Swipe', 'Samba');
      st.selectSong(st.songs[0].id, slId);
      if (!st.focusMode) st.toggleFocusMode();
    });

    const firstSongId = useCifraStore.getState().activeSongId;
    expect(screen.getByTestId('stage-top-bar')).toBeTruthy();
    expect(screen.getByTestId('stage-mini-player')).toBeTruthy();

    // 1 click on the sheet area hides top bar, sidebar, and mini player (fullscreen!)
    const sheetArea = screen.getByTestId('stage-sheet-area');
    fireEvent.click(sheetArea);
    expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('true');
    expect(screen.queryByTestId('stage-top-bar')).toBeNull();
    expect(screen.queryByTestId('stage-mini-player')).toBeNull();
    expect(screen.queryByTestId('stage-sidebar-panel')).toBeNull();

    // 1 more click brings all menus back!
    fireEvent.click(sheetArea);
    expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('false');
    expect(screen.getByTestId('stage-top-bar')).toBeTruthy();
    expect(screen.getByTestId('stage-mini-player')).toBeTruthy();

    // Swipe left (right -> left) advances to next song!
    fireEvent.touchStart(sheetArea, { touches: [{ clientX: 320, clientY: 200 }] });
    fireEvent.touchEnd(sheetArea, { changedTouches: [{ clientX: 120, clientY: 205 }] });
    const afterNextId = useCifraStore.getState().activeSongId;
    expect(afterNextId).not.toBe(firstSongId);

    // Swipe right (left -> right) goes back to previous song!
    fireEvent.touchStart(sheetArea, { touches: [{ clientX: 100, clientY: 200 }] });
    fireEvent.touchEnd(sheetArea, { changedTouches: [{ clientX: 290, clientY: 195 }] });
    expect(useCifraStore.getState().activeSongId).toBe(firstSongId);
  });

  it('renders MobileChordBar with SVG icons, chord extensions popover (2,4,6,9,11,13), and Outros musical symbols popover', () => {
    render(<App />);

    // Switch to Editor Mode with clean slot
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.setSlotText(0, 0, 'C', false);
      st.setCursor({ measureIndex: 0, slotIndex: 0 });
    });

    const bar = screen.getByTestId('mobile-chord-bar');

    // Authentic vector SVG icons inside Sharp, Flat, 1-bar repeat, 2-bar repeat, and Repeat barline buttons
    for (const label of [
      'Sustenido',
      'Bemol',
      'Repetir 1 compasso',
      'Repetir 2 compassos',
      'Retornello',
    ]) {
      const btn = within(bar).getByRole('button', { name: label });
      expect(btn.querySelector('svg')).toBeTruthy();
    }

    // Open chord extensions popover -> verify 2, 4, 6, 9, 11, 13 -> click 9 -> appends '9' to 'C' -> 'C9'
    fireEvent.click(within(bar).getByRole('button', { name: 'Extensões de acorde' }));
    const extDialog = within(bar).getByRole('dialog', { name: 'Extensões de acorde' });
    for (const ext of ['2', '4', '6', '9', '11', '13']) {
      expect(within(extDialog).getByRole('button', { name: ext })).toBeTruthy();
    }
    fireEvent.click(within(extDialog).getByRole('button', { name: '9' }));
    expect(useCifraStore.getState().getActiveSong().measures[0].slots[0].rawText).toBe('C9');

    // Open "Outros" popover -> verify desktop symbols & apply Fermata + Segno
    fireEvent.click(within(bar).getByRole('button', { name: 'Outros símbolos musicais' }));
    const otherDialog = within(bar).getByRole('dialog', { name: 'Outros símbolos musicais' });
    fireEvent.click(within(otherDialog).getByRole('button', { name: 'Fermata' }));
    expect(useCifraStore.getState().getActiveSong().measures[0].slots[0].fermata).toBe(true);

    fireEvent.click(within(bar).getByRole('button', { name: 'Outros símbolos musicais' }));
    const otherDialog2 = within(bar).getByRole('dialog', { name: 'Outros símbolos musicais' });
    fireEvent.click(within(otherDialog2).getByRole('button', { name: 'Segno' }));
    expect(useCifraStore.getState().getActiveSong().measures[0].navMarkers).toContain('segno');
  });

  it('displays 1-based position numbers on setlist song cards and reorders songs via drag-and-drop', () => {
    render(<App />);

    // Add 2 more songs to setlist_1 so we have 3 songs in order [s0, s1, s2]
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSong('setlist_1', 'Segunda da Lista', 'Samba');
      st.addSong('setlist_1', 'Terceira da Lista', 'Samba');
    });

    const slBefore = useCifraStore.getState().setlists.find((s) => s.id === 'setlist_1')!;
    const initialIds = slBefore.entries!.map((e) => e.songId);
    const [id0, id1, id2, ...restIds] = initialIds;

    // Position numbers 1, 2, 3... match initial order
    expect(screen.getByTestId(`setlist-song-pos-setlist_1-${id0}`).textContent).toBe('1');
    expect(screen.getByTestId(`setlist-song-pos-setlist_1-${id1}`).textContent).toBe('2');
    expect(screen.getByTestId(`setlist-song-pos-setlist_1-${id2}`).textContent).toBe('3');

    // Drag song 3 (index 2) up onto the top half of song 1 (index 0) -> new order [id2, id0, id1, ...rest]
    const card2 = screen.getByTestId(`setlist-song-card-setlist_1-${id2}`);
    const card0 = screen.getByTestId(`setlist-song-card-setlist_1-${id0}`);
    card0.getBoundingClientRect = () =>
      ({ top: 100, bottom: 140, height: 40, left: 0, right: 200, width: 200, x: 0, y: 100, toJSON: () => {} }) as DOMRect;
    const dt = { effectAllowed: '', dropEffect: '', setData: () => {} };

    fireEvent.dragStart(card2, { dataTransfer: dt });
    fireEvent.dragOver(card0, { clientY: 105, dataTransfer: dt });
    fireEvent.drop(card0, { clientY: 105, dataTransfer: dt });
    fireEvent.dragEnd(card2);

    const slAfter = useCifraStore.getState().setlists.find((s) => s.id === 'setlist_1')!;
    expect(slAfter.entries!.map((e) => e.songId)).toEqual([id2, id0, id1, ...restIds]);

    // Position numbers automatically update to 1, 2, 3 in the new order!
    expect(screen.getByTestId(`setlist-song-pos-setlist_1-${id2}`).textContent).toBe('1');
    expect(screen.getByTestId(`setlist-song-pos-setlist_1-${id0}`).textContent).toBe('2');
    expect(screen.getByTestId(`setlist-song-pos-setlist_1-${id1}`).textContent).toBe('3');
  });

  it('loads pasted YouTube links directly via subtle YouTube IFrame API (no yt-dlp), preserves links across song switches, reuses 1 iframe, and offers local fallback on embed errors', async () => {
    const ytCacheDownloadUrls: string[] = [];
    const origFetch = globalThis.fetch;

    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/yt-cache/download')) {
        ytCacheDownloadUrls.push(url);
      }
      // oEmbed metadata stub
      return Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }) as typeof fetch;

    try {
      render(<App />);
      act(() => {
        const st = useCifraStore.getState();
        if (st.focusMode) st.toggleFocusMode();
        st.addSong('setlist_1', 'Música B', 'Samba');
        st.selectSong(st.songs[0].id, 'setlist_1');
      });

      // Subtle persistent hidden YouTube host is mounted with 200x112 low-quality ABR footprint
      const ytHost = screen.getByTestId('youtube-audio-host');
      expect(ytHost.style.width).toBe('200px');
      expect(ytHost.style.height).toBe('112px');
      expect(ytHost.style.pointerEvents).toBe('none');

      const songAId = useCifraStore.getState().songs[0].id;
      const songBId = useCifraStore.getState().songs.find((s) => s.meta.title === 'Música B')!.id;

      // Paste YouTube link #1 on Song A
      const urlInput = screen.getByPlaceholderText('Colar link YouTube ou Spotify...');
      fireEvent.change(urlInput, { target: { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Abrir' }));

      // Wait for IndexedDB check microtasks to finish and trigger loadYouTube
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });

      expect(useCifraStore.getState().songs.find((s) => s.id === songAId)?.audio?.videoId).toBe(
        'dQw4w9WgXcQ',
      );
      expect(ytCacheDownloadUrls).toHaveLength(0);
      expect(createdStubYtPlayers).toHaveLength(1);
      expect(createdStubYtPlayers[0].videoId).toBe('dQw4w9WgXcQ');
      expect(createdStubYtPlayers[0].width).toBe(200);
      expect(createdStubYtPlayers[0].height).toBe(112);

      act(() => {
        createdStubYtPlayers[0].emitReady(212);
      });
      expect(useCifraStore.getState().audioRuntime.backend).toBe('youtube');
      expect(useCifraStore.getState().audioRuntime.durationMs).toBe(212000);
      expect(screen.getByTestId('yt-iframe-badge')).toBeTruthy();

      // Switch to Song B and paste YouTube link #2 -> reuses the SAME YT.Player instance!
      act(() => {
        useCifraStore.getState().selectSong(songBId, 'setlist_1');
      });
      fireEvent.change(screen.getByPlaceholderText('Colar link YouTube ou Spotify...'), {
        target: { value: 'https://www.youtube.com/watch?v=9bZkp7q19f0' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Abrir' }));

      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });

      // Switching Song A (YouTube) -> Song B (no audio yet) cleanly unloads the iframe to free RAM,
      // then pasting link #2 creates the player for Song B, and subsequent YT <-> YT song switches REUSE 1 iframe!
      expect(useCifraStore.getState().songs.find((s) => s.id === songAId)?.audio?.videoId).toBe(
        'dQw4w9WgXcQ',
      );
      expect(useCifraStore.getState().songs.find((s) => s.id === songBId)?.audio?.videoId).toBe(
        '9bZkp7q19f0',
      );
      expect(ytCacheDownloadUrls).toHaveLength(0);
      expect(createdStubYtPlayers).toHaveLength(2);
      const warmPlayer = createdStubYtPlayers[1];
      expect(warmPlayer.videoId).toBe('9bZkp7q19f0');
      act(() => {
        warmPlayer.emitReady(252);
      });

      // Now switch Song B (YouTube) -> Song A (YouTube) -> Song B (YouTube): MUST reuse warmPlayer (NO 3rd iframe!)
      act(() => {
        useCifraStore.getState().selectSong(songAId, 'setlist_1');
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });
      expect(createdStubYtPlayers).toHaveLength(2);
      expect(warmPlayer.videoId).toBe('dQw4w9WgXcQ');

      act(() => {
        useCifraStore.getState().selectSong(songBId, 'setlist_1');
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });
      expect(createdStubYtPlayers).toHaveLength(2);
      expect(warmPlayer.videoId).toBe('9bZkp7q19f0');

      // Embed-blocked error (150) displays friendly Portuguese notice + 1-click "Abrir arquivo local" button
      act(() => {
        warmPlayer.emitError(150);
      });
      expect(useCifraStore.getState().audioRuntime.error).toMatch(/bloqueou reprodução incorporada/i);
      expect(screen.getByRole('button', { name: 'Abrir arquivo local' })).toBeTruthy();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('keeps YouTube IFrame playing seamlessly across Editor <-> Visualization switches, syncs measures, and never pitch-shifts YouTube audio while preserving visual transposition (Option 2A)', async () => {
    const setPitchSpy = vi.spyOn(CifraAudioController.prototype, 'setPitchSemitones');
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    ) as typeof fetch;

    try {
      render(<App />);
      const hostBeforeStage = screen.getByTestId('youtube-audio-host');

      // Link a YouTube track on the active song
      const urlInput = screen.getByPlaceholderText('Colar link YouTube ou Spotify...');
      fireEvent.change(urlInput, { target: { value: 'https://youtu.be/TnlPtaPxXfc' } });
      fireEvent.click(screen.getByRole('button', { name: 'Abrir' }));

      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });

      expect(createdStubYtPlayers).toHaveLength(1);
      const ytPlayer = createdStubYtPlayers[0];
      act(() => {
        ytPlayer.emitReady(180);
        ytPlayer.currentTimeSec = 1.0;
        ytPlayer.emitState(1); // PLAYING
      });

      expect(useCifraStore.getState().audioRuntime.isPlaying).toBe(true);
      expect(useCifraStore.getState().audioRuntime.backend).toBe('youtube');

      // Attach a syncMap and enable Active Sync -> advances activeSyncPosition cleanly
      act(() => {
        const st = useCifraStore.getState();
        const active = st.getActiveSong();
        st.setAudioConfig({
          ...active.audio!,
          syncMap: {
            mode: 'per-beat',
            anchorUnrolledIndex: 0,
            anchorBeat: 1,
            latencyOffsetMs: 0,
            timestampsMs: [0, 500, 1000, 1500, 2000, 2500, 3000, 3500],
          },
        });
        st.setSyncMode('active');
        ytPlayer.currentTimeSec = 2.05;
        st.syncFollowTime(2050, true);
      });
      // O Mar Serenou is 2/4 (2 beats/measure): 0-999ms = m0, 1000-1999ms = m1, 2000-2999ms = m2
      expect(useCifraStore.getState().activeSyncPosition?.measureIndex).toBe(2);

      // Switch to Visualization Mode WHILE playing -> persistent host node is IDENTICAL & playback never stops!
      act(() => {
        useCifraStore.getState().toggleFocusMode();
      });
      expect(useCifraStore.getState().focusMode).toBe(true);
      expect(screen.getByTestId('youtube-audio-host')).toBe(hostBeforeStage);
      expect(createdStubYtPlayers).toHaveLength(1);
      expect(useCifraStore.getState().audioRuntime.isPlaying).toBe(true);
      expect(screen.getByTestId('stage-yt-badge')).toBeTruthy();

      // Transpose chart visually +2 semitones in Visualization Mode:
      // Visual transpose works, pitch badge (+2 st) stays HIDDEN, discreet "YT · tom orig." shows, and setPitchSemitones is NEVER called with non-zero!
      setPitchSpy.mockClear();
      act(() => {
        useCifraStore.getState().setStageTranspose(2, false);
      });
      expect(useCifraStore.getState().stageTransposeSemitones).toBe(2);
      expect(screen.queryByTestId('stage-audio-pitch-badge')).toBeNull();
      expect(screen.getByTestId('stage-yt-original-pitch-badge').textContent).toContain('YT · tom orig.');
      for (const [arg] of setPitchSpy.mock.calls) {
        expect(arg).toBe(0);
      }

      // Switch Visualization Mode to "Em linha" (LineStripCanvas) while YouTube plays -> renders cleanly without crash!
      act(() => {
        useSettingsStore.getState().setStagePageLayout('line');
      });
      expect(screen.getByTestId('stage-mini-player')).toBeTruthy();
      expect(screen.getByTestId('stage-yt-original-pitch-badge')).toBeTruthy();

      // Regression check: when backend is 'local' (local file or Drive MP3), "+2 st" pitch badge DOES appear & setPitchSemitones(2) IS called!
      setPitchSpy.mockClear();
      act(() => {
        useCifraStore.getState().updateAudioRuntime({ backend: 'local' });
      });
      expect(screen.getByTestId('stage-audio-pitch-badge').textContent).toBe('+2 st');
      expect(screen.queryByTestId('stage-yt-original-pitch-badge')).toBeNull();
      expect(setPitchSpy).toHaveBeenCalledWith(2);
    } finally {
      setPitchSpy.mockRestore();
      globalThis.fetch = origFetch;
    }
  });

  it('resolves duplicate imports (keep old, replace old, keep both with Apply to All), groups versions in Todas as músicas, switches version via right-click in Setlists, and separates when renamed', () => {
    const { container } = render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
    });

    const originalMar = useCifraStore.getState().songs[0]; // "O Mar Serenou"
    const originalRascunho = useCifraStore.getState().songs[1]; // "Rascunho Linear"

    // 1. Batch-import 2 duplicate songs via iReal link -> opens ImportConflictModal with "Aplicar em todos"
    const progA = obfuscateIrealProgression('[*AT24G |D7 |G |x Z');
    const progB = obfuscateIrealProgression('[*AT24F |C7 |F |x Z');
    const body1 = [originalMar.meta.title, 'Clara Nunes', '', 'Samba', 'G', '', progA, '', '190', '0'].join('=');
    const body2 = [originalRascunho.meta.title, 'Autor Novo', '', 'Samba', 'F', '', progB, '', '180', '0'].join('=');
    const batchUrl = `irealb://${encodeURIComponent(`${body1}===${body2}===Setlist Repetida`)}`;

    act(() => {
      useCifraStore.getState().importCifraBundle(batchUrl);
    });

    const modal = screen.getByRole('dialog', { name: 'Resolver música repetida na importação' });
    expect(modal.textContent).toContain('1 de 2');
    const applyAllCheckbox = within(modal).getByRole('checkbox', { name: 'Aplicar em todos' });
    fireEvent.click(applyAllCheckbox);
    fireEvent.click(within(modal).getByRole('button', { name: /Manter os 2/i }));

    // Modal closed & both songs now have "Versão 1" and "Versão 2"!
    expect(screen.queryByRole('dialog', { name: 'Resolver música repetida na importação' })).toBeNull();
    const marVersions = useCifraStore
      .getState()
      .songs.filter((s) => s.meta.title === originalMar.meta.title);
    expect(marVersions).toHaveLength(2);
    expect(marVersions[0].meta.version).toBe('Versão 1');
    expect(marVersions[1].meta.version).toBe('Versão 2');

    // Version name appears in Inspector & can be edited, and renders on the SVG sheet alongside composer/arranger!
    act(() => {
      useCifraStore.getState().selectSong(marVersions[1].id, null);
    });
    const versionInput = screen.getByLabelText('Versão da música') as HTMLInputElement;
    expect(versionInput.value).toBe('Versão 2');
    fireEvent.change(versionInput, { target: { value: 'Ao Vivo' } });
    expect(useCifraStore.getState().getActiveSong().meta.version).toBe('Ao Vivo');
    const svgTexts = Array.from(container.querySelectorAll('svg text')).map((el) => el.textContent);
    expect(svgTexts).toContain('Ao Vivo');

    // Independent audio per version
    act(() => {
      useCifraStore.getState().setAudioConfig(
        { sourceType: 'youtube', url: 'https://youtu.be/abc12345678', videoId: 'abc12345678' },
        undefined,
        marVersions[1].id,
      );
    });
    expect(useCifraStore.getState().songs.find((s) => s.id === marVersions[0].id)?.audio).toBeUndefined();
    expect(useCifraStore.getState().songs.find((s) => s.id === marVersions[1].id)?.audio?.videoId).toBe('abc12345678');

    // In "Todas as músicas", both versions appear grouped underneath the song title card!
    const libTabs = screen.getByRole('tablist', { name: 'Visualização da biblioteca' });
    fireEvent.click(within(libTabs).getByRole('tab', { name: /Todas/i }));
    const groupCard = screen.getByTestId('all-song-group-o mar serenou');
    expect(groupCard.textContent).toContain('2 versões');
    expect(within(groupCard).getByTestId(`all-song-version-${marVersions[0].id}`)).toBeTruthy();
    expect(within(groupCard).getByTestId(`all-song-version-${marVersions[1].id}`)).toBeTruthy();

    // In "Setlists", right-clicking the song card lets the user switch which version is in that setlist!
    fireEvent.click(within(libTabs).getByRole('tab', { name: /Setlists/i }));
    const setlistCard = screen.getByTestId(`setlist-song-card-setlist_1-${marVersions[0].id}`);
    fireEvent.contextMenu(setlistCard, { clientX: 120, clientY: 160 });
    const verMenu = screen.getByRole('menu', { name: /Versões de O Mar Serenou/i });
    fireEvent.click(within(verMenu).getByRole('menuitemradio', { name: /Ao Vivo/i }));

    const sl1After = useCifraStore.getState().setlists.find((sl) => sl.id === 'setlist_1')!;
    expect(sl1After.entries?.[0].songId).toBe(marVersions[1].id);

    // Renaming a version separates it into its own standalone song!
    act(() => {
      useCifraStore.getState().selectSong(marVersions[1].id, null);
      useCifraStore.getState().updateMeta({ title: 'O Mar Serenou (Bônus)' });
    });
    fireEvent.click(within(libTabs).getByRole('tab', { name: /Todas/i }));
    expect(screen.queryByTestId('all-song-group-o mar serenou')).toBeNull();

    // Test "Substituir o antigo" & "Manter o antigo" single conflict resolutions
    const replaceProg = obfuscateIrealProgression('[*AT24E |B7 |E |x Z');
    const replaceBody = [originalMar.meta.title, 'Substituído', '', 'Samba', 'E', '', replaceProg, '', '200', '0'].join('=');
    act(() => {
      useCifraStore.getState().importCifraBundle(`irealb://${encodeURIComponent(replaceBody)}`);
    });
    const modal2 = screen.getByRole('dialog', { name: 'Resolver música repetida na importação' });
    fireEvent.click(within(modal2).getByRole('button', { name: /Substituir o antigo/i }));
    expect(useCifraStore.getState().songs.find((s) => s.id === marVersions[0].id)?.meta.composer).toBe(
      'Substituído',
    );

    const keepProg = obfuscateIrealProgression('[*AT24A |E7 |A |x Z');
    const keepBody = [originalMar.meta.title, 'Ignorado', '', 'Samba', 'A', '', keepProg, '', '150', '0'].join('=');
    act(() => {
      useCifraStore.getState().importCifraBundle(`irealb://${encodeURIComponent(keepBody)}`);
    });
    const modal3 = screen.getByRole('dialog', { name: 'Resolver música repetida na importação' });
    fireEvent.click(within(modal3).getByRole('button', { name: /Manter o antigo/i }));
    expect(useCifraStore.getState().songs.find((s) => s.id === marVersions[0].id)?.meta.composer).toBe(
      'Substituído',
    );
  });

  it('opens Google OAuth setup modal when unconfigured, shows connected sync status menu, and keeps local songs on logout', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }));
    const credsSpy = vi.spyOn(googleConfig, 'getGoogleOAuthCredentials').mockReturnValue({
      platform: 'web',
      clientId: '',
      configured: false,
    });
    localStorage.clear();
    useGoogleSyncStore.setState({
      session: null,
      status: 'disconnected',
      lastSyncedAt: null,
      rootFolderId: null,
      pendingChanges: 0,
      error: null,
      progress: null,
      lastConflicts: [],
      setupModalOpen: false,
    });

    render(<App />);

    // Clicking "Google Drive" without credentials opens the OAuth setup modal
    fireEvent.click(screen.getByTestId('google-sync-login-btn'));
    const setupDialog = screen.getByRole('dialog', { name: 'Configurar Google OAuth' });
    expect(setupDialog).toBeTruthy();
    fireEvent.click(within(setupDialog).getByLabelText('Fechar configuração Google OAuth'));

    // Simulate connected Google session -> status pill & popover show account info and Meu Drive/Cifra link
    const songCountBefore = useCifraStore.getState().songs.length;
    act(() => {
      useGoogleSyncStore.setState({
        session: {
          accessToken: 'tok_demo',
          refreshToken: 'ref_demo',
          expiresAt: Date.now() + 3_600_000,
          scope: 'openid email profile https://www.googleapis.com/auth/drive.file',
          platform: 'macos',
          clientId: 'client_demo',
          user: { email: 'daniel@gmail.com', name: 'Daniel Zivko' },
        },
        status: 'idle',
        lastSyncedAt: Date.now(),
        rootFolderId: 'folder_cifra_123',
      });
    });

    fireEvent.click(screen.getByTestId('google-sync-status-btn'));
    const menu = screen.getByRole('dialog', { name: 'Menu da conta Google Drive' });
    expect(menu.textContent).toContain('daniel@gmail.com');
    expect(menu.textContent).toContain('Abrir Meu Drive/Cifra');

    // Disconnecting keeps every single local song untouched!
    await act(async () => {
      fireEvent.click(within(menu).getByRole('button', { name: /Desconectar conta/i }));
    });
    expect(useGoogleSyncStore.getState().session).toBeNull();
    expect(useCifraStore.getState().songs.length).toBe(songCountBefore);
    credsSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  it('applies Comp./linha & Largura only to selected measures, supports grouped voltas 1..6, and Alt+1..6 shortcuts', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.setCursor({ measureIndex: 0, slotIndex: 0 });
      st.setSelectionRange({ startMeasure: 1, endMeasure: 2 });
    });

    const initialBarsPerSystem = useCifraStore.getState().getActiveSong().meta.barsPerSystem;
    const initialGlobalWidth = useCifraStore.getState().getActiveSong().meta.measureWidthScale ?? 1.0;

    // 1. Clicking a different Comp./linha while measures 1..2 are selected only changes widthScale on measures 1..2!
    const targetBars = initialBarsPerSystem === 8 ? 4 : 8;
    const aside = screen.getByText('Comp./linha').closest('aside')!;
    const compBtn = within(aside).getByRole('button', { name: String(targetBars) });
    fireEvent.click(compBtn);

    const songAfterComp = useCifraStore.getState().getActiveSong();
    expect(songAfterComp.meta.barsPerSystem).toBe(initialBarsPerSystem);
    expect(songAfterComp.measures[0].widthScale).toBeUndefined();
    expect(songAfterComp.measures[1].widthScale).toBeCloseTo(initialBarsPerSystem / targetBars, 2);
    expect(songAfterComp.measures[2].widthScale).toBeCloseTo(initialBarsPerSystem / targetBars, 2);
    expect(songAfterComp.measures[3].widthScale).toBeUndefined();

    // 2. Adjusting Largura slider while measures 1..2 are selected only changes measures 1..2!
    const widthSlider = within(aside).getByRole('slider', { name: 'Largura horizontal dos compassos' });
    fireEvent.change(widthSlider, { target: { value: '130' } });
    const songAfterSlider = useCifraStore.getState().getActiveSong();
    expect(songAfterSlider.meta.measureWidthScale ?? 1.0).toBe(initialGlobalWidth);
    expect(songAfterSlider.measures[0].widthScale).toBeUndefined();
    expect(songAfterSlider.measures[1].widthScale).toBeCloseTo(1.3, 2);
    expect(songAfterSlider.measures[2].widthScale).toBeCloseTo(1.3, 2);
    expect(songAfterSlider.measures[3].widthScale).toBeUndefined();

    // 3. Multi-toggle grouped voltas 1, 2, 3 and buttons 5 & 6 in Inspector
    act(() => {
      useCifraStore.getState().clearSelection();
      useCifraStore.getState().setCursor({ measureIndex: 0, slotIndex: 0 });
    });
    for (const n of [1, 2, 3, 4, 5, 6]) {
      expect(within(aside).getByRole('button', { name: `Casa ${n}` })).toBeTruthy();
    }
    fireEvent.click(within(aside).getByRole('button', { name: 'Casa 1' }));
    fireEvent.click(within(aside).getByRole('button', { name: 'Casa 2' }));
    fireEvent.click(within(aside).getByRole('button', { name: 'Casa 3' }));
    expect(useCifraStore.getState().getActiveSong().measures[0].voltas).toEqual([1, 2, 3]);

    // 4. Keyboard shortcuts Alt+5 and Alt+6 on measure 1
    act(() => {
      useCifraStore.getState().setCursor({ measureIndex: 1, slotIndex: 0 });
    });
    fireEvent.keyDown(window, { key: '5', code: 'Digit5', altKey: true });
    fireEvent.keyDown(window, { key: '6', code: 'Digit6', altKey: true });
    expect(useCifraStore.getState().getActiveSong().measures[1].voltas).toEqual([5, 6]);
  });

  it('preserves sheet scroll position when committing inline text edit by clicking a measure', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.setCursor({ measureIndex: 0, slotIndex: 0 });
    });

    const main = document.querySelector('main') as HTMLElement;
    expect(main).toBeTruthy();
    main.scrollTop = 420;
    main.scrollLeft = 24;

    // Open inline text edit and type some text
    act(() => {
      useCifraStore.getState().startInlineTextEdit(0);
    });
    const inlineInput = screen.getByPlaceholderText('Texto na pauta...') as HTMLInputElement;
    fireEvent.change(inlineInput, { target: { value: 'Refrão' } });
    inlineInput.focus();

    // Simulate a WebKit/browser scroll jump during blur
    const origBlur = inlineInput.blur.bind(inlineInput);
    inlineInput.blur = () => {
      main.scrollTop = 0;
      origBlur();
    };

    // Click on a measure slot to conclude editing
    const slotRects = document.querySelectorAll('svg rect.cursor-text');
    expect(slotRects.length).toBeGreaterThan(1);
    fireEvent.pointerDown(slotRects[1], { button: 0, clientX: 100, clientY: 200 });

    expect(useCifraStore.getState().inlineTextEdit).toBeNull();
    expect(main.scrollTop).toBe(420);
    expect(main.scrollLeft).toBe(24);
    expect(useCifraStore.getState().getActiveSong().measures[0].annotations.some((a) => a.text === 'Refrão')).toBe(
      true,
    );
  });

  it('inserts a measure AFTER the selected measure via Toolbar button and Ctrl+Shift+= and transfers manual line break', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSong('setlist_1', 'Inserir UI', 'Bossa Nova');
      st.setSlotText(0, 0, 'Cmaj7', false);
      st.setSlotText(1, 0, 'Dm7', false);
      st.toggleLineBreakAfter(0);
      st.setCursor({ measureIndex: 0, slotIndex: 0 });
    });

    // Toolbar primary button inserts after measure 0 and moves manual lineBreakAfter to measure 1
    fireEvent.click(screen.getByLabelText('Inserir compasso'));
    let song = useCifraStore.getState().getActiveSong();
    expect(song.measures[0].slots[0].rawText).toBe('Cmaj7');
    expect(song.measures[0].lineBreakAfter).toBeUndefined();
    expect(song.measures[1].slots[0].rawText).toBe('');
    expect(song.measures[1].lineBreakAfter).toBe(true);
    expect(song.measures[2].slots[0].rawText).toBe('Dm7');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 1, slotIndex: 0 });

    // Ctrl+Shift+= inserts after measure 1 and transfers the line break to measure 2
    fireEvent.keyDown(window, { key: '+', code: 'Equal', ctrlKey: true, shiftKey: true });
    song = useCifraStore.getState().getActiveSong();
    expect(song.measures[1].lineBreakAfter).toBeUndefined();
    expect(song.measures[2].slots[0].rawText).toBe('');
    expect(song.measures[2].lineBreakAfter).toBe(true);
    expect(song.measures[3].slots[0].rawText).toBe('Dm7');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 2, slotIndex: 0 });
  });

  it('returns clear fallback error without calling /api/yt-cache/download on native Capacitor platforms', async () => {
    resetYtCacheManagerForTests();
    const nativeSpy = vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    try {
      expect(isYouTubeMp3DownloadSupported()).toBe(false);
      const res = await ensureYouTubeMp3Cached('dQw4w9WgXcQ');
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/Android\/iOS/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      nativeSpy.mockRestore();
      fetchSpy.mockRestore();
      resetYtCacheManagerForTests();
    }
  });

  it('supports touch-friendly setlist actions: menu rename, long-press song move up/down, and Pointer Events drag reorder', () => {
    vi.useFakeTimers();
    try {
      render(<App />);
      act(() => {
        const st = useCifraStore.getState();
        if (st.focusMode) st.toggleFocusMode();
        st.addSong('setlist_1', 'Segunda Touch', 'Samba');
        st.addSong('setlist_1', 'Terceira Touch', 'Samba');
      });

      const slBefore = useCifraStore.getState().setlists.find((s) => s.id === 'setlist_1')!;
      const [id0, id1, id2, ...restIds] = slBefore.entries!.map((e) => e.songId);

      // 1. Open Setlist action menu via ⋯ button -> rename setlist
      fireEvent.click(screen.getByTestId('setlist-menu-btn-setlist_1'));
      const slMenu = screen.getByRole('menu', { name: /Opções da setlist/i });
      fireEvent.click(within(slMenu).getByRole('menuitem', { name: /Renomear setlist/i }));
      const renameInput = screen.getByLabelText(/Renomear setlist/i) as HTMLInputElement;
      fireEvent.change(renameInput, { target: { value: 'Show no Palco' } });
      fireEvent.keyDown(renameInput, { key: 'Enter' });
      expect(
        useCifraStore.getState().setlists.find((s) => s.id === 'setlist_1')?.name,
      ).toBe('Show no Palco');

      // 2. Long-press setlist song card 0 -> opens Song Action Menu -> Mover para baixo
      const card0 = screen.getByTestId(`setlist-song-card-setlist_1-${id0}`);
      fireEvent.pointerDown(card0, { pointerType: 'touch', clientX: 80, clientY: 140 });
      act(() => {
        vi.advanceTimersByTime(460);
      });
      const songMenu = screen.getByRole('menu', { name: /Ações para .* na setlist Show no Palco/i });
      fireEvent.click(within(songMenu).getByRole('menuitem', { name: /Mover para baixo/i }));
      expect(
        useCifraStore.getState().setlists.find((s) => s.id === 'setlist_1')!.entries!.map((e) => e.songId),
      ).toEqual([id1, id0, id2, ...restIds]);

      // 3. Pointer-Events drag handle reorders song 3 (id2, currently index 2) to top of list (above id1 at index 0)
      const card1 = screen.getByTestId(`setlist-song-card-setlist_1-${id1}`);
      const card0Now = screen.getByTestId(`setlist-song-card-setlist_1-${id0}`);
      const card2 = screen.getByTestId(`setlist-song-card-setlist_1-${id2}`);
      card1.getBoundingClientRect = () =>
        ({ top: 100, bottom: 140, height: 40, left: 0, right: 200, width: 200, x: 0, y: 100, toJSON: () => {} }) as DOMRect;
      card0Now.getBoundingClientRect = () =>
        ({ top: 140, bottom: 180, height: 40, left: 0, right: 200, width: 200, x: 0, y: 140, toJSON: () => {} }) as DOMRect;
      card2.getBoundingClientRect = () =>
        ({ top: 180, bottom: 220, height: 40, left: 0, right: 200, width: 200, x: 0, y: 180, toJSON: () => {} }) as DOMRect;

      const dragHandle2 = screen.getByTestId(`setlist-song-drag-setlist_1-${id2}`);
      fireEvent.pointerDown(dragHandle2, { pointerId: 7, pointerType: 'touch', clientX: 20, clientY: 200 });
      fireEvent.pointerMove(dragHandle2, { pointerId: 7, pointerType: 'touch', clientX: 20, clientY: 108 });
      fireEvent.pointerUp(dragHandle2, { pointerId: 7, pointerType: 'touch', clientX: 20, clientY: 108 });

      expect(
        useCifraStore.getState().setlists.find((s) => s.id === 'setlist_1')!.entries!.map((e) => e.songId),
      ).toEqual([id2, id1, id0, ...restIds]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders a fullscreen giant TAP overlay with Play/Pause, Desfazer, and Parar during beat sync recording on mobile/touch', () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('max-width: 767px') || query.includes('pointer: coarse'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    let mockTimeMs = 1000;
    const timeSpy = vi
      .spyOn(CifraAudioController.prototype, 'getCurrentTimeMs')
      .mockImplementation(() => mockTimeMs);

    try {
      render(<App />);
      act(() => {
        const st = useCifraStore.getState();
        if (st.focusMode) st.toggleFocusMode();
        st.setSyncMode('recording');
      });

      const overlay = screen.getByTestId('touch-tap-overlay');
      expect(overlay.getAttribute('data-fullscreen-tap')).toBe('true');
      expect(screen.getByTestId('touch-tap-play-pause-btn')).toBeTruthy();

      const tapBtn = screen.getByTestId('touch-tap-btn');
      mockTimeMs = 1000;
      fireEvent.pointerDown(tapBtn);
      expect(tapBtn.getAttribute('data-pulsing')).toBe('true');

      mockTimeMs = 1500;
      fireEvent.pointerDown(tapBtn);

      // recordSyncTapNow applies 35ms human tap latency compensation
      expect(useCifraStore.getState().getActiveSong().audio?.syncMap?.timestampsMs).toEqual([965, 1465]);

      // Desfazer removes the last recorded tap
      fireEvent.click(screen.getByTestId('touch-tap-undo-btn'));
      expect(useCifraStore.getState().getActiveSong().audio?.syncMap?.timestampsMs).toEqual([965]);

      // Parar exits recording mode cleanly
      fireEvent.click(screen.getByTestId('touch-tap-stop-btn'));
      expect(useCifraStore.getState().syncMode).not.toBe('recording');
      expect(screen.queryByTestId('touch-tap-overlay')).toBeNull();
    } finally {
      timeSpy.mockRestore();
      window.matchMedia = origMatchMedia;
    }
  });

  it('opens Settings modal with opt-in Drive audio sync (OFF by default) and asks Keep vs Delete when disabling', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      // Attach a Drive audio ref & simulate signed-in Drive session
      st.setAudioConfig({
        sourceType: 'local',
        url: 'base.mp3',
        localFileName: 'base.mp3',
        driveAudioFileId: 'drv_file_99',
        driveAudioFileName: 'local__abc.mp3',
        driveAudioSizeBytes: 1_048_576,
      });
      useGoogleSyncStore.setState({
        session: {
          accessToken: 'tok_demo',
          refreshToken: 'ref_demo',
          expiresAt: Date.now() + 3_600_000,
          scope: 'openid email profile https://www.googleapis.com/auth/drive.file',
          platform: 'macos',
          clientId: 'client_demo',
          user: { email: 'daniel@gmail.com', name: 'Daniel Zivko' },
        },
        status: 'idle',
        audioUsage: { fileCount: 1, totalBytes: 1_048_576 },
      });
    });

    // Default must be OFF
    expect(useSettingsStore.getState().syncAudioWithDrive).toBe(false);

    fireEvent.click(screen.getByTestId('toolbar-settings-btn'));
    const modal = screen.getByTestId('settings-modal');
    const toggle = within(modal).getByTestId('settings-sync-audio-toggle');
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    // Toggle ON (without actually calling network since we reset immediately)
    act(() => {
      useSettingsStore.getState().setSyncAudioWithDrive(true);
    });
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    // Clicking toggle OFF prompts "Manter no Drive" vs "Apagar do Drive"
    fireEvent.click(toggle);
    const confirmBox = within(modal).getByTestId('settings-disable-audio-confirm');
    expect(confirmBox).toBeTruthy();

    fireEvent.click(within(confirmBox).getByTestId('settings-keep-drive-audio-btn'));
    expect(useSettingsStore.getState().syncAudioWithDrive).toBe(false);
    expect(within(modal).queryByTestId('settings-disable-audio-confirm')).toBeNull();
  });

  it('filters "Todas as músicas" by artist/style and sorts by alpha, BPM (missing last), lastViewed (without mutating updatedAt), and lastEdited', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSong(null, 'Águas de Março', 'Bossa Nova');
      st.updateMeta({ composer: 'Tom Jobim', genre: 'Bossa Nova', bpm: 138 });
      st.addSong(null, 'Garota Sem BPM', 'Bossa Nova');
      st.updateMeta({ composer: 'Tom Jobim', genre: 'Bossa Nova', bpm: undefined });
      st.addSong(null, 'Asa Branca', 'Baião');
      st.updateMeta({ composer: 'Luiz Gonzaga', genre: 'Baião', bpm: 92 });
    });

    // Switch to "Todas as músicas"
    const libTabs = screen.getByRole('tablist', { name: 'Visualização da biblioteca' });
    fireEvent.click(within(libTabs).getByRole('tab', { name: /Todas/i }));

    const filterBar = screen.getByTestId('all-songs-filter-bar');
    const sidebar = filterBar.closest('aside')!;
    expect(filterBar).toBeTruthy();

    // Artist & Style filters start collapsed inside the unified "Filtros" menu
    expect(within(filterBar).queryByRole('button', { name: 'Filtrar por artista' })).toBeNull();
    expect(within(filterBar).queryByRole('button', { name: 'Filtrar por estilo' })).toBeNull();
    fireEvent.click(within(filterBar).getByTestId('all-songs-more-filters-btn'));

    // Filter by artist = Tom Jobim
    fireEvent.click(within(filterBar).getByRole('button', { name: 'Filtrar por artista' }));
    fireEvent.click(screen.getByRole('option', { name: 'Tom Jobim' }));
    expect(within(sidebar).getByText('Águas de Março')).toBeTruthy();
    expect(within(sidebar).getByText('Garota Sem BPM')).toBeTruthy();
    expect(within(sidebar).queryByText('Asa Branca')).toBeNull();

    // Clear filters -> Asa Branca returns
    fireEvent.click(screen.getByTestId('all-songs-clear-filters-btn'));
    expect(within(sidebar).getByText('Asa Branca')).toBeTruthy();

    // Filter by style = Baião
    fireEvent.click(within(filterBar).getByRole('button', { name: 'Filtrar por estilo' }));
    fireEvent.click(screen.getByRole('option', { name: 'Baião' }));
    expect(within(sidebar).getByText('Asa Branca')).toBeTruthy();
    expect(within(sidebar).queryByText('Águas de Março')).toBeNull();
    fireEvent.click(screen.getByTestId('all-songs-clear-filters-btn'));

    // Sort by BPM -> Asa Branca (92) before Águas de Março (138), and Garota Sem BPM sinks to the bottom!
    fireEvent.click(within(filterBar).getByRole('button', { name: 'Ordenar todas as músicas' }));
    fireEvent.click(screen.getByRole('option', { name: 'BPM' }));
    const asaEl = within(sidebar).getByText('Asa Branca');
    const aguasEl = within(sidebar).getByText('Águas de Março');
    const semBpmEl = within(sidebar).getByText('Garota Sem BPM');
    expect(asaEl.compareDocumentPosition(aguasEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(aguasEl.compareDocumentPosition(semBpmEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Invert BPM direction (desc) -> Águas de Março (138) before Asa Branca (92), Garota Sem BPM STILL at bottom!
    fireEvent.click(screen.getByTestId('all-songs-sort-dir-btn'));
    expect(
      within(sidebar)
        .getByText('Águas de Março')
        .compareDocumentPosition(within(sidebar).getByText('Asa Branca')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(sidebar)
        .getByText('Asa Branca')
        .compareDocumentPosition(within(sidebar).getByText('Garota Sem BPM')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Opening a song records lastViewed locally WITHOUT altering SongDocument.updatedAt!
    const asaSong = useCifraStore.getState().songs.find((s) => s.meta.title === 'Asa Branca')!;
    const origUpdatedAt = asaSong.updatedAt;
    act(() => {
      useCifraStore.getState().selectSong(asaSong.id, null);
    });
    expect(useCifraStore.getState().songs.find((s) => s.id === asaSong.id)?.updatedAt).toBe(origUpdatedAt);
    expect(useSettingsStore.getState().lastViewedBySongId[asaSong.id]).toBeGreaterThan(0);
  });

  it('highlights all form symbols in Visualization Mode with pastel hand-drawn strokes via icon-only Highlighter button without altering song data or Editor Mode', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.toggleMeasureNavMarker(0, 'segno');
      st.toggleMeasureNavMarker(1, 'to-coda');
      st.toggleMeasureNavMarker(2, 'ds-al-coda');
      st.setMeasureVolta(1, 1);
    });

    const measuresSnapshot = JSON.stringify(useCifraStore.getState().getActiveSong().measures);

    // Enter Visualization Mode
    act(() => {
      useCifraStore.getState().toggleFocusMode();
    });

    const hlBtn = screen.getByTestId('stage-form-highlight-btn');
    // Icon-only button: no text label inside
    expect(hlBtn.textContent?.trim()).toBe('');
    expect(screen.queryByTestId('form-highlights-layer')).toBeNull();

    // Open popover and choose Amarelo
    fireEvent.click(hlBtn);
    const popover = screen.getByTestId('stage-form-highlight-popover');
    fireEvent.click(within(popover).getByTestId('form-highlight-opt-yellow'));

    const layer = screen.getByTestId('form-highlights-layer');
    expect(layer.getAttribute('data-color')).toBe('yellow');
    const strokes = within(layer).getAllByTestId('form-highlight-stroke');
    // Should highlight all 3 categories: repeats, nav (Segno/To Coda/D.S.), and voltasAndCounts
    expect(strokes.length).toBeGreaterThanOrEqual(4);
    expect(strokes.some((p) => p.getAttribute('data-category') === 'repeats')).toBe(true);
    expect(strokes.some((p) => p.getAttribute('data-category') === 'nav')).toBe(true);
    expect(strokes.some((p) => p.getAttribute('data-category') === 'voltasAndCounts')).toBe(true);
    for (const path of strokes) {
      expect(path.getAttribute('d')).toContain('C ');
    }

    // Popover stays open so user can toggle individual groups cleanly:
    // Disable "Retornellos" -> only repeats disappear while nav & voltasAndCounts remain
    fireEvent.click(within(popover).getByTestId('form-highlight-group-repeats'));
    const afterNoRepeats = within(screen.getByTestId('form-highlights-layer')).getAllByTestId(
      'form-highlight-stroke',
    );
    expect(afterNoRepeats.some((p) => p.getAttribute('data-category') === 'repeats')).toBe(false);
    expect(afterNoRepeats.some((p) => p.getAttribute('data-category') === 'nav')).toBe(true);
    expect(afterNoRepeats.some((p) => p.getAttribute('data-category') === 'voltasAndCounts')).toBe(true);

    // Disable "Casas e repetições" -> only nav (Segno/Coda/D.S.) remains
    fireEvent.click(within(popover).getByTestId('form-highlight-group-voltasAndCounts'));
    const onlyNav = within(screen.getByTestId('form-highlights-layer')).getAllByTestId(
      'form-highlight-stroke',
    );
    expect(onlyNav.every((p) => p.getAttribute('data-category') === 'nav')).toBe(true);

    // Disable "Segno e Coda" too -> highlighter layer disappears cleanly
    fireEvent.click(within(popover).getByTestId('form-highlight-group-nav'));
    expect(screen.queryByTestId('form-highlights-layer')).toBeNull();

    // Re-enable Segno e Coda so yellow stays active for Editor/Stage transition test
    fireEvent.click(within(popover).getByTestId('form-highlight-group-nav'));
    expect(screen.getByTestId('form-highlights-layer')).toBeTruthy();

    // Song data is 100% unchanged!
    expect(JSON.stringify(useCifraStore.getState().getActiveSong().measures)).toBe(measuresSnapshot);

    // Returning to Editor Mode hides the highlighter layer completely!
    act(() => {
      useCifraStore.getState().toggleFocusMode();
    });
    expect(screen.queryByTestId('form-highlights-layer')).toBeNull();

    // Returning to Visualization Mode restores the persisted color, and "Desligado" removes it
    act(() => {
      useCifraStore.getState().toggleFocusMode();
    });
    expect(screen.getByTestId('form-highlights-layer').getAttribute('data-color')).toBe('yellow');
    fireEvent.click(screen.getByTestId('stage-form-highlight-btn'));
    fireEvent.click(screen.getByTestId('form-highlight-opt-off'));
    expect(screen.queryByTestId('form-highlights-layer')).toBeNull();
  });

  it('allows adding rhythmic figures starting from any beat cell or subdivision inside a measure', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      // Create a 4/4 song with 4 beat slots in measure 0
      st.addSong('setlist_1', 'Ritmo Livre', 'Bossa Nova');
      st.updateMeta({ timeSignature: { beats: 4, beatType: 4 } });
      st.setSlotText(0, 0, 'Cmaj7', false);
      st.setSlotText(0, 1, 'Dm7', false);
      st.setSlotText(0, 2, 'Em7', false);
      st.setSlotText(0, 3, 'G7', false);
      // Put cursor on beat 3 (slotIndex 2) BEFORE opening rhythm editor!
      st.setCursor({ measureIndex: 0, slotIndex: 2 });
    });

    // Open rhythm editor via Ctrl+R -> preserves beat 3 (startBeatOffset = 2) instead of snapping to beat 1!
    fireEvent.keyDown(window, { key: 'r', code: 'KeyR', ctrlKey: true });
    expect(useCifraStore.getState().rhythmEdit?.startBeatOffset).toBe(2);
    expect(screen.getByTestId('rhythm-start-beat-label').textContent).toBe('T.3');
    expect(screen.getByTestId('rhythm-insert-caret-0')).toBeTruthy();

    // Add two eighth notes starting at beat 3 -> stored with startBeatOffset = 2
    fireEvent.click(screen.getByTestId('rhythm-btn-eighth'));
    fireEvent.click(screen.getByTestId('rhythm-btn-eighth'));
    let m0 = useCifraStore.getState().getActiveSong().measures[0];
    expect(m0.rhythmAnnotations).toHaveLength(1);
    expect(m0.rhythmAnnotations![0].startBeatOffset).toBe(2);
    expect(m0.rhythmAnnotations![0].events).toHaveLength(2);

    // Nudge start beat forward by +0.5 via stepper -> moves to T.3.5 (startBeatOffset = 2.5)
    fireEvent.click(screen.getByTestId('rhythm-start-next-btn'));
    expect(screen.getByTestId('rhythm-start-beat-label').textContent).toBe('T.3.5');
    expect(useCifraStore.getState().getActiveSong().measures[0].rhythmAnnotations![0].startBeatOffset).toBe(2.5);

    // Move back to beat 1 via ArrowLeft / retargetRhythmEdit(0, 0) and add a quarter note at beat 1
    act(() => {
      useCifraStore.getState().retargetRhythmEdit(0, 0);
    });
    expect(useCifraStore.getState().rhythmEdit?.rhythmId).toBeNull();
    expect(useCifraStore.getState().rhythmEdit?.startBeatOffset).toBe(0);
    fireEvent.click(screen.getByTestId('rhythm-btn-quarter'));

    m0 = useCifraStore.getState().getActiveSong().measures[0];
    expect(m0.rhythmAnnotations).toHaveLength(2);

    // Verify rendered boxes sit on the same vertical row (non-overlapping) and beat 3.5 is strictly right of beat 1!
    const scene = layoutSongScene(useCifraStore.getState().getActiveSong());
    const rBoxes = scene.pages[0].measureBoxes[0].rhythmBoxes ?? [];
    expect(rBoxes).toHaveLength(2);
    const beat1Box = rBoxes.find((b) => b.rhythmId === m0.rhythmAnnotations![1].id)!;
    const beat35Box = rBoxes.find((b) => b.rhythmId === m0.rhythmAnnotations![0].id)!;
    expect(beat35Box.x).toBeGreaterThan(beat1Box.x + 15);
    expect(beat35Box.y).toBeCloseTo(beat1Box.y, 1);

    // Adding a figure that overflows from beat 3.5 (2.5 + 1.0 + 1.0 = 4.5 > 4) auto-flows to measure 1 beat 1!
    act(() => {
      useCifraStore.getState().startRhythmEdit(0, m0.rhythmAnnotations![0].id);
    });
    fireEvent.click(screen.getByTestId('rhythm-btn-quarter'));
    const songAfterOverflow = useCifraStore.getState().getActiveSong();
    expect(songAfterOverflow.measures[1].rhythmAnnotations).toHaveLength(1);
    expect(songAfterOverflow.measures[1].rhythmAnnotations![0].startBeatOffset).toBeUndefined();
    expect(useCifraStore.getState().rhythmEdit?.measureIndex).toBe(1);
    expect(useCifraStore.getState().rhythmEdit?.startBeatOffset).toBe(0);
  });

  it('allows resizing the left songs sidebar by dragging its right edge in both Editor Mode and Visualization Mode', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
    });

    // 1. Editor Mode: drag right edge +90px -> width expands from 240px to 330px
    const editorHandle = screen.getByTestId('sidebar-resize-handle');
    const editorSidebar = screen.getByTestId('sidebar-panel');
    expect(editorSidebar.style.getPropertyValue('--sidebar-width')).toBe('240px');

    fireEvent.pointerDown(editorHandle, { button: 0, clientX: 240 });
    fireEvent.pointerMove(window, { clientX: 330 });
    fireEvent.pointerUp(window);

    expect(useSettingsStore.getState().sidebarWidth).toBe(330);
    expect(editorSidebar.style.getPropertyValue('--sidebar-width')).toBe('330px');

    // 2. Visualization Mode: width persists and dragging left shrinks smoothly
    act(() => {
      useCifraStore.getState().toggleFocusMode();
    });
    const stageHandle = screen.getByTestId('sidebar-resize-handle');
    const stageSidebar = screen.getByTestId('sidebar-panel');
    expect(stageSidebar.style.getPropertyValue('--sidebar-width')).toBe('330px');

    fireEvent.pointerDown(stageHandle, { button: 0, clientX: 330 });
    fireEvent.pointerMove(window, { clientX: 210 });
    fireEvent.pointerUp(window);

    expect(useSettingsStore.getState().sidebarWidth).toBe(210);
    expect(stageSidebar.style.getPropertyValue('--sidebar-width')).toBe('210px');

    // 3. Double-clicking resets cleanly to default 240px
    fireEvent.doubleClick(stageHandle);
    expect(useSettingsStore.getState().sidebarWidth).toBe(240);
  });

  it('supports occasional musical staves (ossia) via Toolbar, StaffDock virtual piano, MuseScore keyboard shortcuts, polyphony, and measure overflow', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.setCursor({ measureIndex: 0, slotIndex: 0 });
    });

    // 1. Ensure 4/4 time signature for predictable capacity math, then open Modo Pauta
    act(() => {
      useCifraStore.getState().updateMeta({ timeSignature: { beats: 4, beatType: 4 } });
    });
    fireEvent.click(screen.getByTestId('staff-toolbar-btn'));
    expect(screen.getByTestId('staff-dock')).toBeTruthy();
    expect(screen.getByTestId('ossia-hit-0')).toBeTruthy();
    expect(screen.getByTestId('ossia-insertion-caret')).toBeTruthy();
    // Virtual piano is collapsed/hidden by default and expands via toggle button
    expect(screen.queryByTestId('staff-virtual-piano')).toBeNull();
    fireEvent.click(screen.getByTestId('staff-piano-toggle-btn'));
    expect(screen.getByTestId('staff-virtual-piano')).toBeTruthy();

    // 2. Select eighth notes (key '4'), enter E, stack G via Shift+G (stays at append caret!),
    // then immediately enter a quarter rest ('3', 'r') + virtual piano click (C5)
    fireEvent.keyDown(window, { key: '4', code: 'Digit4' });
    fireEvent.keyDown(window, { key: 'e', code: 'KeyE' });
    fireEvent.keyDown(window, { key: 'G', code: 'KeyG', shiftKey: true });
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    fireEvent.keyDown(window, { key: 'r', code: 'KeyR' });
    fireEvent.click(screen.getByTestId('piano-key-C5'));

    const m0Ossia = useCifraStore.getState().getActiveSong().measures[0].ossia!;
    expect(m0Ossia.events.length).toBe(3);
    expect(m0Ossia.events[0].duration).toBe('eighth');
    expect(m0Ossia.events[0].pitches.map((p) => p.step)).toEqual(['E', 'G']);
    expect(m0Ossia.events[1].isRest).toBe(true);
    expect(m0Ossia.events[2].pitches[0]).toEqual({ step: 'C', alter: 0, octave: 5 });

    // 3. Switch clef to Bass and key signature to custom Bb
    fireEvent.click(screen.getByTestId('staff-clef-bass'));
    expect(useCifraStore.getState().getActiveSong().measures[0].ossia?.clef).toBe('bass');
    fireEvent.click(screen.getByTestId('staff-keysig-custom'));
    fireEvent.change(screen.getByTestId('staff-keysig-custom-select'), { target: { value: 'Bb' } });
    expect(useCifraStore.getState().getActiveSong().measures[0].ossia?.customKey).toBe('Bb');

    // 4. Fill remaining capacity with half notes so the next note flows automatically into measure 1!
    fireEvent.keyDown(window, { key: '2', code: 'Digit2' });
    fireEvent.keyDown(window, { key: 'd', code: 'KeyD' }); // fills bar 0 (0.5 + 1 + 1 + 2 = 4.5 -> flows to bar 1!)
    expect(useCifraStore.getState().staffEdit?.measureIndex).toBe(1);
    expect(useCifraStore.getState().getActiveSong().measures[1].ossia?.events.length).toBe(1);

    // 5. Pressing Esc cleanly exits Modo Pauta and hides StaffDock while keeping the staves rendered
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(useCifraStore.getState().staffEdit).toBeNull();
    expect(screen.queryByTestId('staff-dock')).toBeNull();
    expect(screen.getByTestId('ossia-hit-0')).toBeTruthy();
    expect(screen.getByTestId('ossia-hit-1')).toBeTruthy();
  });

  it('supports multi-note and multi-measure selection in Modo Pauta with scoped octave shift, batch rest conversion, and batch deletion', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.updateMeta({ timeSignature: { beats: 4, beatType: 4 } });
      st.setCursor({ measureIndex: 0, slotIndex: 0 });
    });

    // Open Modo Pauta and enter 4 quarter notes in bar 0 (C4, D4, E4, F4) + 2 notes in bar 1 (G4, A4)
    fireEvent.click(screen.getByTestId('staff-toolbar-btn'));
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    for (const [k, c] of [
      ['c', 'KeyC'],
      ['d', 'KeyD'],
      ['e', 'KeyE'],
      ['f', 'KeyF'],
      ['g', 'KeyG'],
      ['a', 'KeyA'],
    ]) {
      fireEvent.keyDown(window, { key: k, code: c });
    }

    const beforeM0Octs = useCifraStore.getState().getActiveSong().measures[0].ossia!.events.map((e) => e.pitches[0].octave);
    const beforeM1Octs = useCifraStore.getState().getActiveSong().measures[1].ossia!.events.map((e) => e.pitches[0].octave);

    // 1. Click event 0 in bar 0, then Shift+Click event 1 in bar 0 -> selects ONLY notes 0..1!
    fireEvent.pointerDown(screen.getByTestId('ossia-event-0-0'), { button: 0 });
    fireEvent.pointerDown(screen.getByTestId('ossia-event-0-1'), { button: 0, shiftKey: true });
    expect(screen.getByTestId('staff-selection-badge').textContent).toContain('2 notas');

    // Click "+8ª" -> MUST shift ONLY selected notes 0 and 1, NOT notes 2, 3, or bar 1!
    fireEvent.click(screen.getByTestId('staff-transpose-oct-up'));
    const afterOctM0 = useCifraStore.getState().getActiveSong().measures[0].ossia!.events.map((e) => e.pitches[0].octave);
    const afterOctM1 = useCifraStore.getState().getActiveSong().measures[1].ossia!.events.map((e) => e.pitches[0].octave);
    expect(afterOctM0).toEqual([beforeM0Octs[0] + 1, beforeM0Octs[1] + 1, beforeM0Octs[2], beforeM0Octs[3]]);
    expect(afterOctM1).toEqual(beforeM1Octs);

    // 2. Transform selected 2 notes into rests in one click!
    fireEvent.click(screen.getByTestId('staff-rest-btn'));
    const m0AfterRest = useCifraStore.getState().getActiveSong().measures[0].ossia!.events;
    expect(m0AfterRest[0].isRest).toBe(true);
    expect(m0AfterRest[1].isRest).toBe(true);
    expect(m0AfterRest[2].isRest).toBeFalsy();

    // 3. Delete selected 2 events with Backspace -> bar 0 now has 2 remaining notes!
    fireEvent.keyDown(window, { key: 'Backspace', code: 'Backspace' });
    expect(useCifraStore.getState().getActiveSong().measures[0].ossia!.events.length).toBe(2);

    // 4. Select multiple whole ossia measures via Cmd/Ctrl+A -> "2 comp. sel." -> Delete removes both staves!
    fireEvent.keyDown(window, { key: 'a', code: 'KeyA', metaKey: true });
    expect(screen.getByTestId('staff-selection-badge').textContent).toContain('2 comp.');
    fireEvent.click(screen.getByTestId('staff-delete-bar-btn'));
    expect(useCifraStore.getState().getActiveSong().measures[0].ossia).toBeUndefined();
    expect(useCifraStore.getState().getActiveSong().measures[1].ossia).toBeUndefined();
  });

  it('does NOT auto-download Drive MP3 when opening a song on Android unless Play is pressed or auto-download setting is enabled', async () => {
    const origIsNative = Capacitor.isNativePlatform;
    const origDownloadOnDemand = useGoogleSyncStore.getState().downloadDriveAudioOnDemand;
    const origSession = useGoogleSyncStore.getState().session;
    const downloadedIds: string[] = [];

    Capacitor.isNativePlatform = () => true;
    const downloadSpy = vi.fn(async (song: { id: string; audio?: { localFileName?: string } }) => {
      downloadedIds.push(song.id);
      return new File([new Uint8Array([1, 2, 3, 4])], song.audio?.localFileName || 'audio.mp3', {
        type: 'audio/mpeg',
      });
    });

    try {
      render(<App />);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });

      act(() => {
        useGoogleSyncStore.setState({
          session: {
            accessToken: 'tok_android',
            expiresAt: Date.now() + 3_600_000,
            scope: 'https://www.googleapis.com/auth/drive.file',
            platform: 'android',
            clientId: 'test_client_id',
            user: { email: 'musico@gmail.com', name: 'Músico' },
          },
          downloadDriveAudioOnDemand: downloadSpy as unknown as typeof origDownloadOnDemand,
        });
      });

      // Add 2 songs backed by Google Drive audio and enter Stage/Visualization Mode on Song A
      let songAId = '';
      let songBId = '';
      await act(async () => {
        const st = useCifraStore.getState();
        const slId = st.activeSetlistId ?? st.setlists[0]?.id ?? null;
        st.addSong(slId, 'Drive Música A', 'Samba');
        st.addSong(slId, 'Drive Música B', 'Samba');
        const all = useCifraStore.getState().songs;
        songAId = all.find((s) => s.meta.title === 'Drive Música A')!.id;
        songBId = all.find((s) => s.meta.title === 'Drive Música B')!.id;

        useCifraStore.setState({
          songs: all.map((s) => {
            if (s.id === songAId) {
              return {
                ...s,
                audio: {
                  sourceType: 'youtube',
                  url: 'https://youtu.be/dQw4w9WgXcQ',
                  videoId: 'dQw4w9WgXcQ',
                  driveAudioFileId: 'drv_a',
                  driveAudioFileName: 'yt__dQw4w9WgXcQ.mp3',
                },
              };
            }
            if (s.id === songBId) {
              return {
                ...s,
                audio: {
                  sourceType: 'local',
                  url: 'b.mp3',
                  localFileName: 'b.mp3',
                  driveAudioFileId: 'drv_b',
                  driveAudioFileName: 'local__b.mp3',
                },
              };
            }
            return s;
          }),
          activeSongId: songAId,
          focusMode: true,
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      // Default setting: autoDownloadDriveAudio is FALSE -> opening Song A MUST NOT download from Drive!
      expect(useSettingsStore.getState().autoDownloadDriveAudio).toBe(false);
      expect(downloadedIds).toEqual([]);
      expect(useCifraStore.getState().audioRuntime.error).toBeNull();

      // Switch to Song B too -> still ZERO automatic Drive downloads!
      await act(async () => {
        useCifraStore.getState().selectSong(songBId);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(downloadedIds).toEqual([]);

      // Pressing Play in StageMiniPlayer downloads Song B from Drive on demand (exactly once)!
      const miniPlayer = screen.getByTestId('stage-mini-player');
      await act(async () => {
        fireEvent.click(within(miniPlayer).getByRole('button', { name: 'Tocar áudio' }));
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(downloadedIds).toEqual([songBId]);

      // Exit Stage Mode -> Open Settings -> enable auto-download setting
      act(() => {
        useCifraStore.getState().toggleFocusMode();
        useSettingsStore.getState().setSettingsModalOpen(true);
      });
      const autoDownloadToggle = screen.getByTestId('settings-auto-download-drive-audio-toggle');
      expect(autoDownloadToggle.getAttribute('aria-checked')).toBe('false');
      fireEvent.click(autoDownloadToggle);
      expect(useSettingsStore.getState().autoDownloadDriveAudio).toBe(true);

      // Now opening Song A automatically downloads its Drive MP3!
      await act(async () => {
        useCifraStore.getState().selectSong(songAId);
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(downloadedIds).toEqual([songBId, songAId]);
    } finally {
      Capacitor.isNativePlatform = origIsNative;
      useGoogleSyncStore.setState({
        session: origSession,
        downloadDriveAudioOnDemand: origDownloadOnDemand,
      });
    }
  });

  it('duplicates a song from "Todas as músicas" with the exact same title as an independent new version', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSong(null, 'Samba de Duplicar', 'Samba');
      st.setSlotText(0, 0, 'Cmaj7', false);
    });

    const originalSong = useCifraStore
      .getState()
      .songs.find((s) => s.meta.title === 'Samba de Duplicar')!;
    expect(originalSong).toBeTruthy();

    // Switch sidebar tab to "Todas as músicas"
    fireEvent.click(screen.getByRole('tab', { name: /Todas as músicas/i }));

    // Click "Duplicar música" button on the single-song row
    const dupBtn = screen.getByTestId(`all-song-duplicate-btn-${originalSong.id}`);
    fireEvent.click(dupBtn);

    const stateAfterFirstDup = useCifraStore.getState();
    const versionsAfterFirst = stateAfterFirstDup.songs.filter(
      (s) => s.meta.title === 'Samba de Duplicar',
    );
    expect(versionsAfterFirst).toHaveLength(2);

    const duplicated = versionsAfterFirst.find((s) => s.id !== originalSong.id)!;
    expect(duplicated).toBeTruthy();
    expect(duplicated.meta.title).toBe('Samba de Duplicar');
    expect(duplicated.meta.version).toBe('Versão 2');
    expect(duplicated.measures[0].slots[0].rawText).toBe('Cmaj7');
    expect(stateAfterFirstDup.activeSongId).toBe(duplicated.id);

    // Editing the duplicated version does NOT modify the original song
    act(() => {
      useCifraStore.getState().setSlotText(0, 0, 'Dm7', false);
    });
    const origAfterEdit = useCifraStore.getState().songs.find((s) => s.id === originalSong.id)!;
    const dupAfterEdit = useCifraStore.getState().songs.find((s) => s.id === duplicated.id)!;
    expect(origAfterEdit.measures[0].slots[0].rawText).toBe('Cmaj7');
    expect(dupAfterEdit.measures[0].slots[0].rawText).toBe('Dm7');

    // Both versions are grouped together in "Todas as músicas" and the duplicate button also works on grouped sub-items
    const groupCard = screen.getByTestId('all-song-group-samba de duplicar');
    expect(within(groupCard).getByText('2 versões')).toBeTruthy();
    fireEvent.click(within(groupCard).getByTestId(`all-song-duplicate-btn-${duplicated.id}`));

    const versionsAfterSecond = useCifraStore
      .getState()
      .songs.filter((s) => s.meta.title === 'Samba de Duplicar');
    expect(versionsAfterSecond).toHaveLength(3);
    expect(versionsAfterSecond.map((v) => v.meta.version)).toContain('Versão 3');
  });

  it('supports setlist tools: WhatsApp copy ("1. Title [Key]"), duplicate, pin, move up/down, archive/restore, and scoped search', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    try {
      render(<App />);

      act(() => {
        const st = useCifraStore.getState();
        if (st.focusMode) st.toggleFocusMode();
        st.addSetlist('Show Domingo');
        const domId = useCifraStore
          .getState()
          .setlists.find((s) => s.name === 'Show Domingo')!.id;
        st.addSong(domId, 'Verdade', 'Samba');
        const verdadeId = useCifraStore.getState().activeSongId;
        st.setPlaylistEntryKey(domId, verdadeId, 'D');
        st.addSong(domId, 'Coisa de Pele', 'Samba');
        st.updateMeta({ key: 'F' });
      });

      const domSl = useCifraStore
        .getState()
        .setlists.find((s) => s.name === 'Show Domingo')!;

      // Copy WhatsApp text via setlist menu -> "1. Verdade [D]\n2. Coisa de Pele [F]"
      fireEvent.click(screen.getByTestId(`setlist-menu-btn-${domSl.id}`));
      fireEvent.click(screen.getByTestId('setlist-copy-whatsapp-btn'));
      expect(writeTextMock).toHaveBeenCalledTimes(1);
      const copiedText = writeTextMock.mock.calls[0][0] as string;
      expect(copiedText).toContain('Show Domingo');
      expect(copiedText).toContain('1. Verdade [D]');
      expect(copiedText).toContain('2. Coisa de Pele [F]');

      // Duplicate setlist -> preserves entries & targetKey
      fireEvent.click(screen.getByTestId(`setlist-menu-btn-${domSl.id}`));
      fireEvent.click(screen.getByTestId('setlist-duplicate-btn'));
      const dupSl = useCifraStore
        .getState()
        .setlists.find((s) => s.name === 'Show Domingo (cópia)')!;
      expect(dupSl).toBeTruthy();
      expect(dupSl.entries?.length).toBe(2);
      expect(dupSl.entries?.[0].targetKey).toBe('D');

      // Pin "Show Domingo" -> pinned icon appears in pinned group
      fireEvent.click(screen.getByTestId(`setlist-menu-btn-${domSl.id}`));
      fireEvent.click(screen.getByTestId('setlist-pin-btn'));
      expect(screen.getByTestId(`setlist-pinned-icon-${domSl.id}`)).toBeTruthy();

      // Reorder active setlist via menu (Show Domingo was created at top & pinned, so its copy starts at index 0 of active: move down then back up!)
      const activeBeforeMove = useCifraStore
        .getState()
        .setlists.filter((s) => !s.pinned && !s.archived)
        .sort((a, b) => a.order - b.order);
      expect(activeBeforeMove[0].id).toBe(dupSl.id);
      const neighborBelowId = activeBeforeMove[1]!.id;

      fireEvent.click(screen.getByTestId(`setlist-menu-btn-${dupSl.id}`));
      const moveDownBtn = screen.queryByTestId('setlist-move-down-btn');
      expect(moveDownBtn).toBeTruthy();
      fireEvent.click(moveDownBtn!);
      expect(
        useCifraStore.getState().setlists.find((s) => s.id === dupSl.id)!.order,
      ).toBeGreaterThan(
        useCifraStore.getState().setlists.find((s) => s.id === neighborBelowId)!.order,
      );

      fireEvent.click(screen.getByTestId(`setlist-menu-btn-${dupSl.id}`));
      const moveUpBtn = screen.queryByTestId('setlist-move-up-btn');
      expect(moveUpBtn).toBeTruthy();
      fireEvent.click(moveUpBtn!);
      const reorderedDup = useCifraStore
        .getState()
        .setlists.find((s) => s.id === dupSl.id)!;
      expect(reorderedDup.order).toBeLessThan(
        useCifraStore.getState().setlists.find((s) => s.id === neighborBelowId)!.order,
      );

      // Archive duplicate setlist -> moves into collapsible "Arquivadas (1)" section
      fireEvent.click(screen.getByTestId(`setlist-menu-btn-${dupSl.id}`));
      fireEvent.click(screen.getByTestId('setlist-archive-btn'));
      expect(screen.getByTestId('setlists-archived-section')).toBeTruthy();
      expect(screen.getByText('Arquivadas (1)')).toBeTruthy();

      // Search hides non-matching setlists, and scope toggle restricts to active setlist
      const searchInput = screen.getByPlaceholderText('Buscar...');
      fireEvent.change(searchInput, { target: { value: 'Coisa de Pele' } });
      expect(screen.queryByTestId('setlist-header-setlist_1')).toBeNull();
      expect(screen.getByTestId(`setlist-header-${domSl.id}`)).toBeTruthy();
      fireEvent.change(searchInput, { target: { value: '' } });

      fireEvent.click(screen.getByTestId('setlist-search-scope-toggle'));
      expect(screen.queryByTestId('setlist-header-setlist_1')).toBeNull();
      expect(screen.getByTestId(`setlist-header-${domSl.id}`)).toBeTruthy();
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: origClipboard,
        configurable: true,
      });
    }
  });

  it('supports batch selection mode (+ Ctrl/Cmd+Click) in both Todas as músicas and Setlists', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSetlist('Show Lote A');
      st.addSetlist('Show Lote B');
      st.addSong(null, 'Batch Alpha', 'Samba');
      st.addSong(null, 'Batch Beta', 'Samba');
    });

    const st0 = useCifraStore.getState();
    const slA = st0.setlists.find((s) => s.name === 'Show Lote A')!;
    const slB = st0.setlists.find((s) => s.name === 'Show Lote B')!;
    const songAlpha = st0.songs.find((s) => s.meta.title === 'Batch Alpha')!;
    const songBeta = st0.songs.find((s) => s.meta.title === 'Batch Beta')!;

    // Switch to Todas as músicas -> Ctrl+Click enters selection mode & selects 2 songs
    fireEvent.click(screen.getByRole('tab', { name: /Todas as músicas/i }));
    fireEvent.click(screen.getByTestId(`all-song-card-${songAlpha.id}`), { ctrlKey: true });
    fireEvent.click(screen.getByTestId(`all-song-card-${songBeta.id}`));
    expect(screen.getByTestId('batch-action-bar-all')).toBeTruthy();

    // Add both selected songs to Show Lote A in one batch
    fireEvent.click(screen.getByTestId('batch-add-to-setlist-btn'));
    fireEvent.click(screen.getByTestId(`batch-target-setlist-${slA.id}`));

    const slAAfterAdd = useCifraStore.getState().setlists.find((s) => s.id === slA.id)!;
    expect(slAAfterAdd.entries?.map((e) => e.songId)).toEqual([songAlpha.id, songBeta.id]);

    // Assign a custom key to Batch Alpha inside Show Lote A
    act(() => {
      useCifraStore.getState().setPlaylistEntryKey(slA.id, songAlpha.id, 'Eb');
    });

    // Switch to Setlists tab -> Ctrl+Click both songs in Show Lote A -> Move to Show Lote B preserving targetKey!
    fireEvent.click(screen.getByRole('tab', { name: /Setlists/i }));
    fireEvent.click(screen.getByTestId(`setlist-song-card-${slA.id}-${songAlpha.id}`), {
      metaKey: true,
    });
    fireEvent.click(screen.getByTestId(`setlist-song-card-${slA.id}-${songBeta.id}`));
    expect(screen.getByTestId('batch-action-bar-setlist')).toBeTruthy();

    fireEvent.click(screen.getByTestId('batch-move-to-setlist-btn'));
    fireEvent.click(screen.getByTestId(`batch-target-setlist-${slB.id}`));

    const slAAfterMove = useCifraStore.getState().setlists.find((s) => s.id === slA.id)!;
    const slBAfterMove = useCifraStore.getState().setlists.find((s) => s.id === slB.id)!;
    expect(slAAfterMove.entries).toHaveLength(0);
    expect(slBAfterMove.entries?.map((e) => e.songId)).toEqual([songAlpha.id, songBeta.id]);
    expect(slBAfterMove.entries?.[0].targetKey).toBe('Eb');
  });

  it('filters by Key, Audio/Sync, Orphan, Multi-version, shows card badges, renames versions inline, and merges duplicates safely', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSong(null, 'Órfã Sincronizada', 'Samba');
      st.updateMeta({ key: 'Ab' });
      st.setAudioConfig({
        sourceType: 'youtube',
        url: 'https://youtu.be/abc12345678',
        videoId: 'abc12345678',
        syncMap: {
          mode: 'per-bar',
          anchorUnrolledIndex: 0,
          anchorBeat: 1,
          latencyOffsetMs: 0,
          timestampsMs: [1000, 3000],
        },
      });
      // Create a song with 2 identical versions, putting the 2nd version in setlist_1 with a targetKey
      st.addSong(null, 'Música Duplicada Teste', 'Samba');
      const v1Id = useCifraStore.getState().activeSongId;
      st.setSlotText(0, 0, 'G7', false);
      const v2 = st.duplicateSong(v1Id)!;
      st.addSongToSetlist('setlist_1', v2.id);
      st.setPlaylistEntryKey('setlist_1', v2.id, 'A');
    });

    const st = useCifraStore.getState();
    const orphanSong = st.songs.find((s) => s.meta.title === 'Órfã Sincronizada')!;
    const dupVersions = st.songs.filter((s) => s.meta.title === 'Música Duplicada Teste');
    const [v1, v2] = dupVersions;

    fireEvent.click(screen.getByRole('tab', { name: /Todas as músicas/i }));

    // Card indicators: audio badge on Órfã Sincronizada, setlists badge on v2
    expect(screen.getByTestId(`song-audio-badge-${orphanSong.id}`)).toBeTruthy();
    expect(screen.getByTestId(`song-setlists-badge-${v2.id}`).textContent).toContain('1');

    // Open collapsible extra filters drawer
    fireEvent.click(screen.getByTestId('all-songs-more-filters-btn'));
    expect(screen.getByTestId('all-songs-extra-filters-panel')).toBeTruthy();

    // Filter by Key = Ab -> shows Órfã Sincronizada only in sidebar
    const sidebar = screen.getByTestId('sidebar-panel');
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar por tom' }));
    fireEvent.click(screen.getByRole('option', { name: 'Ab' }));
    expect(within(sidebar).getByText('Órfã Sincronizada')).toBeTruthy();
    expect(within(sidebar).queryByText('Música Duplicada Teste')).toBeNull();
    fireEvent.click(screen.getByTestId('all-songs-clear-filters-btn'));

    // Filter by Sem setlist (orphan)
    fireEvent.click(screen.getByTestId('filter-orphan-toggle'));
    expect(within(sidebar).getByText('Órfã Sincronizada')).toBeTruthy();
    fireEvent.click(screen.getByTestId('all-songs-clear-filters-btn'));

    // Filter by Múltiplas versões
    fireEvent.click(screen.getByTestId('filter-multiversion-toggle'));
    expect(within(sidebar).getByText('Música Duplicada Teste')).toBeTruthy();
    expect(within(sidebar).queryByText('Órfã Sincronizada')).toBeNull();

    // Inline version rename on v2
    fireEvent.click(screen.getByTestId(`all-song-rename-version-btn-${v2.id}`));
    const verInput = screen.getByTestId(`all-song-rename-version-input-${v2.id}`);
    fireEvent.change(verInput, { target: { value: 'Ao Vivo 2026' } });
    fireEvent.keyDown(verInput, { key: 'Enter' });
    expect(
      useCifraStore.getState().songs.find((s) => s.id === v2.id)?.meta.version,
    ).toBe('Ao Vivo 2026');

    // Open Duplicate Versions Modal -> keep v1 -> setlist_1 redirects from v2 to v1 preserving targetKey 'A'!
    fireEvent.click(screen.getByTestId('open-duplicate-versions-btn'));
    const modal = screen.getByTestId('duplicate-versions-modal');
    expect(within(modal).getByText('Idênticas')).toBeTruthy();
    fireEvent.click(within(modal).getByTestId(`duplicate-keep-btn-${v1.id}`));
    fireEvent.click(within(modal).getByTestId(`duplicate-confirm-merge-${v1.id}`));

    const afterMerge = useCifraStore.getState();
    expect(afterMerge.songs.some((s) => s.id === v2.id)).toBe(false);
    const sl1Entry = afterMerge.setlists
      .find((s) => s.id === 'setlist_1')!
      .entries?.find((e) => e.songId === v1.id);
    expect(sl1Entry).toBeTruthy();
    expect(sl1Entry?.targetKey).toBe('A');
  });

  it('expands sidebar to 2/3 dual-column mode (hiding Inspector in Editor) and allows dragging songs directly from Todas as músicas into a Setlist', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSetlist('Show Drag Destino');
      st.addSong(null, 'Música Para Arrastar', 'Samba');
    });

    const st0 = useCifraStore.getState();
    const targetSl = st0.setlists.find((s) => s.name === 'Show Drag Destino')!;
    const dragSong = st0.songs.find((s) => s.meta.title === 'Música Para Arrastar')!;

    // Inspector is visible before expanding
    expect(screen.getByTestId('editor-inspector-panel')).toBeTruthy();
    expect(screen.queryByTestId('sidebar-dual-pane')).toBeNull();

    // Click Expand button -> 2/3 width dual-column mode, Inspector hidden, both panes visible simultaneously!
    fireEvent.click(screen.getByTestId('sidebar-expand-btn'));
    expect(screen.queryByTestId('editor-inspector-panel')).toBeNull();
    expect(screen.getByTestId('editor-sidebar-panel').className).toContain('md:w-2/3');
    expect(screen.getByTestId('sidebar-dual-pane')).toBeTruthy();
    expect(screen.getByTestId('sidebar-pane-all')).toBeTruthy();
    expect(screen.getByTestId('sidebar-pane-setlists')).toBeTruthy();

    // Drag "Música Para Arrastar" from Todas as músicas column onto "Show Drag Destino" header!
    const sourceCard = screen.getByTestId(`all-song-card-${dragSong.id}`);
    const targetHeader = screen.getByTestId(`setlist-header-${targetSl.id}`).parentElement!;
    const dataStore: Record<string, string> = {};
    const dt = {
      effectAllowed: 'copy',
      dropEffect: 'copy',
      types: ['application/x-cifra-library-songs'],
      setData: (k: string, v: string) => {
        dataStore[k] = v;
      },
      getData: (k: string) => dataStore[k] ?? '',
    };

    fireEvent.dragStart(sourceCard, { dataTransfer: dt });
    fireEvent.dragOver(targetHeader, { dataTransfer: dt });
    fireEvent.drop(targetHeader, { dataTransfer: dt });
    fireEvent.dragEnd(sourceCard, { dataTransfer: dt });

    const slAfterDrop = useCifraStore
      .getState()
      .setlists.find((s) => s.id === targetSl.id)!;
    expect(slAfterDrop.entries?.map((e) => e.songId)).toContain(dragSong.id);

    // Collapse back -> Inspector reappears cleanly
    fireEvent.click(screen.getByTestId('sidebar-expand-btn'));
    expect(screen.getByTestId('editor-inspector-panel')).toBeTruthy();
    expect(screen.queryByTestId('sidebar-dual-pane')).toBeNull();
  });

  it('highlights form-section sync points in blue on the editor audio slider with hover popover', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSong(null, 'Samba Forma Azul', 'Samba');
      st.setCursor({ measureIndex: 0, slotIndex: 0 });
      st.triggerSectionMarker('In');
      st.setCursor({ measureIndex: 2, slotIndex: 0 });
      st.triggerSectionMarker('A');
      st.setAudioConfig({
        sourceType: 'local',
        url: 'azul.mp3',
        localFileName: 'azul.mp3',
        syncMap: {
          mode: 'per-bar',
          anchorUnrolledIndex: 0,
          anchorBeat: 1,
          latencyOffsetMs: 0,
          timestampsMs: [1000, 3000, 5000, 7000],
        },
      });
    });

    // Apply loaded audio duration after useSongAudioLoader effect runs
    act(() => {
      useCifraStore.getState().updateAudioRuntime({ durationMs: 20000, currentTimeMs: 0, ready: true });
    });

    // Blue form ticks rendered for measure 0 (In) and measure 2 (A) only
    const introTick = screen.getByTestId('sync-form-tick-0-1');
    const secATick = screen.getByTestId('sync-form-tick-2-1');
    expect(introTick.getAttribute('data-form-badge')).toBe('In');
    expect(secATick.getAttribute('data-form-badge')).toBe('A');
    expect(screen.queryByTestId('sync-form-tick-1-1')).toBeNull();

    // Hovering blue tick shows discreet popover with section badge & readable label
    expect(screen.queryByTestId('sync-form-popover-0-1')).toBeNull();
    fireEvent.mouseEnter(introTick);
    const popover = screen.getByTestId('sync-form-popover-0-1');
    expect(popover.textContent).toContain('In');
    expect(popover.textContent).toContain('Intro');
    fireEvent.mouseLeave(introTick);
    expect(screen.queryByTestId('sync-form-popover-0-1')).toBeNull();
  });

  it('shows 50% ghost measures on Play in sync recording, interpolates & materializes on measure clicks, estimates total bars, and removes ghosts on exit', () => {
    let mockTimeMs = 1035;
    const timeSpy = vi
      .spyOn(CifraAudioController.prototype, 'getCurrentTimeMs')
      .mockImplementation(() => mockTimeMs);

    try {
      render(<App />);

      act(() => {
        const st = useCifraStore.getState();
        if (st.focusMode) st.toggleFocusMode();
        st.addSong(null, 'Ghost Sync Test', 'MPB'); // 4/4, 8 real measures initially
        st.setAudioConfig({
          sourceType: 'local',
          url: 'ghost.mp3',
          localFileName: 'ghost.mp3',
        });
      });

      const initialRealCount = useCifraStore.getState().getActiveSong().measures.length;
      expect(initialRealCount).toBe(8);

      // Enter recording mode and start Play -> ghost measures appear at 50% opacity filling 1 full page!
      act(() => {
        const st = useCifraStore.getState();
        st.setSyncMode('recording');
        st.updateAudioRuntime({ durationMs: 121_000, isPlaying: true, currentTimeMs: 1035, ready: true });
      });

      const ghostLayer = screen.getByTestId('ghost-measures-layer');
      expect(ghostLayer.getAttribute('opacity')).toBe('0.5');

      // Measure 0 is real, Measure 8 (bar 9) is a ghost measure!
      const m0 = screen.getByTestId('sync-record-measure-0');
      const m8 = screen.getByTestId('sync-record-measure-8');
      expect(m0.getAttribute('data-ghost')).toBe('false');
      expect(m8.getAttribute('data-ghost')).toBe('true');

      // Click Measure 0 at t=1035ms (compensated 1000ms) -> 1st checkpoint
      fireEvent.pointerDown(m0, { button: 0 });
      expect(useCifraStore.getState().getActiveSong().audio?.syncMap?.timestampsMs).toEqual([1000]);

      // Advance playback to 17035ms (16000ms later = 2000ms/bar across 8 bars) & click Ghost Measure 8!
      mockTimeMs = 17035;
      act(() => {
        useCifraStore.getState().updateAudioRuntime({ durationMs: 121_000, currentTimeMs: 17035 });
      });
      fireEvent.pointerDown(screen.getByTestId('sync-record-measure-8'), { button: 0 });

      const afterSecondClick = useCifraStore.getState();
      const songAfter = afterSecondClick.getActiveSong();
      // Measures 0..8 materialized into 9 real measures + 9 interpolated timestamps!
      expect(songAfter.measures.length).toBe(9);
      expect(songAfter.audio?.syncMap?.timestampsMs).toEqual([
        1000, 3000, 5000, 7000, 9000, 11000, 13000, 15000, 17000,
      ]);
      // Dynamic estimate from duration (121000 - 1000) / 2000 = 60 bars!
      expect(afterSecondClick.syncGhostEstimatedTotal).toBe(60);
      // Measure 8 is now real (not ghost), Measure 59 is rendered as ghost!
      expect(screen.getByTestId('sync-record-measure-8').getAttribute('data-ghost')).toBe('false');
      expect(screen.getByTestId('sync-record-measure-59').getAttribute('data-ghost')).toBe('true');

      // Activating "Ancorar" while in recording mode automatically turns off "Sincroniza" & hides ghost measures!
      fireEvent.click(screen.getByRole('button', { name: /Ancorar/i }));
      expect(useCifraStore.getState().pickingAnchor).toBe(true);
      expect(useCifraStore.getState().syncMode).toBe('off');
      expect(screen.queryByTestId('ghost-measures-layer')).toBeNull();
      expect(useCifraStore.getState().getActiveSong().measures.length).toBe(9);
    } finally {
      timeSpy.mockRestore();
    }
  });

  it('auto-completes remaining sync points with exact metronome hover warning and supports Undo', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSong(null, 'Metrônomo AutoComplete', 'MPB');
      st.setAudioConfig({
        sourceType: 'local',
        url: 'click.mp3',
        localFileName: 'click.mp3',
        syncMap: {
          mode: 'per-bar',
          anchorUnrolledIndex: 0,
          anchorBeat: 1,
          latencyOffsetMs: 35,
          timestampsMs: [1000, 3000, 5000],
        },
      });
    });

    act(() => {
      useCifraStore.getState().updateAudioRuntime({ durationMs: 15200, currentTimeMs: 0, ready: true });
    });

    const autoBtn = screen.getByTestId('sync-autocomplete-btn');
    expect(autoBtn.getAttribute('title')).toBe(
      'Essa ferramenta só funcionará adequadamente em músicas gravadas com metrônomo',
    );

    // Hovering displays the exact warning tooltip
    fireEvent.mouseEnter(autoBtn.parentElement!);
    expect(screen.getByTestId('sync-autocomplete-tooltip').textContent).toBe(
      'Essa ferramenta só funcionará adequadamente em músicas gravadas com metrônomo',
    );

    // Clicking completes all remaining bars up to 15000ms
    fireEvent.click(autoBtn);
    expect(useCifraStore.getState().getActiveSong().audio?.syncMap?.timestampsMs).toEqual([
      1000, 3000, 5000, 7000, 9000, 11000, 13000, 15000,
    ]);

    // Ctrl+Z / undo cleanly reverts the auto-completed points!
    act(() => {
      useCifraStore.getState().undo();
    });
    expect(useCifraStore.getState().getActiveSong().audio?.syncMap?.timestampsMs).toEqual([
      1000, 3000, 5000,
    ]);
  });

  it('navigates songs via ArrowDown/ArrowUp after clicking a song in Setlists or Todas as músicas, and returns arrows to editor when clicking the sheet', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
    });

    const sl1 = useCifraStore.getState().setlists[0];
    const entries = sl1.entries ?? [];
    expect(entries.length).toBeGreaterThanOrEqual(2);
    const firstId = entries[0].songId;
    const secondId = entries[1].songId;

    // Click first song in Setlists -> enables sidebar arrow-key navigation
    fireEvent.click(screen.getByTestId(`setlist-song-card-${sl1.id}-${firstId}`));
    expect(useCifraStore.getState().activeSongId).toBe(firstId);
    expect(useCifraStore.getState().sidebarNavActive).toBe(true);

    // ArrowDown navigates to the second song in the setlist (not the chord cursor!)
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(useCifraStore.getState().activeSongId).toBe(secondId);
    expect(useCifraStore.getState().cursor.measureIndex).toBe(0);

    // ArrowUp navigates back to the first song
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(useCifraStore.getState().activeSongId).toBe(firstId);

    // Interacting with the sheet returns ArrowDown to moving the editor cursor
    const sheetMeasure = document.querySelector('[data-testid="sheet-measure-0"]') as HTMLElement | null;
    if (sheetMeasure) {
      fireEvent.pointerDown(sheetMeasure);
    } else {
      act(() => {
        useCifraStore.getState().setCursor({ measureIndex: 0, slotIndex: 0 });
      });
    }
    expect(useCifraStore.getState().sidebarNavActive).toBe(false);
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(useCifraStore.getState().activeSongId).toBe(firstId);
    expect(useCifraStore.getState().cursor.measureIndex).toBeGreaterThan(0);

    // Switch to "Todas as músicas" tab and test ArrowDown / ArrowUp there too
    fireEvent.click(screen.getByRole('tab', { name: /Todas as músicas/i }));
    const allCards = Array.from(document.querySelectorAll('[data-testid^="all-song-card-"]'));
    expect(allCards.length).toBeGreaterThanOrEqual(2);
    const firstAllId = allCards[0].getAttribute('data-testid')!.replace('all-song-card-', '');
    const secondAllId = allCards[1].getAttribute('data-testid')!.replace('all-song-card-', '');

    fireEvent.click(allCards[0]);
    expect(useCifraStore.getState().activeSongId).toBe(firstAllId);
    expect(useCifraStore.getState().sidebarNavActive).toBe(true);

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(useCifraStore.getState().activeSongId).toBe(secondAllId);
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(useCifraStore.getState().activeSongId).toBe(firstAllId);
  });

  it('reorders playlists via click+drag on setlist headers', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSetlist('Setlist 3');
    });

    const initialSetlists = [...useCifraStore.getState().setlists].sort((a, b) => a.order - b.order);
    expect(initialSetlists.length).toBeGreaterThanOrEqual(3);
    const [sl1, sl2, sl3] = initialSetlists;

    const header1 = document.querySelector(`[data-setlist-drop-header="${sl1.id}"]`) as HTMLElement;
    const header3 = document.querySelector(`[data-setlist-drop-header="${sl3.id}"]`) as HTMLElement;
    expect(header1).toBeTruthy();
    expect(header3).toBeTruthy();

    // Drag Setlist 3 above Setlist 1
    const dt = {
      effectAllowed: 'move',
      dropEffect: 'move',
      types: ['application/x-cifra-setlist-reorder'],
      data: {} as Record<string, string>,
      setData(k: string, v: string) {
        this.data[k] = v;
      },
      getData(k: string) {
        return this.data[k] ?? '';
      },
    };
    fireEvent.dragStart(header3, { dataTransfer: dt });
    vi.spyOn(header1, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      bottom: 130,
      height: 30,
      left: 0,
      right: 200,
      width: 200,
      x: 0,
      y: 100,
      toJSON: () => {},
    });
    fireEvent.dragOver(header1, { clientY: 105, dataTransfer: dt });
    fireEvent.drop(header1, { clientY: 105, dataTransfer: dt });
    fireEvent.dragEnd(header3, { dataTransfer: dt });

    const reordered = [...useCifraStore.getState().setlists].sort((a, b) => a.order - b.order);
    expect(reordered.map((s) => s.id).slice(0, 3)).toEqual([sl3.id, sl1.id, sl2.id]);
  });

  it('clamps floating setlist 3-dot menu inside viewport height when opened near the bottom of the screen', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
    });

    const sl1 = useCifraStore.getState().setlists[0];
    const menuBtn = screen.getByTestId(`setlist-menu-btn-${sl1.id}`);

    // Simulate a 700px tall window and a playlist button sitting near the bottom (y = 660)
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 });
    vi.spyOn(menuBtn, 'getBoundingClientRect').mockReturnValue({
      top: 640,
      bottom: 664,
      height: 24,
      left: 200,
      right: 224,
      width: 24,
      x: 200,
      y: 640,
      toJSON: () => {},
    });

    try {
      fireEvent.click(menuBtn);
      const menu = screen.getByRole('menu', { name: new RegExp(`Opções da setlist ${sl1.name}`, 'i') });
      const topPx = parseFloat(menu.style.top || '0');
      // With a 480px menu estimate in a 700px window, top must be <= 700 - 480 - 8 = 212
      expect(topPx).toBeLessThanOrEqual(700 - 480 - 8);
      expect(topPx).toBeGreaterThanOrEqual(8);
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight });
    }
  });

  it('filters options inside Artist and Style dropdowns via inline search bar (accent-insensitive)', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSong(undefined, 'Asa Branca Teste', 'Baião');
    });

    fireEvent.click(screen.getByRole('tab', { name: /Todas as músicas/i }));
    fireEvent.click(screen.getByTestId('all-songs-more-filters-btn'));

    // Open Artist dropdown and type a search query
    fireEvent.click(screen.getByRole('button', { name: /Filtrar por artista/i }));
    const artistSearch = screen.getByPlaceholderText('Buscar artista...');
    fireEvent.change(artistSearch, { target: { value: 'clara' } });
    const artistOpts = screen.getAllByRole('option');
    expect(artistOpts.length).toBe(1);
    expect(artistOpts[0].textContent).toMatch(/Clara Nunes/i);
    fireEvent.keyDown(artistSearch, { key: 'Enter' });
    expect(useSettingsStore.getState().allSongsFilterArtist).toBe('clara nunes');

    // Open Style dropdown and type an accent-insensitive search query
    fireEvent.click(screen.getByRole('button', { name: /Filtrar por estilo/i }));
    const styleSearch = screen.getByPlaceholderText('Buscar estilo...');
    fireEvent.change(styleSearch, { target: { value: 'baiao' } });
    const styleOpts = screen.getAllByRole('option');
    expect(styleOpts.some((el) => /Baião/i.test(el.textContent ?? ''))).toBe(true);
  });

  it('highlights active staff (ossia) notes and rhythmic conventions in green during Audio Sync playback across sub-beats', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSong('setlist_1', 'Sync Pauta e Ritmo', 'Samba');
      // Configure bar 0 with an ossia staff (2 eighths on beat 1 + 1 quarter on beat 2)
      // AND a rhythmic convention (2 sixteenths + 1 eighth on beat 1, quarter on beat 2)
      // and a per-beat syncMap (1000ms per beat in 2/4: beat 1 = 0ms, beat 2 = 1000ms, next bar = 2000ms)
      const active = useCifraStore.getState().getActiveSong();
      const updated = {
        ...active,
        meta: { ...active.meta, timeSignature: { beats: 2, beatType: 4 } },
        measures: active.measures.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                slots: [
                  { id: 's0', beat: 1, rawText: 'Dm7' },
                  { id: 's1', beat: 2, rawText: 'G7' },
                ],
                ossia: {
                  clef: 'treble' as const,
                  keySignatureMode: 'auto' as const,
                  events: [
                    { id: 'n0', duration: 'eighth' as const, pitches: [{ step: 'D' as const, alter: 0 as const, octave: 4 }] },
                    { id: 'n1', duration: 'eighth' as const, pitches: [{ step: 'F' as const, alter: 0 as const, octave: 4 }] },
                    { id: 'n2', duration: 'quarter' as const, pitches: [{ step: 'A' as const, alter: 0 as const, octave: 4 }] },
                  ],
                },
                rhythmAnnotations: [
                  {
                    id: 'rhy_sync_1',
                    position: 'below' as const,
                    events: [
                      { id: 'r0', duration: 'sixteenth' as const },
                      { id: 'r1', duration: 'sixteenth' as const },
                      { id: 'r2', duration: 'eighth' as const },
                      { id: 'r3', duration: 'quarter' as const },
                    ],
                  },
                ],
              }
            : m,
        ),
        audio: {
          sourceType: 'local' as const,
          url: '',
          syncMap: {
            mode: 'per-beat' as const,
            anchorUnrolledIndex: 0,
            anchorBeat: 1,
            latencyOffsetMs: 0,
            timestampsMs: [0, 1000, 2000, 3000],
          },
        },
      };
      useCifraStore.setState((s) => ({
        songs: s.songs.map((x) => (x.id === updated.id ? updated : x)),
      }));
      useCifraStore.getState().setSyncMode('active');
      useCifraStore.getState().updateAudioRuntime({ isPlaying: true, currentTimeMs: 0 });
    });

    // t = 50ms (0.05Q): ossia event 0 (1st eighth) & rhythm event 0 (1st sixteenth)
    act(() => {
      useCifraStore.getState().syncFollowTime(50);
    });
    expect(screen.getByTestId('ossia-sync-playhead-0-0')).toBeTruthy();
    expect(screen.getByTestId('rhythm-sync-playhead-0-rhy_sync_1-0')).toBeTruthy();

    // t = 300ms (0.30Q — STILL inside beat 1!): ossia still event 0, rhythm advances to event 1 (2nd sixteenth)!
    act(() => {
      useCifraStore.getState().syncFollowTime(300);
    });
    expect(screen.getByTestId('ossia-sync-playhead-0-0')).toBeTruthy();
    expect(screen.queryByTestId('rhythm-sync-playhead-0-rhy_sync_1-0')).toBeNull();
    expect(screen.getByTestId('rhythm-sync-playhead-0-rhy_sync_1-1')).toBeTruthy();

    // t = 600ms (0.60Q — STILL inside beat 1!): ossia advances to event 1 (2nd eighth), rhythm advances to event 2 (eighth)!
    act(() => {
      useCifraStore.getState().syncFollowTime(600);
    });
    expect(screen.queryByTestId('ossia-sync-playhead-0-0')).toBeNull();
    expect(screen.getByTestId('ossia-sync-playhead-0-1')).toBeTruthy();
    expect(screen.getByTestId('rhythm-sync-playhead-0-rhy_sync_1-2')).toBeTruthy();

    // t = 1200ms (1.20Q — beat 2): ossia advances to event 2 (quarter), rhythm advances to event 3 (quarter)!
    act(() => {
      useCifraStore.getState().syncFollowTime(1200);
    });
    expect(screen.getByTestId('ossia-sync-playhead-0-2')).toBeTruthy();
    expect(screen.getByTestId('rhythm-sync-playhead-0-rhy_sync_1-3')).toBeTruthy();

    // Turning Sync off clears both green playheads cleanly
    act(() => {
      useCifraStore.getState().setSyncMode('off');
    });
    expect(screen.queryByTestId('ossia-sync-playhead-0-2')).toBeNull();
    expect(screen.queryByTestId('rhythm-sync-playhead-0-rhy_sync_1-3')).toBeNull();
  });

  it('toggles "Quebra de página" next to "Quebra de linha" in Inspector and splits the sheet into two pages', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.setCursor({ measureIndex: 3, slotIndex: 0 });
    });

    const lineBreakBtn = screen.getByRole('button', { name: 'Quebra de linha' });
    const pageBreakBtn = screen.getByRole('button', { name: 'Quebra de página' });
    expect(lineBreakBtn).toBeTruthy();
    expect(pageBreakBtn).toBeTruthy();
    expect(pageBreakBtn.getAttribute('aria-pressed')).toBe('false');
    expect(pageBreakBtn.textContent).toContain('Off');

    // Before page break: O Mar Serenou fits on 1 page
    expect(layoutSongScene(useCifraStore.getState().getActiveSong()).pages.length).toBe(1);

    // Click "Quebra de página" on measure 3 -> activates button and splits into 2 pages!
    fireEvent.click(pageBreakBtn);
    expect(pageBreakBtn.getAttribute('aria-pressed')).toBe('true');
    expect(pageBreakBtn.textContent).toContain('Ativa');
    const twoPageScene = layoutSongScene(useCifraStore.getState().getActiveSong());
    expect(twoPageScene.pages.length).toBe(2);
    expect(twoPageScene.pages[0].measureBoxes.map((mb) => mb.measureIndex)).toEqual([0, 1, 2, 3]);
    expect(twoPageScene.pages[1].measureBoxes[0].measureIndex).toBe(4);

    // Inserting a measure after measure 3 transfers pageBreakAfter to measure 4
    act(() => {
      useCifraStore.getState().insertMeasureAfter(3);
    });
    const afterInsert = useCifraStore.getState().getActiveSong();
    expect(afterInsert.measures[3].pageBreakAfter).toBeUndefined();
    expect(afterInsert.measures[4].pageBreakAfter).toBe(true);

    // Clicking "Quebra de página" again turns it off -> back to 1 page
    fireEvent.click(pageBreakBtn);
    expect(pageBreakBtn.getAttribute('aria-pressed')).toBe('false');
    expect(layoutSongScene(useCifraStore.getState().getActiveSong()).pages.length).toBe(1);
  });

  it('supports Visualization Mode zoom via toolbar magnifying glass slider, Ctrl+Scroll, pinch gesture, and bottom-right reset button', () => {
    render(<App />);

    // Enter Visualization Mode
    act(() => {
      const st = useCifraStore.getState();
      if (!st.focusMode) st.toggleFocusMode();
    });

    // At 100%, bottom-right reset button is NOT visible
    expect(useCifraStore.getState().stageZoom).toBe(1);
    expect(screen.queryByTestId('stage-zoom-reset-btn')).toBeNull();

    // 1. Toolbar magnifying glass button opens popover with slider
    const zoomBtn = screen.getByTestId('stage-zoom-btn');
    fireEvent.click(zoomBtn);
    expect(screen.getByTestId('stage-zoom-popover')).toBeTruthy();
    const slider = screen.getByLabelText('Slider de zoom da visualização') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '160' } });
    expect(useCifraStore.getState().stageZoom).toBe(1.6);
    expect(screen.getByTestId('stage-zoom-value').textContent).toBe('160%');

    // Bottom-right reset button appears showing 160%
    const resetBtn = screen.getByTestId('stage-zoom-reset-btn');
    expect(resetBtn).toBeTruthy();
    expect(resetBtn.textContent).toContain('160%');

    // Clicking bottom-right reset button returns to 100% WITHOUT toggling fullscreen!
    fireEvent.click(resetBtn);
    expect(useCifraStore.getState().stageZoom).toBe(1);
    expect(screen.queryByTestId('stage-zoom-reset-btn')).toBeNull();
    expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('false');

    // 2. Ctrl + Scroll zooms smoothly in Visualization Mode
    const sheetArea = screen.getByTestId('stage-sheet-area');
    const pageEl = screen.getAllByTestId('sheet-page')[0];
    const wheelEv = new window.WheelEvent('wheel', {
      deltaY: -100,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(wheelEv, 'ctrlKey', { value: true });
    act(() => {
      pageEl.dispatchEvent(wheelEv);
    });
    expect(useCifraStore.getState().stageZoom).toBeGreaterThan(1);
    expect(screen.getByTestId('stage-zoom-reset-btn')).toBeTruthy();

    // Reset back to 100%
    fireEvent.click(screen.getByTestId('stage-zoom-reset-btn'));
    expect(useCifraStore.getState().stageZoom).toBe(1);

    // 3. Two-finger pinch gesture on touch screen zooms smoothly
    const zoomContainer = sheetArea.querySelector('[data-stage-zoom]')!;
    expect(zoomContainer).toBeTruthy();
    fireEvent.touchStart(zoomContainer, {
      touches: [
        { clientX: 100, clientY: 200 },
        { clientX: 200, clientY: 200 },
      ],
    });
    fireEvent.touchMove(zoomContainer, {
      touches: [
        { clientX: 50, clientY: 200 },
        { clientX: 250, clientY: 200 },
      ],
    });
    fireEvent.touchEnd(zoomContainer, { touches: [] });
    expect(useCifraStore.getState().stageZoom).toBe(2);
    expect(screen.getByTestId('stage-zoom-reset-btn').textContent).toContain('200%');

    // 4. Click-and-drag panning scrolls the zoomed container cleanly without toggling fullscreen
    const scrollEl = zoomContainer as HTMLElement;
    scrollEl.scrollLeft = 100;
    scrollEl.scrollTop = 100;
    fireEvent.pointerDown(scrollEl, { pointerType: 'mouse', button: 0, clientX: 200, clientY: 200 });
    fireEvent.pointerMove(window, { pointerType: 'mouse', clientX: 140, clientY: 120 });
    fireEvent.pointerUp(window, { pointerType: 'mouse', clientX: 140, clientY: 120 });
    expect(scrollEl.scrollLeft).toBe(160); // 100 - (140 - 200)
    expect(scrollEl.scrollTop).toBe(180);  // 100 - (120 - 200)
    expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('false');

    // 5. Ctrl+0 (and Cmd+0) resets Visualization Mode zoom back to 100%
    fireEvent.keyDown(window, { key: '0', code: 'Digit0', ctrlKey: true });
    expect(useCifraStore.getState().stageZoom).toBe(1);
    expect(screen.queryByTestId('stage-zoom-reset-btn')).toBeNull();

    // Also verify Cmd+0 resets zoom
    act(() => {
      useCifraStore.getState().setStageZoom(1.5);
    });
    expect(useCifraStore.getState().stageZoom).toBe(1.5);
    fireEvent.keyDown(window, { key: '0', code: 'Digit0', metaKey: true });
    expect(useCifraStore.getState().stageZoom).toBe(1);
  });

  it('toggles single-page vs all-pages Visualization Mode and turns pages via side click, horizontal drag, and arrow keys', () => {
    render(<App />);

    // Split O Mar Serenou into 2 pages and enter Visualization Mode
    act(() => {
      const st = useCifraStore.getState();
      st.togglePageBreakAfter(3);
      if (!st.focusMode) st.toggleFocusMode();
    });

    // Default mode ('all'): both pages appear simultaneously with bottom-right "1/2" & "2/2" numbers (no floating overlay pill)
    expect(useSettingsStore.getState().stagePageLayout).toBe('all');
    expect(screen.getAllByTestId('sheet-page').length).toBe(2);
    expect(screen.queryByTestId('stage-page-indicator')).toBeNull();
    const allPageNumbers = screen.getAllByTestId('sheet-page-number');
    expect(allPageNumbers.map((el) => el.textContent)).toEqual(['1/2', '2/2']);
    expect(allPageNumbers[0].getAttribute('font-size')).toBe('12.5');
    expect(allPageNumbers[0].getAttribute('fill')).toBe('#3a3a3a');
    expect(allPageNumbers[0].getAttribute('text-anchor')).toBe('end');

    // Open unified view-mode popover and select "1 página por vez"
    const layoutBtn = screen.getByTestId('stage-page-layout-btn');
    fireEvent.click(layoutBtn);
    expect(screen.getByTestId('stage-layout-popover')).toBeTruthy();
    fireEvent.click(screen.getByTestId('stage-layout-opt-single'));

    expect(useSettingsStore.getState().stagePageLayout).toBe('single');
    expect(screen.getAllByTestId('sheet-page').length).toBe(1);
    expect(screen.queryByTestId('stage-page-indicator')).toBeNull();
    expect(screen.getByTestId('sheet-page-number').textContent).toBe('1/2');

    // Mock bounding box on stage-sheet-area so left/center/right clicks resolve deterministically
    const sheetArea = screen.getByTestId('stage-sheet-area');
    vi.spyOn(sheetArea, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 800,
      width: 1000,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Click right side -> advances to page 2 without toggling fullscreen
    fireEvent.click(sheetArea, { clientX: 850, clientY: 400 });
    expect(useCifraStore.getState().stageCurrentPage).toBe(1);
    expect(screen.getByTestId('sheet-page-number').textContent).toBe('2/2');
    expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('false');

    // Click left side -> returns to page 1 without toggling fullscreen
    fireEvent.click(sheetArea, { clientX: 150, clientY: 400 });
    expect(useCifraStore.getState().stageCurrentPage).toBe(0);
    expect(screen.getByTestId('sheet-page-number').textContent).toBe('1/2');
    expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('false');

    // Click center -> toggles fullscreen cleanly
    fireEvent.click(sheetArea, { clientX: 500, clientY: 400 });
    expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('true');
    fireEvent.click(sheetArea, { clientX: 500, clientY: 400 });
    expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('false');

    // Horizontal mouse drag left -> advances to page 2 (staying on same song!)
    const songIdBeforeDrag = useCifraStore.getState().activeSongId;
    fireEvent.pointerDown(sheetArea, { pointerType: 'mouse', button: 0, clientX: 620, clientY: 400 });
    fireEvent.pointerUp(sheetArea, { pointerType: 'mouse', button: 0, clientX: 420, clientY: 400 });
    expect(useCifraStore.getState().activeSongId).toBe(songIdBeforeDrag);
    expect(useCifraStore.getState().stageCurrentPage).toBe(1);
    expect(screen.getByTestId('sheet-page-number').textContent).toBe('2/2');

    // Horizontal mouse drag right -> returns to page 1
    fireEvent.pointerDown(sheetArea, { pointerType: 'mouse', button: 0, clientX: 420, clientY: 400 });
    fireEvent.pointerUp(sheetArea, { pointerType: 'mouse', button: 0, clientX: 620, clientY: 400 });
    expect(useCifraStore.getState().activeSongId).toBe(songIdBeforeDrag);
    expect(useCifraStore.getState().stageCurrentPage).toBe(0);

    // Keyboard ArrowRight / ArrowLeft turn pages first before stepping songs
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(useCifraStore.getState().activeSongId).toBe(songIdBeforeDrag);
    expect(useCifraStore.getState().stageCurrentPage).toBe(1);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(useCifraStore.getState().activeSongId).toBe(songIdBeforeDrag);
    expect(useCifraStore.getState().stageCurrentPage).toBe(0);

    // Re-open popover and return to "Todas as páginas" showing both pages
    fireEvent.click(screen.getByTestId('stage-page-layout-btn'));
    fireEvent.click(screen.getByTestId('stage-layout-opt-all'));
    expect(useSettingsStore.getState().stagePageLayout).toBe('all');
    expect(screen.getAllByTestId('sheet-page').length).toBe(2);
    expect(screen.queryByTestId('stage-page-indicator')).toBeNull();
  });

  it('supports "Em linha" Visualization Mode with unified 3-mode popover, line settings arrow, guide arrow, and dedicated no-audio Auto-Scroll', () => {
    render(<App />);

    // Enter Visualization Mode on O Mar Serenou (no audio linked)
    act(() => {
      const st = useCifraStore.getState();
      if (!st.focusMode) st.toggleFocusMode();
    });

    // Open unified view-mode popover -> select "Em linha" -> open settings via side arrow
    fireEvent.click(screen.getByTestId('stage-page-layout-btn'));
    expect(screen.getByTestId('stage-layout-popover')).toBeTruthy();
    fireEvent.click(screen.getByTestId('stage-layout-opt-line'));
    expect(useSettingsStore.getState().stagePageLayout).toBe('line');

    // Line strip canvas renders with discreet bottom guide arrow (▲) at 25%
    expect(screen.getByTestId('stage-line-strip')).toBeTruthy();
    expect(screen.getByTestId('stage-line-guide-arrow')).toBeTruthy();

    // Open "Em linha" settings using the dedicated side chevron arrow next to "Em linha"
    expect(screen.queryByTestId('stage-line-settings-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('stage-line-settings-toggle'));
    expect(screen.getByTestId('stage-line-settings-panel')).toBeTruthy();

    // Toggle repeats: Manter símbolos -> Expandir linear
    expect(useSettingsStore.getState().stageLineExpandRepeats).toBe(false);
    fireEvent.click(screen.getByTestId('stage-line-repeats-expand'));
    expect(useSettingsStore.getState().stageLineExpandRepeats).toBe(true);
    expect(screen.getByTestId('stage-line-strip').getAttribute('data-expand-repeats')).toBe('true');

    // Toggle scroll speed: Por BPM -> Adaptativo
    expect(useSettingsStore.getState().stageLineScrollMode).toBe('bpm');
    fireEvent.click(screen.getByTestId('stage-line-scroll-adaptive'));
    expect(useSettingsStore.getState().stageLineScrollMode).toBe('adaptive');
    expect(screen.getByTestId('stage-line-strip').getAttribute('data-scroll-mode')).toBe('adaptive');

    // Toggle 1-bar visual count-in ON
    fireEvent.click(screen.getByTestId('stage-line-countin-toggle'));
    expect(useSettingsStore.getState().stageLineCountIn).toBe(true);

    // Toggle guide arrow OFF -> arrow disappears, then back ON -> reappears
    fireEvent.click(screen.getByTestId('stage-line-guide-toggle'));
    expect(screen.queryByTestId('stage-line-guide-arrow')).toBeNull();
    fireEvent.click(screen.getByTestId('stage-line-guide-toggle'));
    expect(screen.getByTestId('stage-line-guide-arrow')).toBeTruthy();

    // Adjust strip size slider -> bottom-right reset button appears -> Ctrl+0 resets back to 100%
    const lineZoomSlider = screen.getByLabelText('Tamanho da faixa em linha') as HTMLInputElement;
    fireEvent.change(lineZoomSlider, { target: { value: '140' } });
    expect(useSettingsStore.getState().stageLineZoom).toBe(1.4);
    expect(screen.getByTestId('stage-zoom-reset-btn').textContent).toContain('140%');
    fireEvent.keyDown(window, { key: '0', code: 'Digit0', ctrlKey: true });
    expect(useSettingsStore.getState().stageLineZoom).toBe(1);
    expect(screen.queryByTestId('stage-zoom-reset-btn')).toBeNull();

    // Close popover with Escape (popover closes while remaining in Visualization Mode)
    fireEvent.click(screen.getByTestId('stage-page-layout-btn'));

    // Dedicated Auto-Scroll button in StageMiniPlayer is enabled even without audio, while audio play is disabled!
    const audioPlayBtn = screen.getByTestId('stage-audio-play-btn') as HTMLButtonElement;
    const autoScrollBtn = screen.getByTestId('stage-autoscroll-btn') as HTMLButtonElement;
    expect(audioPlayBtn.disabled).toBe(true);
    expect(autoScrollBtn.disabled).toBe(false);

    // Start Auto-Scroll -> activates count-in and runs WITHOUT starting audio
    fireEvent.click(autoScrollBtn);
    expect(useCifraStore.getState().stageAutoScrollActive).toBe(true);
    expect(useCifraStore.getState().audioRuntime.isPlaying).toBe(false);
    expect(screen.getByTestId('stage-line-countin')).toBeTruthy();

    // Dragging the horizontal strip moves freely WITHOUT stopping Auto-Scroll and WITHOUT toggling fullscreen
    const lineStrip = screen.getByTestId('stage-line-strip');
    fireEvent.pointerDown(lineStrip, { pointerType: 'mouse', button: 0, clientX: 500, clientY: 300 });
    fireEvent.pointerMove(window, { pointerType: 'mouse', clientX: 300, clientY: 300 });
    fireEvent.pointerUp(window, { pointerType: 'mouse', clientX: 300, clientY: 300 });
    expect(useCifraStore.getState().stageAutoScrollActive).toBe(true);
    expect(useCifraStore.getState().stageAutoScrollBeat).toBeGreaterThan(0);
    expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('false');

    // Stop Auto-Scroll cleanly
    fireEvent.click(autoScrollBtn);
    expect(useCifraStore.getState().stageAutoScrollActive).toBe(false);
  });

  it('locks strip while peeking during audio play, leaves guide arrow on real music position, and waits 500ms after release before returning', () => {
    // Capture rAF callbacks deterministically so we can test frame-by-frame timing!
    let nowMs = 1000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    let rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafQueue = rafQueue.filter((item) => item.id !== id);
    });
    const flushFrame = (targetMs: number) => {
      nowMs = targetMs;
      const batch = rafQueue;
      rafQueue = [];
      for (const item of batch) {
        item.cb(targetMs);
      }
    };

    try {
      render(<App />);

      // Enter Visualization Mode in "Em linha" with audio playing (BPM-driven since no real audio element)
      act(() => {
        useSettingsStore.getState().setStagePageLayout('line');
        const st = useCifraStore.getState();
        if (!st.focusMode) st.toggleFocusMode();
        st.updateAudioRuntime({ isPlaying: true, currentTimeMs: 0, durationMs: 60000 });
      });

      const lineStrip = screen.getByTestId('stage-line-strip');
      const trackEl = screen.getByTestId('stage-line-track');
      const arrowEl = screen.getByTestId('stage-line-guide-arrow');

      const parseTx = () => {
        const m = trackEl.style.transform.match(/translate3d\((-?[\d.]+)px/);
        return m ? parseFloat(m[1]) : NaN;
      };
      const parseArrowLeft = () => parseFloat(arrowEl.style.left);

      // Baseline at 25% of 960px = 240px
      flushFrame(1000);
      expect(parseArrowLeft()).toBeCloseTo(240, 1);

      // Start peeking ahead by dragging left (-180px) while holding mouse down
      fireEvent.pointerDown(lineStrip, { pointerType: 'mouse', button: 0, clientX: 500, clientY: 300 });
      fireEvent.pointerMove(window, { pointerType: 'mouse', clientX: 320, clientY: 300 });
      const lockedTx = parseTx();
      const arrowLeftRightAfterDrag = parseArrowLeft();
      // Arrow immediately stays behind (left of 240px) showing where the real music is!
      expect(arrowLeftRightAfterDrag).toBeLessThan(100);

      // Advance audio playback by 400ms while STILL HOLDING ->
      // 1. Strip stays COMPLETELY FIXED at lockedTx (no auto-scroll drift!)
      // 2. Guide arrow moves right underneath the stationary strip tracking the real live music!
      flushFrame(1100);
      flushFrame(1200);
      flushFrame(1300);
      flushFrame(1400);
      expect(parseTx()).toBeCloseTo(lockedTx, 1);
      expect(parseArrowLeft()).toBeGreaterThan(arrowLeftRightAfterDrag);
      expect(parseArrowLeft()).toBeLessThan(240);

      // Release at t=1400ms -> must WAIT 500ms (until t=1900ms) while staying fixed at lockedTx!
      fireEvent.pointerUp(window, { pointerType: 'mouse', clientX: 320, clientY: 300 });
      flushFrame(1600); // +200ms after release: still locked!
      expect(parseTx()).toBeCloseTo(lockedTx, 1);
      flushFrame(1850); // +450ms after release: still locked!
      expect(parseTx()).toBeCloseTo(lockedTx, 1);

      // At t=1910ms (> 500ms after release): transitions to returning; by t=2200ms (> +250ms glide):
      // returns cleanly to real live audio position and guide arrow returns to 240px (25%)!
      flushFrame(1910);
      flushFrame(2050);
      flushFrame(2200);
      expect(parseArrowLeft()).toBeCloseTo(240, 1);
      expect(parseTx()).not.toBeCloseTo(lockedTx, 0);
    } finally {
      perfSpy.mockRestore();
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it('keeps Visualization Mode popovers scrollable/centered on mobile and uses width-aware scaling in "Em linha" on narrow smartphone viewports', () => {
    render(<App />);

    act(() => {
      const st = useCifraStore.getState();
      if (!st.focusMode) st.toggleFocusMode();
    });

    // Open unified view-mode popover & verify responsive centering + vertical scrolling + touch-friendly arrow
    fireEvent.click(screen.getByTestId('stage-page-layout-btn'));
    const layoutPop = screen.getByTestId('stage-layout-popover');
    expect(layoutPop.className).toContain('inset-x-0');
    expect(layoutPop.className).toContain('overflow-y-auto');
    expect(screen.getByTestId('stage-line-settings-toggle').className).toContain('[@media(hover:none)]:w-11');

    // Switch to "Em linha"
    fireEvent.click(screen.getByTestId('stage-layout-opt-line'));

    // Mini-player renders compact "Auto" label for mobile + full-width slider row wrapper
    const autoBtn = screen.getByTestId('stage-autoscroll-btn');
    expect(autoBtn.textContent).toContain('Auto');

    // Measure strip track width at default desktop viewport (960x600) vs narrow smartphone portrait (375x600)
    const stripEl = screen.getByTestId('stage-line-strip');
    const trackEl = screen.getByTestId('stage-line-track');
    const desktopTrackW = parseFloat(trackEl.style.width);

    vi.spyOn(stripEl, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 375,
      bottom: 600,
      width: 375,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });

    // On a 375px portrait phone, width-aware scaling keeps bars comfortably readable (~2 bars ahead instead of overflowing 1 bar)
    const phoneTrackW = parseFloat(trackEl.style.width);
    expect(phoneTrackW).toBeLessThan(desktopTrackW * 0.7);

    // Smart initial default layout: 'single' on narrow portrait smartphones (< 640px), 'all' on tablet/desktop (>= 640px)
    expect(getDefaultStagePageLayout(375)).toBe('single');
    expect(getDefaultStagePageLayout(430)).toBe('single');
    expect(getDefaultStagePageLayout(768)).toBe('all');
    expect(getDefaultStagePageLayout(1280)).toBe('all');
  });

  it('Wave 1: supports fullscreen Auto-Scroll pill, Bluetooth pedal stepping in "Em linha", and never auto-closes Stage sidebar on song selection', () => {
    render(<App />);

    act(() => {
      useSettingsStore.getState().setStagePageLayout('line');
      const st = useCifraStore.getState();
      if (!st.focusMode) st.toggleFocusMode();
    });

    // Stage sidebar stays open even when selecting another song (user explicitly requested NO auto-close!)
    expect(screen.getByTestId('stage-sidebar-panel')).toBeTruthy();
    const secondSong = useCifraStore.getState().songs[1];
    act(() => {
      useCifraStore.getState().selectSong(secondSong.id);
    });
    expect(screen.getByTestId('stage-sidebar-panel')).toBeTruthy();

    // Bluetooth pedal (PageDown / ArrowRight) steps 2 measures forward in "Em linha" without switching songs!
    const activeId = useCifraStore.getState().activeSongId;
    fireEvent.keyDown(window, { key: 'PageDown' });
    expect(useCifraStore.getState().activeSongId).toBe(activeId);
    expect(useCifraStore.getState().stageAutoScrollBeat).toBeGreaterThan(0);

    fireEvent.keyDown(window, { key: 'PageUp' });
    expect(useCifraStore.getState().activeSongId).toBe(activeId);
    expect(useCifraStore.getState().stageAutoScrollBeat).toBe(0);

    // Enter fullscreen by tapping the sheet -> discreet bottom-left Auto-Scroll pill appears!
    fireEvent.click(screen.getByTestId('stage-sheet-area'));
    expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('true');
    const fsBtn = screen.getByTestId('stage-fullscreen-line-ctrl');
    expect(fsBtn).toBeTruthy();

    // Tapping the pill toggles Auto-Scroll WITHOUT leaving fullscreen
    fireEvent.click(fsBtn);
    expect(useCifraStore.getState().stageAutoScrollActive).toBe(true);
    expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('true');
    fireEvent.click(fsBtn);
    expect(useCifraStore.getState().stageAutoScrollActive).toBe(false);
  });

  it('Wave 2: mobile Undo/Redo, MobileChordBar collision guard & collapse, inline touch controls, 1-octave phone piano, touch scroll vs tap, and native Share export', () => {
    render(<App />);

    // 1. Mobile top header has 1-tap Undo & Redo buttons
    const mobileUndo = screen.getByTestId('mobile-undo-btn') as HTMLButtonElement;
    const mobileRedo = screen.getByTestId('mobile-redo-btn') as HTMLButtonElement;
    expect(mobileUndo.disabled).toBe(true);

    act(() => {
      useCifraStore.getState().appendCharToCurrentSlot('G');
    });
    expect(mobileUndo.disabled).toBe(false);
    fireEvent.click(mobileUndo);
    expect(mobileRedo.disabled).toBe(false);
    fireEvent.click(mobileRedo);

    // 2. MobileChordBar can collapse & re-expand cleanly
    expect(screen.getByTestId('mobile-chord-bar')).toBeTruthy();
    fireEvent.click(screen.getByTestId('mobile-chord-bar-collapse'));
    expect(screen.queryByTestId('mobile-chord-bar')).toBeNull();
    fireEvent.click(screen.getByTestId('mobile-chord-bar-expand'));
    expect(screen.getByTestId('mobile-chord-bar')).toBeTruthy();

    // 3. Inline text editor hides MobileChordBar, uses >=16px mobile font, and provides touch position toggle + commit
    act(() => {
      useCifraStore.getState().startInlineTextEdit();
    });
    expect(screen.queryByTestId('mobile-chord-bar')).toBeNull();
    const inlineInput = screen.getByPlaceholderText('Texto na pauta...');
    expect(inlineInput.className).toContain('text-[16px]');
    fireEvent.change(inlineInput, { target: { value: 'Bossa suave' } });

    const posToggle = screen.getByTestId('inline-text-pos-toggle');
    expect(useCifraStore.getState().inlineTextEdit?.position).toBe('above');
    fireEvent.click(posToggle);
    expect(useCifraStore.getState().inlineTextEdit?.position).toBe('below');
    fireEvent.click(screen.getByTestId('inline-text-commit-btn'));
    expect(useCifraStore.getState().inlineTextEdit).toBeNull();
    const savedAnn = useCifraStore.getState().getActiveSong().measures[0].annotations.find(
      (a) => a.text === 'Bossa suave',
    );
    expect(savedAnn?.position).toBe('below');
    expect(screen.getByTestId('mobile-chord-bar')).toBeTruthy();

    // 4. Touch drag on SVG slot (> 10px) does NOT move cursor (preserves native vertical scroll), while clean tap DOES
    act(() => {
      useCifraStore.getState().setCursor({ measureIndex: 0, slotIndex: 0 });
    });
    const measure2Rect = document.querySelector('[data-slot-measure="2"]') as Element;
    expect(measure2Rect).toBeTruthy();

    // Simulated vertical scroll gesture starting on measure 2
    fireEvent.pointerDown(measure2Rect, {
      button: 0,
      pointerId: 77,
      pointerType: 'touch',
      clientX: 120,
      clientY: 200,
    });
    fireEvent.pointerMove(window, {
      pointerId: 77,
      pointerType: 'touch',
      clientX: 120,
      clientY: 160,
    });
    fireEvent.pointerUp(window, {
      pointerId: 77,
      pointerType: 'touch',
      clientX: 120,
      clientY: 160,
    });
    expect(useCifraStore.getState().cursor.measureIndex).toBe(0);

    // Clean stationary touch tap on measure 2 moves cursor to measure 2
    fireEvent.pointerDown(measure2Rect, {
      button: 0,
      pointerId: 78,
      pointerType: 'touch',
      clientX: 120,
      clientY: 200,
    });
    fireEvent.pointerUp(window, {
      pointerId: 78,
      pointerType: 'touch',
      clientX: 121,
      clientY: 201,
    });
    expect(useCifraStore.getState().cursor.measureIndex).toBe(2);

    // 5. StaffDock hides MobileChordBar and switches Virtual Piano to 1 octave on narrow phone (< 640px)
    const origInnerWidth = window.innerWidth;
    try {
      Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
      act(() => {
        window.dispatchEvent(new Event('resize'));
        useCifraStore.getState().startStaffEdit();
        useCifraStore.getState().toggleStaffVirtualPiano();
      });
      expect(screen.queryByTestId('mobile-chord-bar')).toBeNull();
      const piano = screen.getByTestId('staff-virtual-piano');
      expect(piano.getAttribute('data-octaves')).toBe('1');

      Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(screen.getByTestId('staff-virtual-piano').getAttribute('data-octaves')).toBe('2');

      act(() => {
        useCifraStore.getState().closeStaffEdit();
      });
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true });
    }

    // 6. Native mobile export uses Web Share API with File when available
    const nativeSpy = vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    const shareMock = vi.fn().mockResolvedValue(undefined);
    const canShareMock = vi.fn().mockReturnValue(true);
    const origShare = navigator.share;
    const origCanShare = navigator.canShare;
    Object.defineProperty(navigator, 'share', { value: shareMock, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: canShareMock, configurable: true });
    try {
      triggerDownload('{"ok":true}', 'Musica.cifra', 'application/json');
      expect(canShareMock).toHaveBeenCalledTimes(1);
      expect(shareMock).toHaveBeenCalledTimes(1);
      const shareArg = shareMock.mock.calls[0][0] as { files?: File[]; title?: string };
      expect(shareArg.title).toBe('Musica.cifra');
      expect(shareArg.files?.[0]?.name).toBe('Musica.cifra');
    } finally {
      nativeSpy.mockRestore();
      Object.defineProperty(navigator, 'share', { value: origShare, configurable: true });
      Object.defineProperty(navigator, 'canShare', { value: origCanShare, configurable: true });
    }
  });

  it('Wave 3: Stage paper themes (white/warm/dark), MediaSession metadata & handlers, single-page haptic turn, and one-time touch zones hint', () => {
    localStorage.removeItem('cifra_single_page_hint_seen_v1');

    // Mock MediaSession + vibrate + touch coarse pointer
    const setActionHandlerMock = vi.fn();
    const mediaSessionMock: {
      metadata: unknown;
      playbackState: string;
      setActionHandler: typeof setActionHandlerMock;
    } = {
      metadata: null,
      playbackState: 'none',
      setActionHandler: setActionHandlerMock,
    };
    const vibrateMock = vi.fn();
    const origMediaSession = Object.getOwnPropertyDescriptor(navigator, 'mediaSession');
    const origVibrate = Object.getOwnPropertyDescriptor(navigator, 'vibrate');
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(navigator, 'mediaSession', {
      value: mediaSessionMock,
      configurable: true,
    });
    Object.defineProperty(navigator, 'vibrate', {
      value: vibrateMock,
      configurable: true,
    });
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('hover: none') && query.includes('pointer: coarse'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      render(<App />);

      // MediaSession registered transport handlers
      expect(setActionHandlerMock).toHaveBeenCalledWith('play', expect.any(Function));
      expect(setActionHandlerMock).toHaveBeenCalledWith('pause', expect.any(Function));
      expect(setActionHandlerMock).toHaveBeenCalledWith('nexttrack', expect.any(Function));

      // Add a page break so the song has 2 pages, then enter Visualization Mode
      act(() => {
        const st = useCifraStore.getState();
        st.togglePageBreakAfter(3);
        if (!st.focusMode) st.toggleFocusMode();
      });

      // Open Stage layout popover & switch paper theme to Quente, then Noturno
      fireEvent.click(screen.getByTestId('stage-page-layout-btn'));
      fireEvent.click(screen.getByTestId('stage-paper-theme-warm'));
      expect(useSettingsStore.getState().stagePaperTheme).toBe('warm');
      expect(screen.getAllByTestId('sheet-page')[0].getAttribute('data-paper-theme')).toBe('warm');

      fireEvent.click(screen.getByTestId('stage-paper-theme-dark'));
      expect(useSettingsStore.getState().stagePaperTheme).toBe('dark');
      expect(screen.getAllByTestId('sheet-page')[0].getAttribute('data-paper-theme')).toBe('dark');

      // Switch to "Em linha" -> dark paper theme applies there too!
      fireEvent.click(screen.getByTestId('stage-layout-opt-line'));
      expect(screen.getByTestId('sheet-page').getAttribute('data-paper-theme')).toBe('dark');

      // Switch to "1 página por vez" -> one-time touch hint appears on 2+ page song!
      fireEvent.click(screen.getByTestId('stage-layout-opt-single'));
      expect(screen.getByTestId('single-page-touch-hint')).toBeTruthy();

      // Clicking right side of stage-sheet-area turns page & triggers subtle haptic pulse
      const stageArea = screen.getByTestId('stage-sheet-area');
      vi.spyOn(stageArea, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 400,
        bottom: 700,
        width: 400,
        height: 700,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      fireEvent.click(stageArea, { clientX: 350, clientY: 300 });
      expect(useCifraStore.getState().stageCurrentPage).toBe(1);
      expect(vibrateMock).toHaveBeenCalledWith(12);

      // Returning to Editor Mode keeps paper crisp white (theme is stage-only, never affects Editor or PDF)
      act(() => {
        useCifraStore.getState().toggleFocusMode();
      });
      expect(screen.getAllByTestId('sheet-page')[0].getAttribute('data-paper-theme')).toBe('white');
    } finally {
      window.matchMedia = origMatchMedia;
      if (origMediaSession) {
        Object.defineProperty(navigator, 'mediaSession', origMediaSession);
      } else {
        delete (navigator as unknown as { mediaSession?: unknown }).mediaSession;
      }
      if (origVibrate) {
        Object.defineProperty(navigator, 'vibrate', origVibrate);
      } else {
        delete (navigator as unknown as { vibrate?: unknown }).vibrate;
      }
      localStorage.removeItem('cifra_single_page_hint_seen_v1');
    }
  });

  it('StageViewBar uses non-overlapping 2-row mobile grid & Sidebar opens progressively in 2 frames with WeakMap-cached indexes', () => {
    // 1. Verify WeakMap caches return identical references across remounts (O(1) reopen)
    const initialState = useCifraStore.getState();
    expect(getLibrarySongIndex(initialState.songs)).toBe(getLibrarySongIndex(initialState.songs));
    expect(partitionSetlistsForDisplay(initialState.setlists)).toBe(
      partitionSetlistsForDisplay(initialState.setlists),
    );
    expect(buildSongSetlistMap(initialState.setlists)).toBe(
      buildSongSetlistMap(initialState.setlists),
    );

    // 2. Build a 120-song setlist to exercise large-library mobile Sidebar open
    const baseSong = initialState.songs[0];
    const manySongs = Array.from({ length: 120 }, (_, i) => ({
      ...baseSong,
      id: `bulk_song_${i + 1}`,
      meta: { ...baseSong.meta, title: `Samba ${String(i + 1).padStart(3, '0')}` },
    }));
    const bigSetlist = {
      ...initialState.setlists[0],
      id: 'sl_big',
      name: 'Show Completo',
      collapsed: false,
      entries: manySongs.map((s) => ({ songId: s.id })),
    };

    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    try {
      useCifraStore.setState({
        setlists: [bigSetlist],
        songs: manySongs,
        activeSetlistId: 'sl_big',
        activeSongId: manySongs[21].id,
        focusMode: true,
      });

      render(<App />);

      // Verify StageViewBar uses clean 2-row mobile/tablet-portrait grid (switches to 1-row at 820px to prevent 768px overlap!)
      const topBarGrid = screen.getByTestId('stage-top-bar-grid');
      expect(topBarGrid.className).toContain('grid-cols-[auto_minmax(0,1fr)_auto]');
      expect(topBarGrid.className).toContain('min-[820px]:flex');

      const navZone = screen.getByTestId('stage-nav-zone');
      expect(navZone.className).toContain('col-start-2');
      expect(navZone.className).toContain('row-start-1');
      expect(navZone.className).not.toContain('order-last');

      const titleSlot = screen.getByTestId('stage-title-slot');
      expect(titleSlot.className).toContain('flex-1');
      expect(titleSlot.className).toContain('min-w-0');

      const toolsRow = screen.getByTestId('stage-mobile-tools-row');
      expect(toolsRow.className).toContain('col-span-3');
      expect(toolsRow.className).toContain('row-start-2');
      expect(toolsRow.className).toContain('min-[820px]:contents');

      // Frame 1: Sidebar mounts at most 24 song cards synchronously (instant open, zero freeze!)
      const frame1Cards = document.querySelectorAll('[data-setlist-card="true"]');
      expect(frame1Cards.length).toBe(24);

      // Frame 2 (rAF flush): hydrates smoothly to full page size (60)
      act(() => {
        const pending = rafQueue.splice(0, rafQueue.length);
        for (const cb of pending) cb(16);
      });
      const frame2Cards = document.querySelectorAll('[data-setlist-card="true"]');
      expect(frame2Cards.length).toBe(60);

      // Mobile drawer overlay scrim does not apply expensive backdrop-blur over the SVG sheet
      const sidebarPanel = screen.getByTestId('stage-sidebar-panel');
      expect(sidebarPanel.innerHTML).not.toContain('backdrop-blur-[1px]');
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it('Android fixes: clicking SVG inside Stage UpdateCheckButton never triggers fullscreen, portrait toolbar includes Update button, and landscape phone uses compact layout', () => {
    // 1. Viewport classifier keeps portrait & landscape phones compact, while preserving tablets & desktop
    expect(isCompactViewportSize(360, 800)).toBe(true);
    expect(isCompactViewportSize(850, 390)).toBe(true);
    expect(isLandscapePhoneSize(850, 390)).toBe(true);
    expect(isCompactViewportSize(768, 1024)).toBe(false);
    expect(isCompactViewportSize(1024, 768)).toBe(false);
    expect(isCompactViewportSize(1280, 800)).toBe(false);

    const origW = window.innerWidth;
    const origH = window.innerHeight;
    try {
      // 2. Landscape phone (850x390): Editor uses compact single-row toolbar, no docked sidebar/inspector, collapsed chord bar + shared audio pill
      Object.defineProperty(window, 'innerWidth', { value: 850, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: 390, configurable: true });

      render(<App />);

      expect(screen.getByTestId('editor-toolbar').getAttribute('data-compact-mode')).toBe('true');
      expect(screen.queryByTestId('editor-sidebar-panel')).toBeNull();
      expect(screen.queryByTestId('editor-inspector-panel')).toBeNull();
      expect(screen.getByTestId('mobile-chord-bar-collapsed')).toBeTruthy();
      expect(screen.getByTestId('mobile-player-toggle')).toBeTruthy();

      // Portrait phone (360x800): Drive & Update float cleanly at top-right of page area (same as Stage Mode),
      // keeping mobile Toolbar ultra-compact and PlayerDock uses compact 2-row popovers
      Object.defineProperty(window, 'innerWidth', { value: 360, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      const editorFloating = screen.getByTestId('editor-floating-status');
      expect(within(editorFloating).getByTestId('update-check-btn-floating')).toBeTruthy();
      expect(within(editorFloating).getByTestId('google-sync-login-btn')).toBeTruthy();

      // Expand mobile PlayerDock on portrait phone -> check compact popovers (Fonte + Mais) & inline collapse
      fireEvent.click(screen.getByTestId('mobile-player-toggle'));
      fireEvent.click(screen.getByTestId('player-mobile-source-btn'));
      expect(screen.getByTestId('player-source-popover')).toBeTruthy();
      fireEvent.click(screen.getByTestId('player-mobile-more-btn'));
      expect(screen.queryByTestId('player-source-popover')).toBeNull();
      expect(screen.getByTestId('player-more-popover')).toBeTruthy();
      fireEvent.click(screen.getByTestId('player-mobile-collapse-btn'));
      expect(screen.getByTestId('mobile-player-toggle')).toBeTruthy();

      // 3. Visualization Mode: clicking directly on the inner <svg> icon of UpdateCheckButton opens popover WITHOUT triggering fullscreen!
      act(() => {
        useCifraStore.getState().toggleFocusMode();
      });
      expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('false');
      const floatingUpdateBtn = screen.getByTestId('update-check-btn-floating');
      const innerSvg = floatingUpdateBtn.querySelector('svg');
      expect(innerSvg).toBeTruthy();
      fireEvent.click(innerSvg!);
      expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('false');
      expect(screen.getByTestId('update-check-popover')).toBeTruthy();

      // Clicking inside the popover also does NOT trigger fullscreen
      fireEvent.click(screen.getByTestId('update-check-popover'));
      expect(screen.getByTestId('stage-root').getAttribute('data-fullscreen')).toBe('false');

      // 4. Pass 1-3 visual fixes: StageViewBar z-40 paints popovers cleanly above floating z-20 buttons,
      //    dark paper applies filter to inner SVG (no white halo on outer box),
      //    tablet portrait gets tablet-sidebar-toggle, and compact Ferramentas auto-closes on StaffDock open
      expect(screen.getByTestId('stage-top-bar').className).toContain('z-40');
      fireEvent.click(screen.getByTestId('stage-page-layout-btn'));
      fireEvent.click(screen.getByTestId('stage-paper-theme-dark'));
      const darkPage = screen.getAllByTestId('sheet-page')[0];
      expect(darkPage.className).not.toContain('invert(');
      expect(darkPage.querySelector('svg')?.getAttribute('class') ?? '').toContain('invert(');
      // Reset back to white paper
      fireEvent.click(screen.getByTestId('stage-paper-theme-white'));

      // Return to Editor on 850x390 landscape phone: open Ferramentas -> open StaffDock -> Ferramentas auto-collapses!
      Object.defineProperty(window, 'innerWidth', { value: 850, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: 390, configurable: true });
      act(() => {
        window.dispatchEvent(new Event('resize'));
        useCifraStore.getState().toggleFocusMode();
      });
      const toolsBtn = screen.getByTestId('mobile-tools-toggle');
      fireEvent.click(toolsBtn);
      expect(toolsBtn.getAttribute('aria-expanded')).toBe('true');
      fireEvent.click(screen.getByTestId('staff-toolbar-btn'));
      expect(toolsBtn.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(screen.getByTestId('staff-close-btn'));

      // Tablet portrait (768x1024): tablet-sidebar-toggle is present & toggles sidebarOpen
      Object.defineProperty(window, 'innerWidth', { value: 768, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: 1024, configurable: true });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      const tabletSidebarBtn = screen.getByTestId('tablet-sidebar-toggle');
      expect(useCifraStore.getState().sidebarOpen).toBe(true);
      fireEvent.click(tabletSidebarBtn);
      expect(useCifraStore.getState().sidebarOpen).toBe(false);
      fireEvent.click(tabletSidebarBtn);
      expect(useCifraStore.getState().sidebarOpen).toBe(true);
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true });
    }
  });

  it('Line mode omits header, preserves position on auto-scroll pause (even with synced audio), supports 1..4-bar count-in, uses richer warm paper, and Sidebar remembers tab, scroll & expanded folders across close/reopen', () => {
    let nowMs = 1000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    let rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafQueue = rafQueue.filter((item) => item.id !== id);
    });
    const flushRaf = (ms: number) => {
      nowMs = ms;
      const pending = rafQueue.splice(0, rafQueue.length);
      for (const item of pending) item.cb(ms);
    };

    try {
      // Attach audio + syncMap (120 BPM) to song[0] to reproduce the exact pause-reset bug!
      const st0 = useCifraStore.getState();
      const s0 = st0.songs[0];
      const syncedSong = {
        ...s0,
        meta: { ...s0.meta, bpm: 120, timeSignature: { beats: 2, beatType: 4 } },
        audio: {
          url: '',
          sourceType: 'local' as const,
          localFileName: 'o-mar.mp3',
          syncMap: {
            mode: 'per-bar' as const,
            anchorUnrolledIndex: 0,
            anchorBeat: 1,
            latencyOffsetMs: 0,
            timestampsMs: [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000],
          },
        },
      };
      useCifraStore.setState({
        songs: [syncedSong, ...st0.songs.slice(1)],
        focusMode: true,
        audioRuntime: {
          ...st0.audioRuntime,
          isPlaying: false,
          currentTimeMs: 0,
          durationMs: 30000,
        },
      });

      const { container } = render(<App />);
      flushRaf(1016);

      // 1. Switch to "Em linha" + "Quente" paper + enable 3-bar count-in
      fireEvent.click(screen.getByTestId('stage-page-layout-btn'));
      fireEvent.click(screen.getByTestId('stage-layout-opt-line'));
      fireEvent.click(screen.getByTestId('stage-line-settings-toggle'));
      fireEvent.click(screen.getByTestId('stage-line-countin-toggle'));
      expect(screen.getByTestId('stage-line-countin-bars-selector')).toBeTruthy();
      fireEvent.click(screen.getByTestId('stage-line-countin-bars-3'));
      expect(useSettingsStore.getState().stageLineCountInBars).toBe(3);

      fireEvent.click(screen.getByTestId('stage-paper-theme-warm'));
      fireEvent.click(screen.getByTestId('stage-page-layout-btn'));

      // Check 1: Single-line strip omits title/composer/arranger header
      const stripSvgTexts = Array.from(
        screen.getByTestId('stage-line-strip').querySelectorAll('svg text'),
      ).map((el) => el.textContent);
      expect(stripSvgTexts).not.toContain('O Mar Serenou');
      expect(stripSvgTexts).not.toContain('Clara Nunes');

      // Check 4: Warm paper uses warmer brightness-first yellow-cream filter
      const warmPage = screen.getByTestId('sheet-page');
      expect(warmPage.getAttribute('data-paper-theme')).toBe('warm');
      const warmSvgClass = warmPage.querySelector('svg')?.getAttribute('class') ?? '';
      expect(warmSvgClass).toContain('brightness(0.78)_sepia(0.52)_saturate(1.42)');

      // Check 3: 3-bar count-in in 2/4 (= 6 beats at 120 BPM = 500ms/beat) displays bar/total + beat
      const autoScrollBtn = screen.getByTestId('stage-autoscroll-btn');
      fireEvent.click(autoScrollBtn);
      expect(useCifraStore.getState().stageAutoScrollCountInBar).toBe(1);
      expect(useCifraStore.getState().stageAutoScrollCountInBeat).toBe(1);
      expect(useCifraStore.getState().stageAutoScrollCountInTotalBars).toBe(3);
      expect(screen.getByTestId('stage-line-countin-bar').textContent).toBe('1/3');

      // Advance 1.1s (2.2 beats in 2/4 -> Bar 2, Beat 1!)
      act(() => {
        flushRaf(1000 + 1100);
      });
      expect(useCifraStore.getState().stageAutoScrollCountInBar).toBe(2);
      expect(useCifraStore.getState().stageAutoScrollCountInBeat).toBe(1);

      // Advance past all 3 bars (6 beats = 3000ms) -> count-in ends and scrolling begins!
      act(() => {
        flushRaf(1000 + 3050);
      });
      expect(useCifraStore.getState().stageAutoScrollCountInBeat).toBeNull();
      expect(screen.queryByTestId('stage-line-countin')).toBeNull();

      // Scroll forward across several rAF ticks (~2s at 120 BPM -> ~4 beats)
      for (let t = 4150; t <= 6150; t += 100) {
        act(() => {
          flushRaf(t);
        });
      }
      const beatBeforePause = useCifraStore.getState().stageAutoScrollBeat;
      expect(beatBeforePause).toBeGreaterThan(2);
      const trackBeforePause = screen.getByTestId('stage-line-track').style.transform;

      // Check 2: PAUSE Auto-Scroll -> MUST stay right where it stopped (NEVER reset to 0 even though audio is at 0ms!)
      fireEvent.click(autoScrollBtn);
      act(() => {
        flushRaf(6200);
      });
      expect(useCifraStore.getState().stageAutoScrollActive).toBe(false);
      expect(useCifraStore.getState().stageAutoScrollBeat).toBeGreaterThanOrEqual(beatBeforePause);
      expect(screen.getByTestId('stage-line-track').style.transform).toBe(trackBeforePause);
      // StageMiniPlayer stays on the virtual paused timeline (not snapped back to 0:00 audio slider)
      expect(screen.getByLabelText('Progresso do auto-scroll')).toBeTruthy();

      // Manual Restart button returns cleanly to beat 0
      fireEvent.click(screen.getByLabelText('Voltar ao começo'));
      expect(useCifraStore.getState().stageAutoScrollBeat).toBe(0);

      // Check 5: Sidebar remembers active tab ("Todas as músicas"), scroll position, and collapsed setlists across close/reopen!
      const stageSidebarBtn = screen.getByTestId('stage-sidebar-toggle');
      if (!screen.queryByTestId('stage-sidebar-panel')) {
        fireEvent.click(stageSidebarBtn);
        act(() => flushRaf(6300));
      }
      // Collapse first setlist in Setlists tab, then switch to "Todas as músicas" and scroll down
      const firstSetlistId = useCifraStore.getState().setlists[0].id;
      act(() => {
        useCifraStore.getState().toggleSetlistCollapse(firstSetlistId);
      });
      expect(useCifraStore.getState().setlists[0].collapsed).toBe(true);

      const allSongsTabBtn = within(screen.getByTestId('sidebar-panel')).getByText(/Todas as músicas/i);
      fireEvent.click(allSongsTabBtn);
      act(() => flushRaf(6350));
      expect(useSettingsStore.getState().sidebarTab).toBe('all');

      const allScroller = screen.getByTestId('sidebar-all-songs-scroll');
      allScroller.scrollTop = 240;
      fireEvent.scroll(allScroller);
      expect(useSettingsStore.getState().sidebarAllSongsScrollTop).toBe(240);

      // Close Sidebar completely (unmounts Sidebar!)
      fireEvent.click(stageSidebarBtn);
      expect(screen.queryByTestId('sidebar-panel')).toBeNull();

      // Reopen Sidebar -> opens directly in "Todas as músicas" with exact scrollTop=240 and setlist still collapsed!
      fireEvent.click(stageSidebarBtn);
      act(() => flushRaf(6450));
      expect(useSettingsStore.getState().sidebarTab).toBe('all');
      const reopenedAllScroller = screen.getByTestId('sidebar-all-songs-scroll');
      expect(reopenedAllScroller.scrollTop).toBe(240);
      expect(useCifraStore.getState().setlists[0].collapsed).toBe(true);
      expect(container).toBeTruthy();
    } finally {
      perfSpy.mockRestore();
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it('provides a synced volume button with slider popover in both Editor (PlayerDock) and Visualization (StageMiniPlayer) modes', () => {
    render(<App />);

    // 1. Editor Mode: open Volume popover in PlayerDock
    const editorVolBtn = screen.getByTestId('player-volume-btn');
    expect(useSettingsStore.getState().audioVolume).toBe(1);
    fireEvent.click(editorVolBtn);
    const editorPopover = screen.getByTestId('player-volume-popover');
    expect(within(editorPopover).getByTestId('player-volume-value').textContent).toBe('100%');

    // Click quick 50% detent inside popover -> updates setting to 0.5
    fireEvent.click(within(editorPopover).getByText('50%'));
    expect(useSettingsStore.getState().audioVolume).toBe(0.5);
    expect(within(editorPopover).getByTestId('player-volume-value').textContent).toBe('50%');

    // Toggle Mute -> goes to 0% ("Mudo"), then unmuting restores 50%!
    const muteBtn = within(editorPopover).getByTestId('player-volume-mute-btn');
    fireEvent.click(muteBtn);
    expect(useSettingsStore.getState().audioVolume).toBe(0);
    expect(within(editorPopover).getByTestId('player-volume-value').textContent).toBe('Mudo');
    fireEvent.click(muteBtn);
    expect(useSettingsStore.getState().audioVolume).toBe(0.5);

    // 2. Switch to Visualization Mode -> StageMiniPlayer shows the same volume and opens its own slider popover!
    act(() => {
      useCifraStore.getState().toggleFocusMode();
    });
    const stageVolBtn = screen.getByTestId('stage-volume-btn');
    expect(stageVolBtn.getAttribute('aria-label')).toContain('50%');
    fireEvent.click(stageVolBtn);
    const stagePopover = screen.getByTestId('stage-volume-popover');
    expect(within(stagePopover).getByTestId('stage-volume-value').textContent).toBe('50%');

    // Reset back to 100% via reset pill inside Visualization Mode popover
    fireEvent.click(within(stagePopover).getByTestId('stage-volume-reset-btn'));
    expect(useSettingsStore.getState().audioVolume).toBe(1);
    expect(within(stagePopover).getByTestId('stage-volume-value').textContent).toBe('100%');
  });

  it('shows local storage usage (cifras & audios), 20 MB–2 GB audio cache slider (default 500 MB), and omits form highlighter controls in SettingsModal', async () => {
    render(<App />);
    fireEvent.click(screen.getByTestId('toolbar-settings-btn'));

    const modal = screen.getByTestId('settings-modal');
    expect(within(modal).getByTestId('settings-local-storage-section')).toBeTruthy();

    // Displays count and byte size for both Cifras and Áudios
    const songsUsage = within(modal).getByTestId('settings-local-songs-usage');
    const audioUsage = within(modal).getByTestId('settings-local-audio-usage');
    await act(async () => {
      await Promise.resolve();
    });
    const totalSongs = useCifraStore.getState().songs.length;
    expect(songsUsage.textContent).toContain(`${totalSongs}`);
    expect(songsUsage.textContent).toMatch(/KB|MB/);
    expect(audioUsage.textContent).toContain('0 áudios');

    // Default local audio limiter is 500 MB, slider spans 20 MB .. 2 GB
    expect(within(modal).getByTestId('settings-audio-limit-value').textContent).toBe('500 MB');
    const slider = within(modal).getByLabelText(
      'Limite de armazenamento local para áudios',
    ) as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '0' } });
    expect(useSettingsStore.getState().localAudioLimitMb).toBe(20);
    expect(within(modal).getByTestId('settings-audio-limit-value').textContent).toBe('20 MB');

    fireEvent.change(slider, { target: { value: slider.max } });
    expect(useSettingsStore.getState().localAudioLimitMb).toBe(2048);
    expect(within(modal).getByTestId('settings-audio-limit-value').textContent).toBe('2 GB');

    // Form highlighter controls are removed from SettingsModal (they live solely in Visualization Mode toolbar)
    expect(within(modal).queryByText(/Destaque de Símbolos de Forma/i)).toBeNull();
    expect(within(modal).queryByText('Amarelo')).toBeNull();
  });

  it('steps songs in Visualization Mode swipe & arrows using the exact active filters and sort order of "Todas as músicas" (including stable lastViewed navigation)', () => {
    render(<App />);

    // Add 3 Bossa Nova songs with distinct BPMs and 1 Samba song (excluded by genre filter)
    let idSlow = '';
    let idMid = '';
    let idFast = '';
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSong(null, 'Zebra Lenta', 'Bossa Nova');
      st.updateMeta({ composer: 'Tom Jobim', genre: 'Bossa Nova', bpm: 80 });
      idSlow = useCifraStore.getState().activeSongId;

      st.addSong(null, 'Água Rápida', 'Bossa Nova');
      st.updateMeta({ composer: 'Tom Jobim', genre: 'Bossa Nova', bpm: 150 });
      idFast = useCifraStore.getState().activeSongId;

      st.addSong(null, 'Meio Termo', 'Bossa Nova');
      st.updateMeta({ composer: 'Tom Jobim', genre: 'Bossa Nova', bpm: 115 });
      idMid = useCifraStore.getState().activeSongId;

      st.addSong(null, 'Fora do Filtro', 'Forró');
      st.updateMeta({ composer: 'Dominguinhos', genre: 'Forró', bpm: 120 });

      // Apply filter (artist = Tom Jobim) and sort by BPM descending -> expected order: [idFast (150), idMid (115), idSlow (80)]
      const settings = useSettingsStore.getState();
      settings.setSidebarTab('all');
      settings.setAllSongsFilterArtist('tom jobim');
      settings.setAllSongsSortBy('bpm');
      settings.setAllSongsSortDir('desc');

      // Open the first song from "Todas as músicas" (activeSetlistId = null) and enter Visualization Mode
      st.selectSong(idFast, null);
      st.toggleFocusMode();
    });

    // StageViewBar counter must show "1 / 3" (only the 3 filtered songs, NOT all songs in DB!)
    expect(screen.getByTestId('stage-title-slot').textContent).toContain('1 / 3');

    // Horizontal drag swipe left (next song) -> moves to idMid (115 BPM), NOT alphabetical!
    const stageArea = screen.getByTestId('stage-sheet-area');
    fireEvent.pointerDown(stageArea, { button: 0, pointerType: 'mouse', clientX: 300, clientY: 200 });
    fireEvent.pointerUp(stageArea, { button: 0, pointerType: 'mouse', clientX: 180, clientY: 202 });
    expect(useCifraStore.getState().activeSongId).toBe(idMid);
    expect(screen.getByTestId('stage-title-slot').textContent).toContain('2 / 3');

    // Swipe next again -> moves to idSlow (80 BPM)
    fireEvent.pointerDown(stageArea, { button: 0, pointerType: 'mouse', clientX: 300, clientY: 200 });
    fireEvent.pointerUp(stageArea, { button: 0, pointerType: 'mouse', clientX: 180, clientY: 202 });
    expect(useCifraStore.getState().activeSongId).toBe(idSlow);
    expect(screen.getByTestId('stage-title-slot').textContent).toContain('3 / 3');

    // Swipe previous -> returns to idMid
    fireEvent.pointerDown(stageArea, { button: 0, pointerType: 'mouse', clientX: 180, clientY: 200 });
    fireEvent.pointerUp(stageArea, { button: 0, pointerType: 'mouse', clientX: 300, clientY: 202 });
    expect(useCifraStore.getState().activeSongId).toBe(idMid);

    // Now test sortBy = 'lastViewed' (desc): swiping forward MUST walk [idSlow, idMid, idFast] without A <-> B ping-pong!
    act(() => {
      const settings = useSettingsStore.getState();
      settings.recordSongViewed(idFast, 1000);
      settings.recordSongViewed(idMid, 2000);
      settings.recordSongViewed(idSlow, 3000);
      settings.setAllSongsSortBy('lastViewed');
      settings.setAllSongsSortDir('desc');
      useCifraStore.getState().selectSong(idSlow, null);
    });

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(useCifraStore.getState().activeSongId).toBe(idMid);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(useCifraStore.getState().activeSongId).toBe(idFast);
  });

  it('provides Export menu in StageViewBar exporting single & setlist PDFs (and .cifra) with Visualization Mode key and form highlighter on white paper', async () => {
    const exportPdfSpy = vi
      .spyOn(pdfExporter, 'exportSongsToPdfBytes')
      .mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    const downloadSpy = vi.spyOn(pdfExporter, 'triggerDownload').mockImplementation(() => {});

    try {
      render(<App />);
      const initialSong = useCifraStore.getState().songs[0]; // "O Mar Serenou" in D
      const secondSong = useCifraStore.getState().songs[1];

      // Put Song 2 in setlist_1 with a setlist targetKey override, enter Visualization Mode,
      // transpose Song 1 +2 semitones (D -> E), and turn on orange form highlighter!
      act(() => {
        const st = useCifraStore.getState();
        st.setPlaylistEntryKey('setlist_1', secondSong.id, 'F');
        st.selectSong(initialSong.id, 'setlist_1');
        if (!st.focusMode) st.toggleFocusMode();
        st.setStageTranspose(2, false);
        useSettingsStore.getState().setFormHighlightColor('orange');
        useSettingsStore.getState().setStagePaperTheme('dark'); // PDF must stay white paper!
      });

      // Open Export popover in StageViewBar
      fireEvent.click(screen.getByTestId('stage-export-btn'));
      expect(screen.getByTestId('stage-export-popover')).toBeTruthy();

      // 1. Export single song PDF -> transposed to E + orange form highlighter!
      await act(async () => {
        fireEvent.click(screen.getByTestId('stage-export-pdf-btn'));
        await Promise.resolve();
      });
      expect(exportPdfSpy).toHaveBeenCalledTimes(1);
      const [singleSongs, , singleOpts] = exportPdfSpy.mock.calls[0];
      expect(singleSongs).toHaveLength(1);
      expect(getSongWrittenKey(singleSongs[0]).label).toBe('E');
      expect(singleSongs[0].measures[0].slots[0].rawText).toBe('E');
      expect(singleOpts?.formHighlightColor).toBe('orange');
      expect(singleOpts?.formHighlightGroups).toEqual({
        repeats: true,
        nav: true,
        voltasAndCounts: true,
      });
      // Original library song remains untouched in D!
      expect(getSongWrittenKey(useCifraStore.getState().songs[0]).label).toBe('D');

      // 2. Export Setlist PDF -> Song 1 in live Stage key (E), Song 2 in setlist targetKey (F), BOTH with orange highlighter!
      exportPdfSpy.mockClear();
      fireEvent.click(screen.getByTestId('stage-export-btn'));
      await act(async () => {
        fireEvent.click(screen.getByTestId('stage-export-setlist-pdf-btn'));
        await Promise.resolve();
      });
      expect(exportPdfSpy).toHaveBeenCalledTimes(1);
      const [setlistSongs, , setlistOpts] = exportPdfSpy.mock.calls[0];
      expect(setlistSongs.length).toBeGreaterThanOrEqual(2);
      expect(getSongWrittenKey(setlistSongs[0]).label).toBe('E');
      expect(getSongWrittenKey(setlistSongs[1]).label).toBe('F');
      expect(setlistOpts?.formHighlightColor).toBe('orange');

      // 3. Export single .cifra from StageViewBar -> carries live visualized key (E)
      downloadSpy.mockClear();
      fireEvent.click(screen.getByTestId('stage-export-btn'));
      fireEvent.click(screen.getByTestId('stage-export-cifra-btn'));
      expect(downloadSpy).toHaveBeenCalledTimes(1);
      const [cifraJson] = downloadSpy.mock.calls[0];
      expect(String(cifraJson)).toContain('"rawText": "E"');
    } finally {
      exportPdfSpy.mockRestore();
      downloadSpy.mockRestore();
    }
  });

  it('moves the orange cursor box directly between visual lines via ArrowDown/ArrowUp on a 6-bars-per-line sheet even when barsPerSystem is 4', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      st.addSong('setlist_1', 'Navegacao 6 Comp', 'Bossa Nova');
      const songId = useCifraStore.getState().activeSongId;
      useCifraStore.setState((s) => ({
        songs: s.songs.map((x) =>
          x.id === songId
            ? {
                ...x,
                meta: { ...x.meta, barsPerSystem: 4, measureWidthScale: 0.66, breakOnSection: false },
                measures: Array.from({ length: 18 }, (_, idx) => ({
                  ...x.measures[0],
                  id: `m_nav6_${idx}`,
                  section: undefined,
                  lineBreakAfter: undefined,
                  slots: [1, 2, 3, 4].map((beat) => ({
                    id: `s_nav6_${idx}_${beat}`,
                    beat,
                    rawText: '',
                  })),
                })),
              }
            : x,
        ),
      }));
      useCifraStore.getState().setCursor({ measureIndex: 2, slotIndex: 0 });
    });

    // ArrowDown jumps to measure 8 (row 1, col 2), NOT measure 6 (+4)!
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 8, slotIndex: 0 });

    // ArrowDown again jumps to measure 14 (row 2, col 2)
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 14, slotIndex: 0 });

    // ArrowUp jumps back to measure 8, then measure 2
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 8, slotIndex: 0 });
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 2, slotIndex: 0 });
  });

  it('creates new song with last edited song genre and creates new setlist at the top in active rename mode', () => {
    render(<App />);
    act(() => {
      const st = useCifraStore.getState();
      if (st.focusMode) st.toggleFocusMode();
      // Edit a song with genre 'Jazz'
      st.selectSong('song_rascunho_linear');
      st.updateMeta({ genre: 'Jazz' });
      // View a Samba song without editing it
      st.selectSong('song_o_mar_serenou');
    });

    // Click "+ Nova Música" in Sidebar -> new song inherits 'Jazz' from the last edited song
    fireEvent.click(screen.getByTitle('Nova Música'));
    expect(useCifraStore.getState().getActiveSong().meta.genre).toBe('Jazz');

    // Switch to "Todas as músicas" tab, then click "Nova Setlist"
    fireEvent.click(screen.getByRole('tab', { name: /Todas as músicas/i }));
    fireEvent.click(screen.getByTitle('Nova Setlist'));

    // New setlist is at the top of the list (order 0) AND its rename input is immediately mounted & focused!
    const sortedAfterCreate = [...useCifraStore.getState().setlists].sort(
      (a, b) => a.order - b.order,
    );
    const createdSl = sortedAfterCreate[0];
    expect(createdSl.order).toBe(0);

    const renameInput = screen.getByLabelText(
      `Renomear setlist ${createdSl.name}`,
    ) as HTMLInputElement;
    expect(renameInput).toBeTruthy();
    expect(document.activeElement).toBe(renameInput);

    // Confirm it appears first in the rendered DOM active group
    const activeGroup = screen.getByTestId('setlists-active-group');
    expect(activeGroup.firstElementChild?.contains(renameInput)).toBe(true);

    // Typing a new name and pressing Enter commits the rename cleanly
    fireEvent.change(renameInput, { target: { value: 'Show Reveillon' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });

    const renamed = useCifraStore.getState().setlists.find((s) => s.id === createdSl.id)!;
    expect(renamed.name).toBe('Show Reveillon');
    expect(renamed.order).toBe(0);
    expect(screen.queryByLabelText(`Renomear setlist ${createdSl.name}`)).toBeNull();
  });
});
