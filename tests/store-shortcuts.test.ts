import { describe, expect, it, beforeEach } from 'vitest';
import { useCifraStore } from '../src/store/useCifraStore';
import { createDemoLibrary, createEmptyMeasure, getMeasureLineBreakState } from '../src/core/model/defaults';
import { computeSongSystemRows } from '../src/core/render/layoutEngine';
import {
  isSupportedAudioFile,
  buildLocalAudioSourceKey,
} from '../src/audio/localAudioPersistence';
import {
  parseCifraBundle,
  serializeSetlistBundle,
  serializeSongBundle,
} from '../src/core/export/cifraBundle';
import { loadLastActiveSongId, saveLastActiveSongId } from '../src/store/db';

describe('Ultra-fast writing shortcuts & smart section paste in store', () => {
  beforeEach(() => {
    const demo = createDemoLibrary();
    useCifraStore.setState({
      setlists: demo.setlists,
      songs: demo.songs,
      activeSongId: demo.songs[0].id,
      cursor: { measureIndex: 0, slotIndex: 0 },
      selection: null,
      ghostSectionPaste: null,
      undoStack: [],
      redoStack: [],
    });
  });

  it('supports %, x, w/G, n -> N.C. (and prose fallback), and contextual ":" repeat barlines', () => {
    const st = useCifraStore.getState();
    st.addSong('setlist_1', 'Teste Rápido', 'Samba');

    // Measure 0: D, Tab -> Measure 1: % (auto advances to Measure 2)
    useCifraStore.getState().setSlotText(0, 0, 'd');
    expect(useCifraStore.getState().getActiveSong().measures[0].slots[0].rawText).toBe('D');

    useCifraStore.getState().advanceMeasure(false);
    useCifraStore.getState().applyQuickOneBarRepeat();
    expect(useCifraStore.getState().getActiveSong().measures[1].repeatSymbol).toBe('one-bar');
    expect(useCifraStore.getState().cursor.measureIndex).toBe(2);

    // Measure 2: x -> two-bar repeat (//) and jumps to Measure 4
    useCifraStore.getState().applyQuickTwoBarRepeat();
    expect(useCifraStore.getState().getActiveSong().measures[2].repeatSymbol).toBe('two-bar');
    expect(useCifraStore.getState().cursor.measureIndex).toBe(4);

    // Measure 4, slot 0: n -> N.C., then typing 'o' reverts cleanly to "no" (never blocks prose!)
    useCifraStore.getState().applyQuickNoChord();
    expect(useCifraStore.getState().getActiveSong().measures[4].slots[0].rawText).toBe('N.C.');
    useCifraStore.getState().appendCharToCurrentSlot('o');
    expect(useCifraStore.getState().getActiveSong().measures[4].slots[0].rawText).toBe('no');

    // Contextual ':' on left half (slot 0) -> repeat-start; on right half (slot 1) -> repeat-end!
    useCifraStore.getState().setCursor({ measureIndex: 5, slotIndex: 0 });
    useCifraStore.getState().toggleContextualRepeatBarline();
    expect(useCifraStore.getState().getActiveSong().measures[5].leftBarline).toBe('repeat-start');

    useCifraStore.getState().setCursor({ measureIndex: 5, slotIndex: 1 });
    useCifraStore.getState().toggleContextualRepeatBarline();
    expect(useCifraStore.getState().getActiveSong().measures[5].rightBarline).toBe('repeat-end');
  });

  it('triggers Ghost Section Paste when repeating Alt+A and pastes entire section on Tab', () => {
    // Active song is O Mar Serenou where section [A] is measures 4..11
    useCifraStore.getState().setCursor({ measureIndex: 19, slotIndex: 0 });
    useCifraStore.getState().advanceMeasure(false); // appends Measure 20
    expect(useCifraStore.getState().cursor.measureIndex).toBe(20);

    // Pressing Alt+A on Measure 20 marks [A] and offers Ghost Preview of measures 4..11 (8 bars!)
    useCifraStore.getState().triggerSectionMarker('A');
    const ghost = useCifraStore.getState().ghostSectionPaste;
    expect(ghost).not.toBeNull();
    expect(ghost?.sectionLabel).toBe('A');
    expect(ghost?.sourceMeasures.length).toBe(8);

    // Pressing Tab materializes all 8 bars and moves cursor to Measure 28!
    useCifraStore.getState().acceptGhostSectionPaste();
    const song = useCifraStore.getState().getActiveSong();
    expect(song.measures[20].section).toBe('A');
    expect(song.measures[20].slots[0].rawText).toBe('D');
    expect(song.measures[21].slots[0].rawText).toBe('B7');
    expect(song.measures[22].slots[0].rawText).toBe('E-7');
    expect(useCifraStore.getState().cursor.measureIndex).toBe(28);
  });

  it('automatically appends equivalent measures when beat-sync taps exceed chart length', () => {
    const st = useCifraStore.getState();
    st.addSong('setlist_1', 'Sync Auto-Expand', 'Bossa Nova'); // 4/4, starts with 8 measures (32 beats)
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(8);

    // Record 37 per-beat taps (needs ceil(37/4) = 10 measures)
    useCifraStore.getState().setSyncTapMode('per-beat');
    for (let i = 0; i < 37; i++) {
      useCifraStore.getState().recordSyncTapNow(1000 + i * 500);
    }

    let song = useCifraStore.getState().getActiveSong();
    expect(song.measures.length).toBe(10);
    expect(song.measures[7].rightBarline).toBe('single');
    expect(song.measures[9].rightBarline).toBe('double');

    // Anchor to measure 4 (index 3): 3 prior measures (12 beats) + 37 beats = 49 beats -> 13 measures!
    useCifraStore.getState().anchorSyncToMeasure(3, 1);
    song = useCifraStore.getState().getActiveSong();
    expect(song.measures.length).toBe(13);
    expect(song.measures[12].rightBarline).toBe('double');

    // Following the final tap timestamp resolves cleanly onto measure 13 (index 12, beat 1)
    useCifraStore.getState().syncFollowTime(1000 + 36 * 500 + 50);
    expect(useCifraStore.getState().activeSyncPosition?.measureIndex).toBe(12);
    expect(useCifraStore.getState().activeSyncPosition?.beatNumber).toBe(1);

    // Switching to per-bar mode expands to cover all 37 bars starting at index 3 (3 + 37 = 40 measures)
    useCifraStore.getState().setSyncTapMode('per-bar');
    song = useCifraStore.getState().getActiveSong();
    expect(song.measures.length).toBe(40);
  });

  it('resyncs activeSyncPosition and cursor immediately upon resuming playback or enabling sync mode', () => {
    const st = useCifraStore.getState();
    st.addSong('setlist_1', 'Pause Resume Sync', 'Bossa Nova'); // 4/4
    useCifraStore.getState().setSyncTapMode('per-beat');
    // 16 beats = 4 measures (1000ms..8500ms, every 500ms)
    for (let i = 0; i < 16; i++) {
      useCifraStore.getState().recordSyncTapNow(1000 + i * 500);
    }

    // Set current audio time to measure 3, beat 1 (tapIndex 8 => 5000ms) while paused, then enable sync
    useCifraStore.getState().updateAudioRuntime({ currentTimeMs: 5050, isPlaying: false });
    useCifraStore.getState().setSyncMode('active');
    expect(useCifraStore.getState().activeSyncPosition?.measureIndex).toBe(2);
    expect(useCifraStore.getState().cursor.measureIndex).toBe(2);

    // While paused, user moves cursor to measure 0 to edit a chord
    useCifraStore.getState().setCursor({ measureIndex: 0, slotIndex: 0 });
    expect(useCifraStore.getState().cursor.measureIndex).toBe(0);

    // On resume (play at same beat 5060ms), force resync immediately snaps cursor & green box back to measure 3!
    useCifraStore.getState().updateAudioRuntime({ isPlaying: true, currentTimeMs: 5060 });
    useCifraStore.getState().syncFollowTime(5060, true);
    expect(useCifraStore.getState().activeSyncPosition?.measureIndex).toBe(2);
    expect(useCifraStore.getState().cursor.measureIndex).toBe(2);
  });

  it('fills only empty measures inside a multi-measure selection with % when applyQuickOneBarRepeat is triggered', () => {
    const st = useCifraStore.getState();
    st.addSong('setlist_1', 'Bulk % Fill', 'Bossa Nova'); // 8 empty measures

    // Put chords in bars 0, 3, and 6; leave bars 1, 2, 4, 5, 7 empty
    useCifraStore.getState().setSlotText(0, 0, 'CΔ7', false);
    useCifraStore.getState().setSlotText(3, 0, 'FΔ7', false);
    useCifraStore.getState().setSlotText(6, 0, 'G7', false);

    // Select bars 0..7 and click "%"
    useCifraStore.getState().setSelectionRange({ startMeasure: 0, endMeasure: 7 });
    useCifraStore.getState().applyQuickOneBarRepeat();

    const ms = useCifraStore.getState().getActiveSong().measures;
    expect(ms[0].slots[0].rawText).toBe('CΔ7');
    expect(ms[0].repeatSymbol).toBeUndefined();
    expect(ms[1].repeatSymbol).toBe('one-bar');
    expect(ms[2].repeatSymbol).toBe('one-bar');
    expect(ms[3].slots[0].rawText).toBe('FΔ7');
    expect(ms[3].repeatSymbol).toBeUndefined();
    expect(ms[4].repeatSymbol).toBe('one-bar');
    expect(ms[5].repeatSymbol).toBe('one-bar');
    expect(ms[6].slots[0].rawText).toBe('G7');
    expect(ms[6].repeatSymbol).toBeUndefined();
    expect(ms[7].repeatSymbol).toBe('one-bar');
  });

  it('unlocks eighth (2x) and sixteenth (4x) beat subdivisions only when a measure is stretched wide enough', () => {
    const st = useCifraStore.getState();
    st.addSong('setlist_1', 'Stretch Subdiv 2/4', 'Samba'); // 2/4 by default
    useCifraStore.getState().changeTimeSignature({ beats: 2, beatType: 4 });

    // Put a chord on beat 1 (slot 0) and beat 2 (slot 1)
    useCifraStore.getState().setSlotText(0, 0, 'Dm7', false);
    useCifraStore.getState().setSlotText(0, 1, 'G7', false);
    expect(useCifraStore.getState().getActiveSong().measures[0].slots).toHaveLength(2);

    // At default 1.0x width, trying to subdivide via ',' stays capped at 2 slots and shows toast
    useCifraStore.getState().setCursor({ measureIndex: 0, slotIndex: 0 });
    useCifraStore.getState().subdivideCurrentSlot();
    expect(useCifraStore.getState().getActiveSong().measures[0].slots).toHaveLength(2);
    expect(useCifraStore.getState().toastMessage).toBeTruthy();

    // Stretching to 1.55x unlocks 8th-note subdivisions -> 4 slots in 2/4, preserving beat 1 & 2 chords at slots 0 and 2!
    useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 1.55 }], true);
    let m0 = useCifraStore.getState().getActiveSong().measures[0];
    expect(m0.slots).toHaveLength(4);
    expect(m0.slots[0].rawText).toBe('Dm7');
    expect(m0.slots[2].rawText).toBe('G7');

    // Fill an eighth-note chord on "e" of beat 1
    useCifraStore.getState().setSlotText(0, 1, 'Em7', false);

    // Stretching to 2.5x unlocks 16th-note subdivisions -> 8 slots in 2/4, preserving Dm7, Em7, G7 at indices 0, 2, 4!
    useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 2.5 }], true);
    m0 = useCifraStore.getState().getActiveSong().measures[0];
    expect(m0.slots).toHaveLength(8);
    expect(m0.slots[0].rawText).toBe('Dm7');
    expect(m0.slots[2].rawText).toBe('Em7');
    expect(m0.slots[4].rawText).toBe('G7');

    // 5/4: 5 default slots -> stretched unlocks eighth-note grid (10 slots, 2 per beat), capped at 10 (5*4=20 > 12)!
    useCifraStore.getState().changeTimeSignature({ beats: 5, beatType: 4 });
    useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 1.0 }], false);
    useCifraStore.getState().setSlotText(0, 0, 'Cm7', false);
    useCifraStore.getState().setSlotText(0, 4, 'G7', false); // beat 5!
    expect(useCifraStore.getState().getActiveSong().measures[0].slots).toHaveLength(5);

    useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 1.6 }], true);
    m0 = useCifraStore.getState().getActiveSong().measures[0];
    expect(m0.slots).toHaveLength(10);
    expect(m0.slots.map((s) => s.beat)).toEqual([1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5]);
    expect(m0.slots[0].rawText).toBe('Cm7');
    expect(m0.slots[8].rawText).toBe('G7'); // beat 5 preserved cleanly at index 8!

    // Stretching 5/4 further to 2.8x stays cleanly at 10 slots (never exceeds 12 or drops beat 5!)
    useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 2.8 }], true);
    m0 = useCifraStore.getState().getActiveSong().measures[0];
    expect(m0.slots).toHaveLength(10);
    expect(m0.slots[8].rawText).toBe('G7');

    // 3/4: 3 default -> 6 (eighths) -> 12 (sixteenths, exact 12-chord cap!)
    useCifraStore.getState().changeTimeSignature({ beats: 3, beatType: 4 });
    useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 1.0 }], false);
    expect(useCifraStore.getState().getActiveSong().measures[0].slots).toHaveLength(3);
    useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 1.55 }], false);
    expect(useCifraStore.getState().getActiveSong().measures[0].slots).toHaveLength(6);
    useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 2.5 }], false);
    m0 = useCifraStore.getState().getActiveSong().measures[0];
    expect(m0.slots).toHaveLength(12);
    expect(m0.slots[0].beat).toBe(1);
    expect(m0.slots[11].beat).toBe(3.75);

    // 4/4 -> max 8 slots (eighths, since 4*4=16 > 12); 6/4 -> max 12 slots (eighths); 7/8 -> stays 7 slots (7*2=14 > 12)
    useCifraStore.getState().changeTimeSignature({ beats: 4, beatType: 4 });
    useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 2.8 }], false);
    expect(useCifraStore.getState().getActiveSong().measures[0].slots).toHaveLength(8);

    useCifraStore.getState().changeTimeSignature({ beats: 6, beatType: 4 });
    useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 2.8 }], false);
    expect(useCifraStore.getState().getActiveSong().measures[0].slots).toHaveLength(12);

    useCifraStore.getState().changeTimeSignature({ beats: 7, beatType: 8 });
    useCifraStore.getState().setMeasureWidthScales([{ measureIndex: 0, widthScale: 2.8 }], false);
    expect(useCifraStore.getState().getActiveSong().measures[0].slots).toHaveLength(7);
  });

  it('persists last active song ID and validates supported local audio extensions/keys', async () => {
    expect(isSupportedAudioFile({ name: 'samba.mp3', type: '' })).toBe(true);
    expect(isSupportedAudioFile({ name: 'choro.wav', type: 'audio/wav' })).toBe(true);
    expect(isSupportedAudioFile({ name: 'bossa.m4a', type: '' })).toBe(true);
    expect(isSupportedAudioFile({ name: 'partitura.pdf', type: 'application/pdf' })).toBe(false);

    const st = useCifraStore.getState();
    st.addSong('setlist_1', 'Segunda Música', 'Samba');
    const songs = useCifraStore.getState().songs;
    const targetId = songs[songs.length - 1].id;
    useCifraStore.getState().selectSong(targetId);
    expect(loadLastActiveSongId()).toBe(targetId);

    // Local audio source key distinguishes different songs & audio uploads cleanly
    const targetSong = {
      ...songs[songs.length - 1],
      audio: {
        sourceType: 'local' as const,
        url: 'choro.mp3',
        localFileName: 'choro.mp3',
        localAudioId: 'aud_123',
      },
    };
    expect(buildLocalAudioSourceKey(targetSong)).toBe(`local:${targetId}:aud_123`);
    saveLastActiveSongId(targetId);
    await useCifraStore.getState().initLibrary();
    expect(useCifraStore.getState().activeSongId).toBe(useCifraStore.getState().songs.some((s) => s.id === targetId) ? targetId : useCifraStore.getState().songs[0].id);
  });

  it('supports nominal vs transpositive key editing, playlist-only key overrides, and .cifra bundle round-trip import/export', () => {
    const st = useCifraStore.getState();
    const oMarId = 'song_o_mar_serenou';
    st.selectSong(oMarId, 'setlist_1');

    // Nominal key change relabels meta.key WITHOUT mutating written chords
    useCifraStore.getState().setSongWrittenKey('F', 'nominal');
    let activeSong = useCifraStore.getState().getActiveSong();
    expect(activeSong.meta.key).toBe('F');
    expect(activeSong.measures[0].slots[0].rawText).toBe('D');

    // Revert to Auto (D) and then transpose written chords to G
    useCifraStore.getState().setSongWrittenKey(undefined, 'nominal');
    expect(useCifraStore.getState().getActiveSong().meta.key).toBeUndefined();
    useCifraStore.getState().setSongWrittenKey('G', 'transpose');
    activeSong = useCifraStore.getState().getActiveSong();
    expect(activeSong.meta.key).toBe('G');
    expect(activeSong.measures[0].slots[0].rawText).toBe('G');

    // Set playlist-only key override on Setlist 1 (does NOT alter written G chords)
    useCifraStore.getState().setPlaylistEntryKey('setlist_1', oMarId, 'Bb');
    expect(useCifraStore.getState().getActiveSong().measures[0].slots[0].rawText).toBe('G');

    // Ensure we start in Editor Mode before entering Focus/Visualization Mode
    if (useCifraStore.getState().focusMode) {
      useCifraStore.getState().toggleFocusMode();
    }
    // Entering Focus/Visualization Mode from Setlist 1 auto-transposes live (+3 semitones G -> Bb)
    useCifraStore.getState().toggleFocusMode();
    expect(useCifraStore.getState().stageTransposeSemitones).toBe(3);
    expect(useCifraStore.getState().stagePreferFlat).toBe(true);
    useCifraStore.getState().toggleFocusMode();

    // Selecting the same song from "Todas as músicas" (activeSetlistId = null) opens in original written key
    useCifraStore.getState().selectSong(oMarId, null);
    useCifraStore.getState().toggleFocusMode();
    expect(useCifraStore.getState().stageTransposeSemitones).toBe(0);
    useCifraStore.getState().toggleFocusMode();

    // Export Setlist 1 as .cifra bundle and import into the same library -> preserves songs, entries & targetKey
    const state = useCifraStore.getState();
    const sl1 = state.setlists.find((s) => s.id === 'setlist_1')!;
    const bundleText = serializeSetlistBundle(sl1, state.songs);
    const parsedBundle = parseCifraBundle(bundleText);
    expect(parsedBundle.kind).toBe('setlist');
    expect(parsedBundle.setlists[0].entries?.some((e) => e.targetKey === 'Bb')).toBe(true);

    const beforeSongCount = state.songs.length;
    const beforeSlCount = state.setlists.length;
    useCifraStore.getState().importCifraBundle(bundleText);
    // Re-importing the same songs triggers duplicate conflict resolution -> choose "keep-both" for all!
    expect(useCifraStore.getState().pendingImportConflicts?.conflicts.length).toBe(sl1.entries!.length);
    useCifraStore.getState().resolveImportConflict('keep-both', true);
    expect(useCifraStore.getState().songs.length).toBe(beforeSongCount + sl1.entries!.length);
    expect(useCifraStore.getState().setlists.length).toBe(beforeSlCount + 1);
    const importedSl = useCifraStore.getState().setlists[useCifraStore.getState().setlists.length - 1];
    expect(importedSl.entries?.some((e) => e.targetKey === 'Bb')).toBe(true);

    // Single song bundle also parses cleanly
    const songJson = serializeSongBundle(useCifraStore.getState().getActiveSong());
    expect(parseCifraBundle(songJson).songs).toHaveLength(1);
  });

  it('auto-reverts mid-song time signature on the measure after a single- or multi-measure selection', () => {
    const st = useCifraStore.getState();
    st.selectSong('song_o_mar_serenou', 'setlist_1'); // 2/4 samba

    // 1. Single whole measure selected (measure 3 -> 3/4): measure 4 automatically reverts to 2/4
    st.setSelectionRange({ startMeasure: 3, endMeasure: 3 });
    useCifraStore.getState().setMeasureTimeSignature(3, { beats: 3, beatType: 4 });
    let measures = useCifraStore.getState().getActiveSong().measures;
    expect(measures[3].timeSignature).toEqual({ beats: 3, beatType: 4 });
    expect(measures[3].slots.length).toBe(3);
    expect(measures[4].timeSignature).toEqual({ beats: 2, beatType: 4 });
    expect(measures[4].slots.length).toBe(2);

    // Single Ctrl+Z undo reverts both the 3/4 and the automatic 2/4 restore atomically
    useCifraStore.getState().undo();
    measures = useCifraStore.getState().getActiveSong().measures;
    expect(measures[3].timeSignature).toBeUndefined();
    expect(measures[4].timeSignature).toBeUndefined();
    expect(measures[3].slots.length).toBe(2);

    // 2. Multiple selected measures (measures 5..7 -> 4/4): measure 5 gets 4/4, 6..7 inherit 4/4, measure 8 reverts to 2/4
    useCifraStore.getState().setSelectionRange({ startMeasure: 5, endMeasure: 7 });
    useCifraStore.getState().setMeasureTimeSignature(5, { beats: 4, beatType: 4 });
    measures = useCifraStore.getState().getActiveSong().measures;
    expect(measures[5].timeSignature).toEqual({ beats: 4, beatType: 4 });
    expect(measures[6].timeSignature).toBeUndefined();
    expect(measures[7].timeSignature).toBeUndefined();
    expect(measures[5].slots.length).toBe(4);
    expect(measures[6].slots.length).toBe(4);
    expect(measures[7].slots.length).toBe(4);
    expect(measures[8].timeSignature).toEqual({ beats: 2, beatType: 4 });
    expect(measures[8].slots.length).toBe(2);

    // Clearing the meter on the selected range cleans up BOTH measure 5 and the redundant revert on measure 8
    useCifraStore.getState().setMeasureTimeSignature(5, undefined);
    measures = useCifraStore.getState().getActiveSong().measures;
    expect(measures[5].timeSignature).toBeUndefined();
    expect(measures[8].timeSignature).toBeUndefined();
    expect(measures[5].slots.length).toBe(2);
    expect(measures[7].slots.length).toBe(2);

    // 3. Selecting measure 0 alone (index 0) applies 3/4 ONLY to measure 0 and restores 2/4 at measure 1
    useCifraStore.getState().setSelectionRange({ startMeasure: 0, endMeasure: 0 });
    useCifraStore.getState().setMeasureTimeSignature(0, { beats: 3, beatType: 4 });
    let song = useCifraStore.getState().getActiveSong();
    expect(song.meta.timeSignature).toEqual({ beats: 2, beatType: 4 });
    expect(song.measures[0].timeSignature).toEqual({ beats: 3, beatType: 4 });
    expect(song.measures[0].slots.length).toBe(3);
    expect(song.measures[1].timeSignature).toEqual({ beats: 2, beatType: 4 });
    expect(song.measures[1].slots.length).toBe(2);
    useCifraStore.getState().undo();

    // 4. Without selection (cursor only), changing measure 3 to 3/4 persists forward without inserting a revert at measure 4
    useCifraStore.getState().clearSelection();
    useCifraStore.getState().setMeasureTimeSignature(3, { beats: 3, beatType: 4 });
    measures = useCifraStore.getState().getActiveSong().measures;
    expect(measures[3].timeSignature).toEqual({ beats: 3, beatType: 4 });
    expect(measures[4].timeSignature).toBeUndefined();
    expect(measures[4].slots.length).toBe(3);
  });

  it('inserts new measure AFTER the selected measure, transfers lineBreakAfter (manual & suppressed), preserves auto section breaks, and supports single-step undo/redo', () => {
    const st = useCifraStore.getState();
    st.addSong('setlist_1', 'Teste Inserir Compasso', 'Bossa Nova');
    // Populate 4 measures: C, D, E, F
    ['C', 'D', 'E', 'F'].forEach((ch, idx) => {
      useCifraStore.getState().setSlotText(idx, 0, ch, false);
    });

    // 1. Insert in the middle (after measure 1 = "D")
    useCifraStore.getState().setCursor({ measureIndex: 1, slotIndex: 2 });
    useCifraStore.getState().insertMeasureAfter(1);
    let song = useCifraStore.getState().getActiveSong();
    expect(song.measures.slice(0, 5).map((m) => m.slots[0].rawText)).toEqual(['C', 'D', '', 'E', 'F']);
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 2, slotIndex: 0 });

    // Undo / Redo works atomically in 1 step
    useCifraStore.getState().undo();
    expect(useCifraStore.getState().getActiveSong().measures.slice(0, 4).map((m) => m.slots[0].rawText)).toEqual([
      'C',
      'D',
      'E',
      'F',
    ]);
    useCifraStore.getState().redo();
    expect(useCifraStore.getState().getActiveSong().measures.slice(0, 5).map((m) => m.slots[0].rawText)).toEqual([
      'C',
      'D',
      '',
      'E',
      'F',
    ]);
    useCifraStore.getState().undo();

    // 2. Insert after the LAST measure appends at the very end
    const lastIdx = useCifraStore.getState().getActiveSong().measures.length - 1;
    useCifraStore.getState().setSlotText(lastIdx, 0, 'G7', false);
    useCifraStore.getState().setCursor({ measureIndex: lastIdx, slotIndex: 0 });
    useCifraStore.getState().insertMeasureAfter(lastIdx);
    song = useCifraStore.getState().getActiveSong();
    expect(song.measures.length).toBe(lastIdx + 2);
    expect(song.measures[lastIdx].slots[0].rawText).toBe('G7');
    expect(song.measures[lastIdx + 1].slots[0].rawText).toBe('');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: lastIdx + 1, slotIndex: 0 });
    useCifraStore.getState().undo();

    // 3. Insert after a measure with MANUAL lineBreakAfter === true transfers the break to the newly inserted measure
    useCifraStore.getState().toggleLineBreakAfter(1);
    expect(useCifraStore.getState().getActiveSong().measures[1].lineBreakAfter).toBe(true);
    useCifraStore.getState().insertMeasureAfter(1);
    song = useCifraStore.getState().getActiveSong();
    expect(song.measures[1].slots[0].rawText).toBe('D');
    expect(song.measures[1].lineBreakAfter).toBeUndefined();
    expect(song.measures[2].slots[0].rawText).toBe('');
    expect(song.measures[2].lineBreakAfter).toBe(true);
    expect(getMeasureLineBreakState(song, 1).active).toBe(false);
    expect(getMeasureLineBreakState(song, 2).active).toBe(true);
    // Single undo restores the original manual break on measure 1
    useCifraStore.getState().undo();
    song = useCifraStore.getState().getActiveSong();
    expect(song.measures[1].lineBreakAfter).toBe(true);
    useCifraStore.getState().toggleLineBreakAfter(1); // clean up manual break

    // 4. Insert after a measure right BEFORE an automatic section break (measure 2 has section 'B')
    useCifraStore.getState().setCursor({ measureIndex: 2, slotIndex: 0 });
    useCifraStore.getState().triggerSectionMarker('B');
    song = useCifraStore.getState().getActiveSong();
    expect(getMeasureLineBreakState(song, 1)).toMatchObject({
      active: true,
      isAutoSectionBreak: true,
      sectionLabel: 'B',
    });
    useCifraStore.getState().insertMeasureAfter(1);
    song = useCifraStore.getState().getActiveSong();
    // New measure at index 2 sits before section [B] (now at index 3), inheriting the automatic break naturally
    expect(song.measures[1].lineBreakAfter).toBeUndefined();
    expect(song.measures[2].lineBreakAfter).toBeUndefined();
    expect(song.measures[3].section).toBe('B');
    expect(getMeasureLineBreakState(song, 1).active).toBe(false);
    expect(getMeasureLineBreakState(song, 2)).toMatchObject({
      active: true,
      isAutoSectionBreak: true,
      sectionLabel: 'B',
    });
    useCifraStore.getState().undo();

    // 5. Insert after a measure with SUPPRESSED automatic section break (lineBreakAfter === false before [B])
    useCifraStore.getState().toggleLineBreakAfter(1);
    expect(useCifraStore.getState().getActiveSong().measures[1].lineBreakAfter).toBe(false);
    expect(getMeasureLineBreakState(useCifraStore.getState().getActiveSong(), 1).active).toBe(false);
    useCifraStore.getState().insertMeasureAfter(1);
    song = useCifraStore.getState().getActiveSong();
    expect(song.measures[1].lineBreakAfter).toBeUndefined();
    expect(song.measures[2].lineBreakAfter).toBe(false);
    expect(song.measures[3].section).toBe('B');
    expect(getMeasureLineBreakState(song, 2).active).toBe(false);
    expect(getMeasureLineBreakState(song, 3).active).toBe(false);
  });

  it('auto-trims trailing empty measures when turning Sync mode off, preserving middle empty bars and non-chord content', () => {
    const st = useCifraStore.getState();
    const otherSongId = st.songs[0].id;
    st.addSong('setlist_1', 'Trim Trailing On Sync Off', 'Bossa Nova'); // 4/4, 8 empty bars
    const songId = useCifraStore.getState().activeSongId;

    // Write chords on bar 0 and bar 2 (leaving bar 1 empty in the middle!)
    useCifraStore.getState().setSlotText(0, 0, 'Cmaj7', false);
    useCifraStore.getState().setSlotText(2, 0, 'G7', false);

    // Attach a 12-bar per-bar syncMap (48 beats -> ensures 12 measures when Sync is enabled!)
    const active = useCifraStore.getState().getActiveSong();
    useCifraStore.setState((s) => ({
      songs: s.songs.map((x) =>
        x.id === active.id
          ? {
              ...x,
              audio: {
                sourceType: 'local' as const,
                url: '',
                syncMap: {
                  mode: 'per-bar' as const,
                  anchorUnrolledIndex: 0,
                  anchorBeat: 1,
                  latencyOffsetMs: 0,
                  timestampsMs: Array.from({ length: 12 }, (_, i) => i * 2000),
                },
              },
            }
          : x,
      ),
    }));

    // Enable Sync -> expands to 12 measures
    useCifraStore.getState().setSyncMode('active');
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(12);

    // Put cursor on an empty trailing bar (bar 10), then turn Sync OFF
    useCifraStore.getState().setCursor({ measureIndex: 10, slotIndex: 0 });
    useCifraStore.getState().setSyncMode('off');

    const afterOff = useCifraStore.getState().getActiveSong();
    // Trailing empty bars 3..11 removed! Middle empty bar 1 preserved! Last bar (index 2) gets double barline!
    expect(afterOff.measures.length).toBe(3);
    expect(afterOff.measures[0].slots[0].rawText).toBe('Cmaj7');
    expect(afterOff.measures[1].slots[0].rawText).toBe('');
    expect(afterOff.measures[2].slots[0].rawText).toBe('G7');
    expect(afterOff.measures[2].rightBarline).toBe('double');
    // Cursor clamped cleanly inside remaining measures
    expect(useCifraStore.getState().cursor.measureIndex).toBe(2);

    // Re-enable Sync (expands back to 12), put a rhythm annotation on bar 4 (no chords!), then switch songs while Sync is active
    useCifraStore.getState().setSyncMode('active');
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(12);
    useCifraStore.setState((s) => ({
      songs: s.songs.map((x) =>
        x.id === songId
          ? {
              ...x,
              measures: x.measures.map((m, idx) =>
                idx === 4
                  ? {
                      ...m,
                      rhythmAnnotations: [
                        { id: 'r_keep', position: 'above' as const, events: [{ id: 'e1', duration: 'quarter' as const }] },
                      ],
                    }
                  : m,
              ),
            }
          : x,
      ),
    }));

    // Switching to another song turns Sync off and trims bars 5..11 while preserving bar 4 (has rhythm notation!)
    useCifraStore.getState().selectSong(otherSongId);
    const trimmedSong = useCifraStore.getState().songs.find((x) => x.id === songId)!;
    expect(trimmedSong.measures.length).toBe(5);
    expect(trimmedSong.measures[4].rhythmAnnotations?.length).toBe(1);
    expect(trimmedSong.measures[4].rightBarline).toBe('double');

    // Return to songId in Editor Mode (syncMode is 'off', but song HAS sync points!), append 3 empty bars,
    // and enter Visualization Mode (toggleFocusMode) -> trailing empty bars are trimmed automatically!
    useCifraStore.getState().selectSong(songId);
    if (useCifraStore.getState().focusMode) useCifraStore.getState().toggleFocusMode();
    expect(useCifraStore.getState().syncMode).toBe('off');
    useCifraStore.getState().insertMeasureAfter(4);
    useCifraStore.getState().insertMeasureAfter(5);
    useCifraStore.getState().insertMeasureAfter(6);
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(8);

    useCifraStore.getState().toggleFocusMode(); // Enter Visualization Mode
    expect(useCifraStore.getState().focusMode).toBe(true);
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(5);

    // Same when leaving Editor Mode by switching songs EVEN with syncMode === 'off'
    useCifraStore.getState().toggleFocusMode(); // Back to Editor Mode
    useCifraStore.getState().insertMeasureAfter(4);
    useCifraStore.getState().insertMeasureAfter(5);
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(7);
    useCifraStore.getState().selectSong(otherSongId);
    expect(useCifraStore.getState().songs.find((x) => x.id === songId)!.measures.length).toBe(5);

    // Song WITHOUT sync points keeps its trailing empty bars untouched on both Visualization Mode and song switch!
    useCifraStore.getState().addSong('setlist_1', 'Sem Pontos Sync', 'Bossa Nova'); // 8 empty bars, no syncMap
    const unsyncedId = useCifraStore.getState().activeSongId;
    if (useCifraStore.getState().focusMode) useCifraStore.getState().toggleFocusMode();
    useCifraStore.getState().setSlotText(0, 0, 'Am7', false);
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(8);

    useCifraStore.getState().toggleFocusMode(); // Enter Visualization Mode
    expect(useCifraStore.getState().getActiveSong().measures.length).toBe(8);

    useCifraStore.getState().toggleFocusMode(); // Back to Editor Mode
    useCifraStore.getState().selectSong(otherSongId); // Switch songs
    expect(useCifraStore.getState().songs.find((x) => x.id === unsyncedId)!.measures.length).toBe(8);
  });

  it('navigates ArrowUp/ArrowDown across actual visual system rows (6 bars/line, custom widths, section/line breaks, and sticky column)', () => {
    const st = useCifraStore.getState();
    // 1. 6 bars per line produced via measureWidthScale=0.66 while meta.barsPerSystem stays 4!
    st.addSong('setlist_1', 'Seis Por Linha', 'Bossa Nova'); // 4/4, barsPerSystem=4, 8 measures
    const songId = useCifraStore.getState().activeSongId;
    useCifraStore.setState((s) => ({
      songs: s.songs.map((x) =>
        x.id === songId
          ? {
              ...x,
              meta: { ...x.meta, barsPerSystem: 4, measureWidthScale: 0.66, breakOnSection: false },
              measures: Array.from({ length: 18 }, () => createEmptyMeasure({ beats: 4, beatType: 4 })),
            }
          : x,
      ),
    }));

    const rows6 = computeSongSystemRows(useCifraStore.getState().getActiveSong());
    expect(rows6.map((r) => r.measureIndices.length)).toEqual([6, 6, 6]);

    // Start at row 0, col 1, beat 3 (slotIndex=2)
    useCifraStore.getState().setCursor({ measureIndex: 1, slotIndex: 2 });
    // ArrowUp on first row stays put (does not jump sideways!)
    useCifraStore.getState().moveCursor('up');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 1, slotIndex: 2 });

    // ArrowDown moves to row 1 col 1 (measure 7, NOT measure 5!), keeping slot 2
    useCifraStore.getState().moveCursor('down');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 7, slotIndex: 2 });

    // ArrowDown moves to row 2 col 1 (measure 13), keeping slot 2
    useCifraStore.getState().moveCursor('down');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 13, slotIndex: 2 });

    // ArrowDown on last row stays put (does not jump sideways to measure 17!)
    useCifraStore.getState().moveCursor('down');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 13, slotIndex: 2 });

    // ArrowUp moves straight back up row-by-row (13 -> 7 -> 1)
    useCifraStore.getState().moveCursor('up');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 7, slotIndex: 2 });
    useCifraStore.getState().moveCursor('up');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 1, slotIndex: 2 });

    // Shift+ArrowDown extends selection from measure 1 down to measure 7 (exact visual line!)
    useCifraStore.getState().moveCursor('down', true);
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 7, slotIndex: 2 });
    expect(useCifraStore.getState().selection).toEqual({ startMeasure: 1, endMeasure: 7 });

    // 2. Per-measure widthScale=0.66 with barsPerSystem=4 (e.g. iReal / custom widths) -> 6 bars/line
    useCifraStore.setState((s) => ({
      songs: s.songs.map((x) =>
        x.id === songId
          ? {
              ...x,
              meta: { ...x.meta, barsPerSystem: 4, measureWidthScale: 1.0, breakOnSection: false },
              measures: Array.from({ length: 12 }, () =>
                createEmptyMeasure({ beats: 4, beatType: 4 }, { widthScale: 0.66 }),
              ),
            }
          : x,
      ),
    }));
    expect(
      computeSongSystemRows(useCifraStore.getState().getActiveSong()).map((r) => r.measureIndices.length),
    ).toEqual([6, 6]);
    useCifraStore.getState().setCursor({ measureIndex: 0, slotIndex: 0 });
    useCifraStore.getState().moveCursor('down');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 6, slotIndex: 0 });
    useCifraStore.getState().moveCursor('up');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 0, slotIndex: 0 });

    // 3. Mixed row lengths (O Mar Serenou: Intro 4 bars with lineBreakAfter, Section A 8 bars, Section B 8 bars)
    useCifraStore.getState().selectSong('song_o_mar_serenou');
    expect(
      computeSongSystemRows(useCifraStore.getState().getActiveSong()).map((r) => r.measureIndices.length),
    ).toEqual([4, 8, 8]);

    // Row 0 bar 0 -> Row 1 bar 4 (NOT bar 8!) -> Row 2 bar 12
    useCifraStore.getState().setCursor({ measureIndex: 0, slotIndex: 0 });
    useCifraStore.getState().moveCursor('down');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 4, slotIndex: 0 });
    useCifraStore.getState().moveCursor('down');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 12, slotIndex: 0 });

    // Sticky horizontal column across a shorter row:
    // Row 2 col 6 (measure 18) -> Up -> Row 1 col 6 (measure 10) -> Up -> Row 0 rightmost bar (measure 3, beat 1)
    // -> Down -> restores Row 1 col 6 (measure 10)!
    useCifraStore.getState().setCursor({ measureIndex: 18, slotIndex: 0 });
    useCifraStore.getState().moveCursor('up');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 10, slotIndex: 0 });
    useCifraStore.getState().moveCursor('up');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 3, slotIndex: 0 });
    useCifraStore.getState().moveCursor('down');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 10, slotIndex: 0 });

    // Moving horizontally resets the sticky anchor so Down uses the new column
    useCifraStore.getState().moveCursor('up');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 3, slotIndex: 0 });
    useCifraStore.getState().moveCursor('left'); // measure 2, slot 1
    useCifraStore.getState().moveCursor('down');
    expect(useCifraStore.getState().cursor).toEqual({ measureIndex: 6, slotIndex: 1 });
  });

  it('defaults new song genre to the last edited song genre and inserts new setlists at the top of the list', () => {
    // 1. Edit "Rascunho Linear" (Bossa Nova), then merely view "O Mar Serenou" (Samba) without editing it
    useCifraStore.getState().selectSong('song_rascunho_linear');
    useCifraStore.getState().setSlotText(0, 0, 'Fmaj7', false);
    useCifraStore.getState().selectSong('song_o_mar_serenou');

    // Creating a new song without explicit genre inherits 'Bossa Nova' (from the last edited song!)
    useCifraStore.getState().addSong('setlist_1');
    let created = useCifraStore.getState().getActiveSong();
    expect(created.meta.genre).toBe('Bossa Nova');
    expect(created.meta.timeSignature).toEqual({ beats: 4, beatType: 4 });
    expect(created.meta.barsPerSystem).toBe(4);

    // Changing the active song's genre to 'Valsa' and creating another song inherits 'Valsa' (3/4)
    useCifraStore.getState().updateMeta({ genre: 'Valsa' });
    useCifraStore.getState().addSong('setlist_1');
    created = useCifraStore.getState().getActiveSong();
    expect(created.meta.genre).toBe('Valsa');
    expect(created.meta.timeSignature).toEqual({ beats: 3, beatType: 4 });

    // Explicit genre argument still overrides default
    useCifraStore.getState().addSong('setlist_1', 'Explicit Choro', 'Choro');
    created = useCifraStore.getState().getActiveSong();
    expect(created.meta.genre).toBe('Choro');
    expect(created.meta.timeSignature).toEqual({ beats: 2, beatType: 4 });

    // After fresh session state (no in-memory lastEditedSong ref), falls back to highest updatedAt song
    const freshDemo = createDemoLibrary();
    freshDemo.songs[0].updatedAt = 1000; // Samba
    freshDemo.songs[1].updatedAt = 5000; // Bossa Nova (most recently edited)
    freshDemo.songs[2].updatedAt = 2000; // MPB
    useCifraStore.setState({
      setlists: freshDemo.setlists,
      songs: freshDemo.songs,
      activeSongId: freshDemo.songs[0].id,
    });
    useCifraStore.getState().addSong('setlist_1');
    expect(useCifraStore.getState().getActiveSong().meta.genre).toBe('Bossa Nova');

    // 2. addSetlist inserts new setlist at top of active setlists (order 0 when none pinned, or right after pinned)
    const slNew = useCifraStore.getState().addSetlist('Show Topo');
    let sorted = [...useCifraStore.getState().setlists].sort((a, b) => a.order - b.order);
    expect(sorted[0].id).toBe(slNew.id);
    expect(sorted[0].order).toBe(0);
    expect(sorted.map((s) => s.order)).toEqual(sorted.map((_, i) => i));

    // Pin the second setlist, then create another new setlist -> placed right after pinned (top of active group)
    const toPin = sorted[1];
    useCifraStore.getState().toggleSetlistPinned(toPin.id);
    const slSecond = useCifraStore.getState().addSetlist('Show Abaixo Fixada');
    sorted = [...useCifraStore.getState().setlists].sort((a, b) => a.order - b.order);
    expect(sorted[0].id).toBe(toPin.id);
    expect(sorted[0].pinned).toBe(true);
    expect(sorted[1].id).toBe(slSecond.id);
    expect(sorted[2].id).toBe(slNew.id);
  });
});
