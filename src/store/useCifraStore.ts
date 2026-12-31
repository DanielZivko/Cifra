import { create } from 'zustand';
import { useSettingsStore } from './useSettingsStore';
import type {
  AudioLinkConfig,
  BeatSlot,
  ChordStyle,
  ClefType,
  CursorPosition,
  KeySignatureMode,
  LeftBarline,
  Measure,
  NavMarker,
  OssiaMeasure,
  PitchStep,
  RhythmDuration,
  RightBarline,
  SelectionRange,
  Setlist,
  SetlistEntry,
  SongDocument,
  SongMeta,
  StaffArticulation,
  StaffEvent,
  StaffOctaveShift,
  StaffPitch,
  TimeSignature,
} from '../core/model/types';
import {
  createDemoLibrary,
  createEmptyMeasure,
  createNewSong,
  createSlotsForTimeSignature,
  genId,
  getAllowedSlotCountForMeasure,
  getEffectiveTimeSignature,
  getGenreTemplate,
  getMeasureLineBreakState,
  getSetlistEntries,
  normalizeLibrarySetlists,
  reconcileSlotsForSubdivision,
} from '../core/model/defaults';
import {
  KEY_OPTIONS,
  MINOR_KEY_OPTIONS,
  autoCapitalizeChordInput,
  computeKeyTransposition,
  getSongWrittenKey,
  parseKeyLabel,
  toggleEnharmonicMeasuresInPlace,
  transposeMeasuresInPlace,
} from '../core/chord/chordEngine';
import {
  parseCifraBundle,
  prepareCifraBundleForImport,
} from '../core/export/cifraBundle';
import {
  isIrealInput,
  parseIrealToCifraBundle,
} from '../core/import/irealImporter';
import {
  computeFilteredAndSortedAllSongs,
  getLibrarySongIndex,
  matchAndBuildIrealPlaylists,
  type IrealPlaylistInput,
  type RecreateIrealPlaylistsSummary,
} from '../core/library/libraryUtils';
import {
  effectiveEventQuarterBeats,
  measureCapacityInQuarterBeats,
  slotToStartBeatOffset,
  startBeatOffsetToSlotIndex,
} from '../core/render/rhythmRenderer';
import {
  findContiguousOssiaGroups,
  isSamePitch,
  normalizeChordPitches,
  pickNearestOctavePitch,
  resolveOssiaKeySignature,
  shiftPitchOctave,
  shiftPitchSemitone,
  staffEventQuarterBeats,
} from '../core/staff/staffEngine';
import { playStaffPitchesPreview } from '../audio/staffAudioPreview';
import {
  analyzePatterns,
  applyPatternSuggestion,
  autoCompactMeasures,
  filterDismissedSuggestions,
  getSuggestionDismissKey,
  type PatternSuggestion,
} from '../core/patterns/patternEngine';
import {
  getFormRealBarStats,
  getMeasureVoltas,
  materializeLinearMeasures,
  unrollForm,
  type VoltaNum,
} from '../core/patterns/formUnroller';
import {
  formatNavJumpText,
  NAV_JUMP_MARKERS,
  parseNavJumpText,
  parseRepeatCountText,
  syncMeasureFormFromAnnotations,
} from '../core/patterns/navTextParser';
import {
  computeFullPageMeasureCapacity,
  findVerticalCursorTarget,
  layoutSongScene,
} from '../core/render/layoutEngine';
import {
  autoCompleteSyncMap,
  computeNeededAdditionalMeasures,
  createEmptySyncMap,
  estimateBpm,
  estimateTotalMeasuresFromFirstTwoCheckpoints,
  getActiveSubBeatSignature,
  getActiveSyncPosition,
  interpolateBarCheckpoint,
  preparePunchInSync,
  recordBeatTap,
  undoLastBeatTap,
  type ActiveSyncPosition,
} from '../core/sync/beatSyncEngine';
import {
  deleteAudioFileFromDb,
  deleteSetlistFromDb,
  deleteSongFromDb,
  loadLastActiveSongId,
  loadOrSeedLibrary,
  saveLastActiveSongId,
  saveSetlistToDb,
  saveSongToDb,
  saveSongsToDb,
} from './db';
import { isNativeMacApp } from '../platform/tauriBridge';

export type EditorMode = 'chord' | 'text' | 'sync-tap' | 'metadata';
export type SyncStateMode = 'off' | 'recording' | 'active';

export interface SyncMeasureCheckpoint {
  unrolledIndex: number;
  measureIndex: number;
  timeMs: number;
  prevRealMeasureCount: number;
  prevTimestampsMs: number[];
  prevAnchorUnrolledIndex: number;
  prevMode: 'per-beat' | 'per-bar';
}

export interface GhostSectionPaste {
  sectionLabel: string;
  targetMeasureIndex: number;
  sourceMeasures: Measure[];
}

export interface InlineTextEditState {
  measureIndex: number;
  beat: number;
  annotationId: string | null;
  text: string;
  position: 'above' | 'below';
}

export interface SecondaryChordEditState {
  measureIndex: number;
  slotIndex: number;
  text: string;
}

export interface RhythmSelectionRange {
  anchorMeasure: number;
  anchorRhythmId: string;
  anchorEventIndex: number;
  focusMeasure: number;
  focusRhythmId: string;
  focusEventIndex: number;
}

export interface RhythmEditState {
  measureIndex: number;
  rhythmId: string | null;
  position: 'above' | 'below';
  /** 0-based start offset in quarter-note beats inside the measure */
  startBeatOffset: number;
  /** Currently selected event index inside active rhythm.events, or null when appending at end */
  selectedEventIndex: number | null;
  /** Optional multi-event selection range (same annotation or spanning across measures) */
  selection: RhythmSelectionRange | null;
  /** When true with a selected figure, entering a figure inserts BEFORE the selected figure instead of replacing */
  insertMode: boolean;
}

export interface RhythmEventRef {
  measureIndex: number;
  rhythmId: string;
  eventIndex: number;
}

export interface ResolvedRhythmSelection {
  kind: 'none' | 'events';
  events: RhythmEventRef[];
}

export function flattenSongRhythmEvents(
  song: Pick<SongDocument, 'measures'>,
  position?: 'above' | 'below',
): RhythmEventRef[] {
  const flat: RhythmEventRef[] = [];
  for (let mIdx = 0; mIdx < song.measures.length; mIdx += 1) {
    const list = song.measures[mIdx]?.rhythmAnnotations;
    if (!list || list.length === 0) continue;
    const ordered = [...list]
      .filter((r) => !position || r.position === position)
      .sort((a, b) => (a.startBeatOffset ?? 0) - (b.startBeatOffset ?? 0));
    for (const rhy of ordered) {
      for (let eIdx = 0; eIdx < rhy.events.length; eIdx += 1) {
        flat.push({ measureIndex: mIdx, rhythmId: rhy.id, eventIndex: eIdx });
      }
    }
  }
  return flat;
}

export function resolveRhythmSelection(
  song: Pick<SongDocument, 'measures'>,
  edit: RhythmEditState | null,
): ResolvedRhythmSelection {
  if (!edit) return { kind: 'none', events: [] };

  if (edit.selection) {
    const sel = edit.selection;
    const flat = flattenSongRhythmEvents(song);
    const anchorFlat = flat.findIndex(
      (it) =>
        it.measureIndex === sel.anchorMeasure &&
        it.rhythmId === sel.anchorRhythmId &&
        it.eventIndex === sel.anchorEventIndex,
    );
    const focusFlat = flat.findIndex(
      (it) =>
        it.measureIndex === sel.focusMeasure &&
        it.rhythmId === sel.focusRhythmId &&
        it.eventIndex === sel.focusEventIndex,
    );
    if (anchorFlat !== -1 && focusFlat !== -1) {
      const lo = Math.min(anchorFlat, focusFlat);
      const hi = Math.max(anchorFlat, focusFlat);
      return { kind: 'events', events: flat.slice(lo, hi + 1) };
    }
  }

  if (edit.selectedEventIndex !== null && edit.rhythmId) {
    const rhy = song.measures[edit.measureIndex]?.rhythmAnnotations?.find(
      (r) => r.id === edit.rhythmId,
    );
    if (rhy && edit.selectedEventIndex >= 0 && edit.selectedEventIndex < rhy.events.length) {
      return {
        kind: 'events',
        events: [
          {
            measureIndex: edit.measureIndex,
            rhythmId: edit.rhythmId,
            eventIndex: edit.selectedEventIndex,
          },
        ],
      };
    }
  }

  return { kind: 'none', events: [] };
}

export interface StaffSelectionRange {
  anchorMeasure: number;
  /** null = whole measure selected */
  anchorEventIndex: number | null;
  focusMeasure: number;
  /** null = whole measure selected */
  focusEventIndex: number | null;
}

export interface StaffEditState {
  measureIndex: number;
  /** Currently selected event index inside measure.ossia.events, or null when appending at the end */
  selectedEventIndex: number | null;
  /** Optional multi-note or multi-measure selection range inside the staff */
  selection: StaffSelectionRange | null;
  activeDuration: RhythmDuration;
  activeDotted: boolean;
  activeTriplet: boolean;
  /** When true, newly entered pitches stack onto the selected/last event on the same stem */
  chordStackMode: boolean;
  /** Mute audio preview tones when entering/shifting notes */
  muted: boolean;
  /** Whether the 2-octave virtual piano is expanded (hidden by default) */
  showVirtualPiano: boolean;
  /** Base octave of the 2-octave virtual piano (default 4 for treble, 2 for bass) */
  pianoBaseOctave: number;
}

export interface ResolvedStaffSelection {
  kind: 'none' | 'events' | 'measures';
  measureIndices: number[];
  events: Array<{ measureIndex: number; eventIndex: number }>;
}

/**
 * Resolves the active staff selection into an ordered list of selected measures & events
 * (supports single event, multi-note range across measures, and whole-measure ranges).
 */
export function resolveStaffSelection(
  song: Pick<SongDocument, 'measures'>,
  edit: StaffEditState | null,
): ResolvedStaffSelection {
  if (!edit) return { kind: 'none', measureIndices: [], events: [] };

  const sel = edit.selection;
  if (sel) {
    // Whole-measure selection (1 or more entire ossia bars)
    if (sel.anchorEventIndex === null || sel.focusEventIndex === null) {
      const minM = Math.max(0, Math.min(sel.anchorMeasure, sel.focusMeasure));
      const maxM = Math.min(song.measures.length - 1, Math.max(sel.anchorMeasure, sel.focusMeasure));
      const measureIndices: number[] = [];
      const events: Array<{ measureIndex: number; eventIndex: number }> = [];
      for (let m = minM; m <= maxM; m++) {
        const ossia = song.measures[m]?.ossia;
        if (!ossia) continue;
        measureIndices.push(m);
        for (let i = 0; i < ossia.events.length; i++) {
          events.push({ measureIndex: m, eventIndex: i });
        }
      }
      return { kind: 'measures', measureIndices, events };
    }

    // Event-level range (same measure or spanning across multiple measures)
    const forward =
      sel.anchorMeasure < sel.focusMeasure ||
      (sel.anchorMeasure === sel.focusMeasure && sel.anchorEventIndex <= sel.focusEventIndex);
    const startM = forward ? sel.anchorMeasure : sel.focusMeasure;
    const startE = forward ? sel.anchorEventIndex : sel.focusEventIndex;
    const endM = forward ? sel.focusMeasure : sel.anchorMeasure;
    const endE = forward ? sel.focusEventIndex : sel.anchorEventIndex;

    const measureSet = new Set<number>();
    const events: Array<{ measureIndex: number; eventIndex: number }> = [];
    for (let m = Math.max(0, startM); m <= Math.min(song.measures.length - 1, endM); m++) {
      const ossia = song.measures[m]?.ossia;
      if (!ossia || ossia.events.length === 0) continue;
      const fromIdx = m === startM ? Math.max(0, startE) : 0;
      const toIdx = m === endM ? Math.min(ossia.events.length - 1, endE) : ossia.events.length - 1;
      for (let i = fromIdx; i <= toIdx; i++) {
        measureSet.add(m);
        events.push({ measureIndex: m, eventIndex: i });
      }
    }
    return { kind: 'events', measureIndices: Array.from(measureSet), events };
  }

  if (edit.selectedEventIndex !== null) {
    const ossia = song.measures[edit.measureIndex]?.ossia;
    if (ossia && edit.selectedEventIndex >= 0 && edit.selectedEventIndex < ossia.events.length) {
      return {
        kind: 'events',
        measureIndices: [edit.measureIndex],
        events: [{ measureIndex: edit.measureIndex, eventIndex: edit.selectedEventIndex }],
      };
    }
  }

  return { kind: 'none', measureIndices: [], events: [] };
}

export type DuplicateResolution = 'keep-existing' | 'replace-existing' | 'keep-both';

export interface PendingImportConflictItem {
  incomingIndex: number;
  incomingSong: SongDocument;
  existingSong: SongDocument;
  existingCount: number;
}

export interface PendingImportSession {
  setlists: Setlist[];
  songs: SongDocument[];
  /** Optional single-song target setlist when importing a standalone song (e.g. MusicXML) */
  standaloneTargetSetlistId?: string | null;
  conflicts: PendingImportConflictItem[];
  currentConflictIdx: number;
  decisions: Record<number, DuplicateResolution>;
}

/** Accent- and punctuation-insensitive title normalization for duplicate & version grouping */
export function normalizeSongTitleKey(title: string): string {
  return (title || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Returns all independent SongDocument versions that share the same normalized title */
export function getSongVersions(songs: SongDocument[], title: string): SongDocument[] {
  const key = normalizeSongTitleKey(title);
  if (!key) return [];
  return songs.filter((s) => normalizeSongTitleKey(s.meta.title) === key);
}

function getNextAutoVersionLabel(songs: SongDocument[], normTitle: string): string {
  const same = songs.filter((s) => normalizeSongTitleKey(s.meta.title) === normTitle);
  let maxNum = same.length;
  for (const s of same) {
    const m = s.meta.version?.trim().match(/^vers[aã]o\s*(\d+)$/i);
    if (m) {
      maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
  }
  return `Versão ${Math.max(2, maxNum + 1)}`;
}

/**
 * Stable navigation order snapshot used when stepping sequentially through "Todas as músicas"
 * while sorted by "Última visualizada" (`lastViewed`), preventing `recordSongViewed` from
 * reordering the list mid-swipe and causing an A <-> B ping-pong loop.
 */
let stageLastViewedNavSnapshot: {
  criteriaSig: string;
  songsRef: SongDocument[];
  setlistsRef: Setlist[];
  orderedSongIds: string[];
} | null = null;

function buildAllSongsCriteriaSignature(
  settings: ReturnType<typeof useSettingsStore.getState>,
): string {
  return JSON.stringify([
    settings.sidebarAllQuery.trim().toLowerCase(),
    settings.allSongsFilterArtist,
    settings.allSongsFilterGenre,
    settings.allSongsFilterKey,
    settings.allSongsFilterAudio,
    settings.allSongsFilterOrphan,
    settings.allSongsFilterMultiVersion,
    settings.allSongsSortBy,
    settings.allSongsSortDir,
  ]);
}

/**
 * Resolves the exact ordered song list for Visualization Mode navigation (swipe, arrows, StageViewBar):
 * - When a setlist is active (`activeSetlistId !== null`), follows that setlist's entries.
 * - When opened from "Todas as músicas" (`activeSetlistId === null`), respects ALL active filters,
 *   search query, title grouping, and sort order selected by the user.
 */
export function resolveStageNavigationSongs(
  songs: SongDocument[],
  setlists: Setlist[],
  activeSetlistId: string | null,
  settings: ReturnType<typeof useSettingsStore.getState> = useSettingsStore.getState(),
  options: { preserveLastViewedSnapshot?: boolean } = {},
): SongDocument[] {
  if (activeSetlistId !== null) {
    const currentSl = setlists.find((sl) => sl.id === activeSetlistId);
    if (currentSl) {
      const entries = getSetlistEntries(currentSl, songs);
      if (entries.length > 0) return entries.map((e) => e.song);
    }
  }

  const criteriaSig = buildAllSongsCriteriaSignature(settings);
  if (
    settings.allSongsSortBy === 'lastViewed' &&
    options.preserveLastViewedSnapshot &&
    stageLastViewedNavSnapshot &&
    stageLastViewedNavSnapshot.criteriaSig === criteriaSig &&
    stageLastViewedNavSnapshot.songsRef === songs &&
    stageLastViewedNavSnapshot.setlistsRef === setlists
  ) {
    const { songById } = getLibrarySongIndex(songs);
    const resolved = stageLastViewedNavSnapshot.orderedSongIds
      .map((id) => songById.get(id))
      .filter((s): s is SongDocument => Boolean(s));
    if (resolved.length > 0) return resolved;
  }

  const { orderedSongs, orderedSongIds } = computeFilteredAndSortedAllSongs(songs, setlists, {
    query: settings.sidebarAllQuery,
    artist: settings.allSongsFilterArtist,
    genre: settings.allSongsFilterGenre,
    key: settings.allSongsFilterKey,
    audio: settings.allSongsFilterAudio,
    orphan: settings.allSongsFilterOrphan,
    multiVersion: settings.allSongsFilterMultiVersion,
    sortBy: settings.allSongsSortBy,
    sortDir: settings.allSongsSortDir,
    lastViewedBySongId: settings.lastViewedBySongId,
  });

  if (settings.allSongsSortBy === 'lastViewed') {
    stageLastViewedNavSnapshot = {
      criteriaSig,
      songsRef: songs,
      setlistsRef: setlists,
      orderedSongIds,
    };
  } else {
    stageLastViewedNavSnapshot = null;
  }

  return orderedSongs.length > 0 ? orderedSongs : songs;
}

let steppingViaSetlistNavigation = false;

export type AudioBackend = 'none' | 'local' | 'youtube';

export interface AudioRuntimeState {
  backend: AudioBackend;
  isPlaying: boolean;
  currentTimeMs: number;
  durationMs: number;
  playbackRate: number;
  loopA: number | null;
  loopB: number | null;
  autoRewindOnResume: boolean;
  error: string | null;
  ready: boolean;
}

interface CifraStoreState {
  initialized: boolean;
  setlists: Setlist[];
  songs: SongDocument[];
  activeSongId: string;
  /** Currently browsed playlist ID, or null when viewing "Todas as músicas" */
  activeSetlistId: string | null;

  // Editor state
  cursor: CursorPosition;
  selection: SelectionRange | null;
  clipboard: Measure[] | null;
  editorMode: EditorMode;
  /** Read-only Stage / Visualization Mode (hides all UI chrome, blocks edits, shows bottom stage bar) */
  focusMode: boolean;
  /** Non-destructive Linear View: unfolds repeats/voltas/segno/coda visually without mutating song.measures */
  linearView: boolean;
  /** Page visual zoom multiplier (0.6..2.0, default 1.0) */
  sheetZoom: number;
  /** Read-only Visualization Mode zoom multiplier (0.5..3.0, default 1.0 = fit-to-screen) */
  stageZoom: number;
  /** 0-based active page index when Visualization Mode is in single-page layout */
  stageCurrentPage: number;
  /** Total rendered page count in Visualization Mode (kept in sync by SheetCanvas) */
  stageTotalPages: number;
  /** Independent (no-audio) teleprompter Auto-Scroll state in "Em linha" Visualization Mode */
  stageAutoScrollActive: boolean;
  stageAutoScrollBeat: number;
  stageAutoScrollTotalBeats: number;
  stageAutoScrollEffectiveBpm: number;
  stageAutoScrollCountInBeat: number | null;
  stageAutoScrollCountInBar: number | null;
  stageAutoScrollCountInTotalBars: number;
  stageAutoScrollSeekNonce: number;
  stageAutoScrollSeekTargetBeat: number | null;
  stageTransposeSemitones: number;
  stagePreferFlat: boolean;
  sidebarOpen: boolean;
  /** Expanded 2-column library mode (2/3 width showing Todas as músicas & Setlists side-by-side) */
  sidebarExpanded: boolean;
  /** True after clicking a song in the Sidebar until the user interacts with the sheet editor */
  sidebarNavActive: boolean;
  inspectorOpen: boolean;
  commandPaletteOpen: boolean;
  patternModalOpen: boolean;
  duplicateModalOpen: boolean;
  inlineTextEdit: InlineTextEditState | null;
  secondaryChordEdit: SecondaryChordEditState | null;
  rhythmEdit: RhythmEditState | null;
  staffEdit: StaffEditState | null;
  selectedNavJumpMeasure: number | null;
  ghostSectionPaste: GhostSectionPaste | null;
  pendingImportConflicts: PendingImportSession | null;

  // Pattern detection
  liveSuggestions: PatternSuggestion[];
  dismissedSuggestionIds: string[];

  // Undo / Redo (per active song)
  undoStack: SongDocument[];
  redoStack: SongDocument[];

  // Audio & Beat Sync
  audioRuntime: AudioRuntimeState;
  syncMode: SyncStateMode;
  syncTapMode: 'per-beat' | 'per-bar';
  pickingAnchor: boolean;
  activeSyncPosition: ActiveSyncPosition | null;
  /** Transient measure-click checkpoints recorded in the current sync recording session */
  syncCheckpoints: SyncMeasureCheckpoint[];
  /** Estimated total measures (real + ghost) computed from the first 2 measure-click checkpoints */
  syncGhostEstimatedTotal: number | null;
  toastMessage: string | null;

  // Lifecycle
  initLibrary: () => Promise<void>;
  applySyncedLibrary: (setlists: Setlist[], songs: SongDocument[]) => void;
  getActiveSong: () => SongDocument;

  // Library actions
  selectSong: (songId: string, setlistId?: string | null) => void;
  setActiveSetlistId: (setlistId: string | null) => void;
  addSong: (setlistId?: string | null, title?: string, genre?: string) => void;
  duplicateSong: (songId: string) => SongDocument | null;
  importSongDocument: (song: SongDocument) => void;
  importCifraBundle: (
    rawJson: string,
    options?: {
      targetSetlistName?: string;
      skipExistingTitles?: boolean;
    },
  ) => {
    importedCount: number;
    skippedCount: number;
    pendingConflicts?: number;
    setlistName?: string;
    totalInSetlist?: number;
  };
  resolveImportConflict: (action: DuplicateResolution, applyToAll: boolean) => void;
  cancelImportConflict: () => void;
  deleteSong: (songId: string) => void;
  deleteSongs: (songIds: string[]) => void;
  renameSongVersion: (songId: string, versionLabel: string | undefined) => void;
  mergeDuplicateVersions: (keepSongId: string, removeSongIds: string[]) => void;
  addSongToSetlist: (setlistId: string, songId: string) => void;
  addSongsToSetlist: (setlistId: string, songIds: string[], insertIndex?: number) => number;
  removeSongFromSetlist: (setlistId: string, songId: string) => void;
  removeSongsFromSetlist: (setlistId: string, songIds: string[]) => void;
  moveSongsBetweenSetlists: (
    fromSetlistId: string,
    toSetlistId: string,
    songIds: string[],
    mode: 'copy' | 'move',
  ) => void;
  reorderSongInSetlist: (setlistId: string, fromIndex: number, toIndex: number) => void;
  switchSetlistEntryVersion: (setlistId: string, currentSongId: string, targetSongId: string) => void;
  addSetlist: (name?: string) => Setlist;
  duplicateSetlist: (setlistId: string) => Setlist | null;
  renameSetlist: (setlistId: string, name: string) => void;
  moveSetlistOrder: (setlistId: string, direction: 'up' | 'down') => void;
  reorderSetlist: (
    fromSetlistId: string,
    targetSetlistId: string,
    position: 'above' | 'below',
  ) => void;
  toggleSetlistPinned: (setlistId: string) => void;
  toggleSetlistArchived: (setlistId: string) => void;
  toggleSetlistCollapse: (setlistId: string) => void;
  deleteSetlist: (setlistId: string) => void;
  setPlaylistEntryKey: (setlistId: string, songId: string, targetKey: string | undefined) => void;
  recreateIrealPlaylists: (
    playlists: IrealPlaylistInput[],
  ) => Omit<RecreateIrealPlaylistsSummary, 'changedSetlists' | 'nextSetlists'>;

  // UI toggles
  setEditorMode: (mode: EditorMode) => void;
  toggleFocusMode: () => void;
  toggleLinearView: () => void;
  setSheetZoom: (zoom: number) => void;
  adjustSheetZoom: (delta: number) => void;
  setStageZoom: (zoom: number) => void;
  adjustStageZoom: (delta: number) => void;
  resetStageZoom: () => void;
  setStageCurrentPage: (page: number) => void;
  setStageTotalPages: (total: number) => void;
  stepStagePage: (delta: -1 | 1) => boolean;
  setStageAutoScrollActive: (active: boolean) => void;
  toggleStageAutoScroll: () => void;
  seekStageAutoScrollBeat: (beat: number) => void;
  syncStageAutoScrollTelemetry: (patch: {
    beat?: number;
    totalBeats?: number;
    effectiveBpm?: number;
    countInBeat?: number | null;
    countInBar?: number | null;
    countInTotalBars?: number;
  }) => void;
  resetStageAutoScroll: () => void;
  setStageTranspose: (semitones: number, preferFlat?: boolean) => void;
  stepActiveSongInSetlist: (delta: -1 | 1) => void;
  toggleSidebar: () => void;
  toggleSidebarExpanded: () => void;
  setSidebarExpanded: (expanded: boolean) => void;
  setSidebarNavActive: (active: boolean) => void;
  toggleInspector: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setPatternModalOpen: (open: boolean) => void;
  setDuplicateModalOpen: (open: boolean) => void;
  startInlineTextEdit: (measureIndex?: number, annotationId?: string) => void;
  updateInlineTextEdit: (patch: Partial<Pick<InlineTextEditState, 'text' | 'position'>>) => void;
  commitInlineTextEdit: () => void;
  cancelInlineTextEdit: () => void;
  startSecondaryChordEdit: (measureIndex?: number, slotIndex?: number) => void;
  updateSecondaryChordEdit: (text: string) => void;
  commitSecondaryChordEdit: (advanceToNextSlot?: boolean) => void;
  cancelSecondaryChordEdit: () => void;
  setSlotSecondaryChord: (measureIndex: number, slotIndex: number, text: string) => void;
  startRhythmEdit: (
    measureIndex?: number,
    rhythmId?: string,
    slotIndex?: number,
    eventIndex?: number | null,
  ) => void;
  retargetRhythmEdit: (measureIndex: number, slotIndex?: number) => void;
  selectRhythmEvent: (
    measureIndex: number,
    rhythmId: string,
    eventIndex: number | null,
    extend?: boolean,
  ) => void;
  selectAllRhythmEvents: () => void;
  clearRhythmSelection: () => void;
  toggleRhythmInsertMode: () => void;
  stepRhythmCursor: (delta: -1 | 1, extend?: boolean) => void;
  stepRhythmCell: (delta: -1 | 1) => void;
  setRhythmStartOffset: (offsetQ: number) => void;
  closeRhythmEdit: () => void;
  inputRhythmFigure: (duration: RhythmDuration, options?: { insertBefore?: boolean }) => void;
  appendRhythmFigure: (duration: RhythmDuration) => void;
  toggleSelectedRhythmDot: () => void;
  toggleSelectedRhythmTie: () => void;
  toggleSelectedRhythmRest: () => void;
  toggleLastRhythmDot: () => void;
  toggleLastRhythmTie: () => void;
  toggleLastRhythmRest: () => void;
  backspaceRhythmEvent: () => void;
  setRhythmPosition: (position: 'above' | 'below') => void;
  deleteRhythmAnnotation: (measureIndex?: number, rhythmId?: string) => void;
  // Occasional Staff (Ossia) editing actions
  startStaffEdit: (measureIndex?: number, eventIndex?: number | null) => void;
  closeStaffEdit: () => void;
  selectStaffEvent: (measureIndex: number, eventIndex: number | null, extend?: boolean) => void;
  selectStaffMeasure: (measureIndex: number, extend?: boolean) => void;
  selectAllStaffPassage: () => void;
  clearStaffSelection: () => void;
  stepStaffCursor: (delta: -1 | 1, extend?: boolean) => void;
  setStaffDuration: (duration: RhythmDuration) => void;
  toggleStaffDotted: () => void;
  toggleStaffTriplet: () => void;
  toggleStaffChordStackMode: () => void;
  toggleStaffMuted: () => void;
  toggleStaffVirtualPiano: () => void;
  shiftStaffPianoOctave: (delta: -1 | 1) => void;
  inputStaffNote: (pitchOrStep: StaffPitch | PitchStep, stackIntoCurrent?: boolean) => void;
  inputStaffRest: () => void;
  shiftSelectedStaffPitchSemitone: (delta: -1 | 1) => void;
  shiftSelectedStaffPitchOctave: (delta: -1 | 1) => void;
  setSelectedStaffAccidental: (alter: -1 | 0 | 1) => void;
  toggleSelectedStaffTie: () => void;
  toggleSelectedStaffArticulation: (art: StaffArticulation) => void;
  backspaceStaffEvent: () => void;
  setStaffClef: (clef: ClefType) => void;
  setStaffKeySignatureMode: (mode: KeySignatureMode, customKey?: string) => void;
  setStaffOctaveShift: (shift: StaffOctaveShift) => void;
  transposeActiveOssiaOctave: (delta: -1 | 1) => void;
  setStaffStartOffset: (offsetQ: number) => void;
  deleteOssiaMeasure: (measureIndex?: number) => void;
  showToast: (msg: string) => void;

  // Cursor & Selection
  setCursor: (pos: CursorPosition, extendSelection?: boolean) => void;
  setSelectionRange: (range: SelectionRange | null) => void;
  clearSelection: () => void;
  selectAllMeasures: () => void;
  moveCursor: (dir: 'left' | 'right' | 'up' | 'down', extendSelection?: boolean) => void;
  advanceBeat: () => void;
  advanceMeasure: (backwards?: boolean) => void;

  // Measure horizontal sizing
  setMeasureWidthScales: (
    updates: Array<{ measureIndex: number; widthScale: number }>,
    pushUndo?: boolean,
  ) => void;
  resetAllMeasureWidths: () => void;

  // Ultra-fast chord & symbol editing
  setSlotText: (measureIndex: number, slotIndex: number, text: string, applyAutoCap?: boolean) => void;
  appendCharToCurrentSlot: (ch: string) => void;
  backspaceCurrentSlot: () => void;
  clearCurrentSlot: () => void;
  subdivideCurrentSlot: () => void;
  applyQuickOneBarRepeat: () => void; // %
  applyQuickTwoBarRepeat: () => void; // x
  applyQuickNoChord: () => void; // n
  toggleContextualRepeatBarline: () => void; // :

  // Sections + Smart Section Paste (Alt + I/A/B/C/D/E)
  triggerSectionMarker: (label: string) => void;
  acceptGhostSectionPaste: () => void;
  dismissGhostSectionPaste: () => void;

  // Palette & Structural mutations
  setMeasureLeftBarline: (measureIndex: number, barline: LeftBarline) => void;
  setMeasureRightBarline: (measureIndex: number, barline: RightBarline) => void;
  setMeasureRepeatEnd: (measureIndex: number, repeatCount: number | null) => void;
  setMeasureVolta: (measureIndex: number, volta: VoltaNum | undefined) => void;
  toggleMeasureNavMarker: (measureIndex: number, marker: NavMarker) => void;
  setMeasureNavJump: (
    measureIndex: number,
    marker: 'ds' | 'dc' | 'ds-al-coda' | 'dc-al-coda' | 'ds-al-fine' | 'dc-al-fine' | null,
    repeatCount?: number,
  ) => void;
  setMeasureNavJumpPosition: (measureIndex: number, position: 'above' | 'below') => void;
  setSelectedNavJumpMeasure: (measureIndex: number | null) => void;
  toggleSlotCue: (cue: 'fermata' | 'diamond' | 'small') => void;
  setSlotBreakHit: (count: 1 | 2 | 3 | undefined) => void;
  setRowSpaceAbove: (level: 1 | 2 | 3) => void;
  toggleLineBreakAfter: (measureIndex: number) => void;
  togglePageBreakAfter: (measureIndex: number) => void;
  addAnnotation: (measureIndex: number, text: string, position?: 'above' | 'below') => void;
  removeAnnotation: (measureIndex: number, annotationId: string) => void;

  // Clipboard & Block Editing
  copySelection: () => void;
  pasteAtCursor: () => void;
  pasteInsertAfterSelection: () => void;
  duplicateSelection: () => void;
  insertMeasureAt: (index: number) => void;
  insertMeasureAfter: (index?: number) => void;
  deleteMeasureAt: (index: number) => void;
  deleteSelectedMeasures: () => void;

  // Metadata & Harmony Tools
  updateMeta: (patch: Partial<SongMeta>) => void;
  setSongWrittenKey: (newKey: string | undefined, mode: 'nominal' | 'transpose') => void;
  changeTimeSignature: (ts: TimeSignature) => void;
  setMeasureTimeSignature: (
    measureIndex: number,
    ts: TimeSignature | undefined,
    endMeasureIndex?: number,
  ) => void;
  transpose: (semitones: number, preferFlat?: boolean) => void;
  toggleEnharmonic: () => void;

  // Pattern Recognition & Form Conversion
  applySuggestion: (suggestion: PatternSuggestion) => void;
  dismissSuggestion: (id: string) => void;
  restoreDismissedSuggestions: () => void;
  runAutoCompact: (options: {
    oneBar: boolean;
    twoBar: boolean;
    repeats: boolean;
    voltas: boolean;
    segnoCoda: boolean;
  }) => void;
  expandChartToLinear: () => void;

  // Undo / Redo
  undo: () => void;
  redo: () => void;

  // Audio & Beat Sync actions
  setAudioConfig: (
    audio: AudioLinkConfig | undefined,
    autoMeta?: { title?: string; artist?: string },
    targetSongId?: string,
  ) => void;
  updateAudioRuntime: (patch: Partial<AudioRuntimeState>) => void;
  setSyncMode: (mode: SyncStateMode) => void;
  setSyncTapMode: (mode: 'per-beat' | 'per-bar') => void;
  setPickingAnchor: (picking: boolean) => void;
  recordSyncTapNow: (timeMs: number) => void;
  recordSyncMeasureClick: (clickedMeasureIndex: number, rawTimeMs: number) => void;
  autoCompleteSyncPoints: () => void;
  undoSyncTap: () => void;
  punchInSyncFrom: (timeMs: number) => void;
  clearSyncMap: () => void;
  anchorSyncToMeasure: (measureIndex: number, beatNumber?: number) => void;
  anchorSyncToUnrolledIndex: (unrolledIndex: number, beatNumber?: number) => void;
  syncFollowTime: (timeMs: number, force?: boolean) => void;
}

function resolvePlaylistStageTranspose(
  song: SongDocument,
  setlists: Setlist[],
  activeSetlistId: string | null,
): { semitones: number; preferFlat: boolean } {
  if (!activeSetlistId) return { semitones: 0, preferFlat: false };
  const sl = setlists.find((s) => s.id === activeSetlistId);
  const entry = sl?.entries?.find((e) => e.songId === song.id);
  if (!entry?.targetKey) return { semitones: 0, preferFlat: false };
  const written = getSongWrittenKey(song);
  return computeKeyTransposition(written.label, entry.targetKey);
}

function cloneSong(song: SongDocument): SongDocument {
  return JSON.parse(JSON.stringify(song)) as SongDocument;
}

function cloneMeasuresFresh(measures: Measure[]): Measure[] {
  return measures.map((m) => ({
    ...m,
    id: genId('m'),
    navMarkers: m.navMarkers ? [...m.navMarkers] : undefined,
    slots: m.slots.map((s) => ({ ...s, id: genId('slot') })),
    annotations: m.annotations.map((a) => ({ ...a, id: genId('ann') })),
    rhythmAnnotations: m.rhythmAnnotations?.map((r) => ({
      ...r,
      id: genId('rhy'),
      events: r.events.map((ev) => ({ ...ev, id: genId('rev') })),
    })),
    ossia: m.ossia
      ? {
          ...m.ossia,
          events: m.ossia.events.map((ev) => ({
            ...ev,
            id: genId('sev'),
            pitches: ev.pitches.map((p) => ({ ...p })),
          })),
        }
      : undefined,
  }));
}

function findPreviousSectionSlice(
  measures: Measure[],
  label: string,
  beforeIndex: number,
): Measure[] | null {
  let start = -1;
  for (let i = beforeIndex - 1; i >= 0; i--) {
    if (measures[i].section?.toUpperCase() === label.toUpperCase()) {
      start = i;
      break;
    }
  }
  if (start === -1) return null;

  let end = beforeIndex - 1;
  for (let i = start + 1; i < beforeIndex; i++) {
    if (measures[i].section) {
      end = i - 1;
      break;
    }
  }
  if (end < start) return null;
  const slice = measures.slice(start, end + 1);
  // Only suggest if at least one bar in the previous section has content
  const hasContent = slice.some(
    (m) => m.repeatSymbol || m.slots.some((s) => s.rawText.trim().length > 0),
  );
  return hasContent ? slice : null;
}

function songHasSyncPoints(song: SongDocument | undefined): boolean {
  return Boolean(song?.audio?.syncMap && song.audio.syncMap.timestampsMs.length > 0);
}

function isMeasureEmpty(m: Measure): boolean {
  if (m.section && m.section.trim().length > 0) return false;
  if (m.repeatSymbol) return false;
  if (m.volta !== undefined || (m.voltas && m.voltas.length > 0)) return false;
  if (m.navMarkers && m.navMarkers.length > 0) return false;
  if (m.timeSignature) return false;
  if (m.pageBreakAfter) return false;
  if (m.leftBarline && m.leftBarline !== 'single') return false;
  if (m.rightBarline && m.rightBarline !== 'single' && m.rightBarline !== 'double') return false;
  if (
    m.slots.some(
      (s) =>
        s.rawText.trim().length > 0 ||
        Boolean(s.secondaryChord?.trim()) ||
        Boolean(s.fermata) ||
        Boolean(s.diamond) ||
        Boolean(s.breakHit),
    )
  ) {
    return false;
  }
  if (m.annotations && m.annotations.some((a) => a.text.trim().length > 0)) return false;
  if (m.rhythmAnnotations && m.rhythmAnnotations.some((r) => r.events && r.events.length > 0)) {
    return false;
  }
  if (m.ossia && m.ossia.events.length > 0) return false;
  return true;
}

function hasTrailingEmptyMeasures(measures: Measure[]): boolean {
  if (measures.length <= 1) return false;
  const lastIdx = measures.length - 1;
  if (measures[lastIdx - 1]?.repeatSymbol === 'two-bar') return false;
  return isMeasureEmpty(measures[lastIdx]);
}

function trimTrailingEmptyMeasures(draft: SongDocument): number {
  const originalLen = draft.measures.length;
  if (originalLen <= 1) return 0;

  let removedDoubleBarline = false;
  while (draft.measures.length > 1) {
    const lastIdx = draft.measures.length - 1;
    const last = draft.measures[lastIdx];
    const prev = draft.measures[lastIdx - 1];
    // Preserve the second bar of a two-bar repeat (//) even though its slots are blank
    if (prev?.repeatSymbol === 'two-bar') break;
    if (!isMeasureEmpty(last)) break;
    if (last.rightBarline === 'double') removedDoubleBarline = true;
    draft.measures.pop();
  }

  const removed = originalLen - draft.measures.length;
  if (removed > 0 && removedDoubleBarline) {
    const newLast = draft.measures[draft.measures.length - 1];
    if (newLast && (!newLast.rightBarline || newLast.rightBarline === 'single')) {
      newLast.rightBarline = 'double';
    }
  }
  return removed;
}

function ensureMeasuresForSyncMap(draft: SongDocument): number {
  const needed = computeNeededAdditionalMeasures(
    draft.measures,
    draft.meta.timeSignature,
    draft.audio?.syncMap,
  );
  if (needed <= 0) return 0;

  const last = draft.measures[draft.measures.length - 1];
  if (last && last.rightBarline === 'double') {
    last.rightBarline = 'single';
  }
  const activeTs = getEffectiveTimeSignature(
    draft.measures,
    draft.meta.timeSignature,
    Math.max(0, draft.measures.length - 1),
  );
  for (let i = 0; i < needed; i++) {
    draft.measures.push(
      createEmptyMeasure(activeTs, {
        rightBarline: i === needed - 1 ? 'double' : 'single',
      }),
    );
  }
  return needed;
}

const initialDemo = createDemoLibrary();

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useCifraStore = create<CifraStoreState>((set, get) => {
  // Sticky horizontal anchor preserved across consecutive ArrowUp/ArrowDown presses
  // so navigating past shorter/mixed-width rows doesn't drift columns horizontally.
  let verticalNavAnchor: {
    songRef: SongDocument;
    measureIndex: number;
    slotIndex: number;
    x: number;
  } | null = null;

  // Tracks the most recently edited song in this session (reference-checked so test/sync
  // state resets automatically fall back to scanning `song.updatedAt`).
  let lastEditedSong: { id: string; songRef: SongDocument } | null = null;

  const resolveDefaultNewSongGenre = (songs: SongDocument[]): string => {
    if (lastEditedSong) {
      const live = songs.find((s) => s.id === lastEditedSong!.id);
      if (live && live === lastEditedSong.songRef) {
        const g = live.meta.genre?.trim();
        if (g) return g;
      }
    }
    let bestSong: SongDocument | null = null;
    let bestUpdatedAt = -1;
    for (const s of songs) {
      const g = s.meta.genre?.trim();
      if (!g) continue;
      const ts = s.updatedAt ?? 0;
      if (ts > bestUpdatedAt) {
        bestUpdatedAt = ts;
        bestSong = s;
      }
    }
    return bestSong?.meta.genre.trim() || 'Samba';
  };

  const commitSongChange = (
    updater: (draft: SongDocument) => void,
    options: {
      pushUndo?: boolean;
      clearGhost?: boolean;
      keepRhythmEdit?: boolean;
      keepStaffEdit?: boolean;
    } = {},
  ) => {
    const {
      pushUndo = true,
      clearGhost = true,
      keepRhythmEdit = false,
      keepStaffEdit = false,
    } = options;
    const state = get();
    const current = state.songs.find((s) => s.id === state.activeSongId) ?? state.songs[0];
    if (!current) return;

    const prevSnapshot = pushUndo ? cloneSong(current) : null;
    const nextSong = cloneSong(current);
    updater(nextSong);
    nextSong.updatedAt = Date.now();

    const computeLiveSuggestions = (song: SongDocument | undefined): PatternSuggestion[] => {
      if (!song) return [];
      return filterDismissedSuggestions(
        song.measures,
        analyzePatterns(song.measures),
        song.dismissedSuggestionIds,
      );
    };

    const nextSongs = state.songs.map((s) => (s.id === nextSong.id ? nextSong : s));
    const suggestions = computeLiveSuggestions(nextSong);
    lastEditedSong = { id: nextSong.id, songRef: nextSong };

    set({
      songs: nextSongs,
      dismissedSuggestionIds: nextSong.dismissedSuggestionIds ?? [],
      liveSuggestions: suggestions,
      sidebarNavActive: false,
      ghostSectionPaste: clearGhost ? null : state.ghostSectionPaste,
      rhythmEdit: keepRhythmEdit ? state.rhythmEdit : null,
      staffEdit: keepStaffEdit ? state.staffEdit : null,
      undoStack: prevSnapshot ? [...state.undoStack.slice(-79), prevSnapshot] : state.undoStack,
      redoStack: prevSnapshot ? [] : state.redoStack,
    });

    void saveSongToDb(nextSong);
  };

  const trimSyncedSongIfNeeded = (
    songs: SongDocument[],
    songId: string,
  ): { songs: SongDocument[]; trimmedSong: SongDocument | null } => {
    const target = songs.find((s) => s.id === songId);
    if (!target || !songHasSyncPoints(target) || !hasTrailingEmptyMeasures(target.measures)) {
      return { songs, trimmedSong: null };
    }
    const cloned = cloneSong(target);
    if (trimTrailingEmptyMeasures(cloned) <= 0) {
      return { songs, trimmedSong: null };
    }
    cloned.updatedAt = Date.now();
    if (lastEditedSong && lastEditedSong.id === cloned.id) {
      lastEditedSong = { id: cloned.id, songRef: cloned };
    }
    return {
      songs: songs.map((s) => (s.id === cloned.id ? cloned : s)),
      trimmedSong: cloned,
    };
  };

  return {
    initialized: false,
    setlists: initialDemo.setlists,
    songs: initialDemo.songs,
    activeSongId: initialDemo.songs[0].id,
    activeSetlistId: initialDemo.setlists[0]?.id ?? null,

    cursor: { measureIndex: 0, slotIndex: 0 },
    selection: null,
    clipboard: null,
    editorMode: 'chord',
    focusMode: true,
    linearView: false,
    sheetZoom: 1.0,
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
    sidebarOpen: true,
    sidebarExpanded: false,
    sidebarNavActive: false,
    inspectorOpen: true,
    commandPaletteOpen: false,
    patternModalOpen: false,
    duplicateModalOpen: false,
    inlineTextEdit: null,
    secondaryChordEdit: null,
    rhythmEdit: null,
    staffEdit: null,
    selectedNavJumpMeasure: null,
    ghostSectionPaste: null,
    pendingImportConflicts: null,

    liveSuggestions: filterDismissedSuggestions(
      initialDemo.songs[0].measures,
      analyzePatterns(initialDemo.songs[0].measures),
      initialDemo.songs[0].dismissedSuggestionIds,
    ),
    dismissedSuggestionIds: initialDemo.songs[0].dismissedSuggestionIds ?? [],

    undoStack: [],
    redoStack: [],

    audioRuntime: {
      backend: 'none',
      isPlaying: false,
      currentTimeMs: 0,
      durationMs: 0,
      playbackRate: 1.0,
      loopA: null,
      loopB: null,
      autoRewindOnResume: false,
      error: null,
      ready: false,
    },
    syncMode: 'off',
    syncTapMode: 'per-beat',
    pickingAnchor: false,
    activeSyncPosition: null,
    syncCheckpoints: [],
    syncGhostEstimatedTotal: null,
    toastMessage: null,

    initLibrary: async () => {
      try {
        lastEditedSong = null;
        // loadOrSeedLibrary() already returns normalized setlists and ordered songs
        const { setlists: normalizedSetlists, songs } = await loadOrSeedLibrary();
        const savedId = loadLastActiveSongId();
        const restoredSong = (savedId ? songs.find((s) => s.id === savedId) : undefined) ?? songs[0];
        const matchingSetlist =
          restoredSong &&
          normalizedSetlists.find((sl) =>
            sl.entries?.some((e) => e.songId === restoredSong.id),
          );
        set({
          initialized: true,
          setlists: normalizedSetlists,
          songs,
          activeSongId: restoredSong?.id ?? '',
          activeSetlistId: matchingSetlist?.id ?? null,
          dismissedSuggestionIds: restoredSong?.dismissedSuggestionIds ?? [],
          liveSuggestions: restoredSong
            ? filterDismissedSuggestions(
                restoredSong.measures,
                analyzePatterns(restoredSong.measures),
                restoredSong.dismissedSuggestionIds,
              )
            : [],
        });
      } catch {
        set({ initialized: true });
      }
    },

    applySyncedLibrary: (incomingSetlists, incomingSongs) => {
      lastEditedSong = null;
      const state = get();
      const safeSongs =
        incomingSongs.length > 0
          ? incomingSongs
          : [createNewSong(incomingSetlists[0]?.id ?? 'sl_default', 0, 'Nova Música', 'Samba')];
      const normalizedSetlists = normalizeLibrarySetlists(incomingSetlists, safeSongs);
      const stillHasActiveSong = safeSongs.find((s) => s.id === state.activeSongId);
      const nextActiveSong = stillHasActiveSong ?? safeSongs[0];
      const stillHasActiveSetlist =
        state.activeSetlistId && normalizedSetlists.some((sl) => sl.id === state.activeSetlistId)
          ? state.activeSetlistId
          : null;

      const maxMeasureIdx = Math.max(0, nextActiveSong.measures.length - 1);
      const clampedMeasureIdx = Math.min(state.cursor.measureIndex, maxMeasureIdx);
      const maxSlotIdx = Math.max(
        0,
        (nextActiveSong.measures[clampedMeasureIdx]?.slots.length ?? 1) - 1,
      );
      const clampedSlotIdx = Math.min(state.cursor.slotIndex, maxSlotIdx);

      set({
        setlists: normalizedSetlists,
        songs: safeSongs,
        activeSongId: nextActiveSong.id,
        activeSetlistId: stillHasActiveSetlist,
        cursor: { measureIndex: clampedMeasureIdx, slotIndex: clampedSlotIdx },
        selection: null,
        dismissedSuggestionIds: nextActiveSong.dismissedSuggestionIds ?? [],
        liveSuggestions: filterDismissedSuggestions(
          nextActiveSong.measures,
          analyzePatterns(nextActiveSong.measures),
          nextActiveSong.dismissedSuggestionIds,
        ),
      });
    },

    getActiveSong: () => {
      const s = get();
      return s.songs.find((song) => song.id === s.activeSongId) ?? s.songs[0];
    },

    showToast: (msg) => {
      if (toastTimer) clearTimeout(toastTimer);
      set({ toastMessage: msg });
      toastTimer = setTimeout(() => set({ toastMessage: null }), 2600);
    },

    setActiveSetlistId: (setlistId) => {
      set({ activeSetlistId: setlistId });
    },

    selectSong: (songId, setlistId) => {
      const state = get();
      const target = state.songs.find((s) => s.id === songId);
      if (!target) return;

      // If leaving editor mode on a song that has audio sync points, trim trailing empty bars
      let nextSongs = state.songs;
      let trimmedOutgoing: SongDocument | null = null;
      if ((!state.focusMode || state.syncMode === 'active') && state.activeSongId !== songId) {
        const res = trimSyncedSongIfNeeded(state.songs, state.activeSongId);
        nextSongs = res.songs;
        trimmedOutgoing = res.trimmedSong;
      }

      let nextSetlistId: string | null = state.activeSetlistId;
      if (setlistId !== undefined) {
        nextSetlistId = setlistId;
      } else if (nextSetlistId) {
        const currentSl = state.setlists.find((sl) => sl.id === nextSetlistId);
        const isInCurrent = currentSl?.entries?.some((e) => e.songId === songId);
        if (!isInCurrent) nextSetlistId = null;
      }

      const stageOverride = state.focusMode
        ? resolvePlaylistStageTranspose(target, state.setlists, nextSetlistId)
        : { semitones: 0, preferFlat: false };

      saveLastActiveSongId(songId);
      useSettingsStore.getState().recordSongViewed(songId);
      if (!steppingViaSetlistNavigation) {
        // Manual song selection refreshes the `lastViewed` snapshot to match the freshly updated list
        stageLastViewedNavSnapshot = null;
      }
      set({
        ...(trimmedOutgoing ? { songs: nextSongs } : {}),
        activeSongId: songId,
        activeSetlistId: nextSetlistId,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        ghostSectionPaste: null,
        inlineTextEdit: null,
        rhythmEdit: null,
        staffEdit: null,
        stageCurrentPage: 0,
        stageAutoScrollActive: false,
        stageAutoScrollBeat: 0,
        stageAutoScrollCountInBeat: null,
        stageAutoScrollSeekTargetBeat: null,
        stageTransposeSemitones: stageOverride.semitones,
        stagePreferFlat: stageOverride.preferFlat,
        undoStack: [],
        redoStack: [],
        dismissedSuggestionIds: target.dismissedSuggestionIds ?? [],
        liveSuggestions: filterDismissedSuggestions(
          target.measures,
          analyzePatterns(target.measures),
          target.dismissedSuggestionIds,
        ),
        syncMode: 'off',
        pickingAnchor: false,
        activeSyncPosition: null,
        syncCheckpoints: [],
        syncGhostEstimatedTotal: null,
      });
      if (trimmedOutgoing) {
        void saveSongToDb(trimmedOutgoing);
      }
    },

    addSong: (setlistId, title = 'Nova Música', genre) => {
      const state = get();
      const targetSetlistId =
        setlistId === undefined ? state.activeSetlistId : setlistId;
      const fallbackSlId = targetSetlistId ?? state.setlists[0]?.id ?? 'setlist_1';
      const resolvedGenre = genre?.trim() || resolveDefaultNewSongGenre(state.songs);
      const song = createNewSong(fallbackSlId, state.songs.length, title, resolvedGenre);
      lastEditedSong = { id: song.id, songRef: song };

      let nextSetlists = state.setlists;
      let updatedSl: Setlist | undefined;
      if (targetSetlistId) {
        nextSetlists = state.setlists.map((sl) => {
          if (sl.id !== targetSetlistId) return sl;
          const entries = [...(sl.entries ?? []), { songId: song.id }];
          updatedSl = { ...sl, entries, updatedAt: Date.now() };
          return updatedSl;
        });
      }

      const trimmedRes =
        !state.focusMode || state.syncMode === 'active'
          ? trimSyncedSongIfNeeded(state.songs, state.activeSongId)
          : { songs: state.songs, trimmedSong: null };

      set({
        songs: [...trimmedRes.songs, song],
        setlists: nextSetlists,
        activeSongId: song.id,
        activeSetlistId: targetSetlistId ?? null,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        ghostSectionPaste: null,
        inlineTextEdit: null,
        rhythmEdit: null,
        staffEdit: null,
        stageCurrentPage: 0,
        stageAutoScrollActive: false,
        stageAutoScrollBeat: 0,
        stageAutoScrollCountInBeat: null,
        stageAutoScrollSeekTargetBeat: null,
        stageTransposeSemitones: 0,
        stagePreferFlat: false,
        undoStack: [],
        redoStack: [],
        dismissedSuggestionIds: [],
        liveSuggestions: [],
      });
      if (trimmedRes.trimmedSong) void saveSongToDb(trimmedRes.trimmedSong);
      void saveSongToDb(song);
      if (updatedSl) void saveSetlistToDb(updatedSl);
      saveLastActiveSongId(song.id);
    },

    duplicateSong: (songId) => {
      const state = get();
      const sourceIdx = state.songs.findIndex((s) => s.id === songId);
      if (sourceIdx === -1) return null;
      const source = state.songs[sourceIdx];
      const cloned = cloneSong(source);
      const now = Date.now();
      const normTitle = normalizeSongTitleKey(source.meta.title);
      const nextVersionLabel = getNextAutoVersionLabel(state.songs, normTitle);

      const freshMeasures = cloneMeasuresFresh(cloned.measures);
      let remappedDismissed: string[] | undefined;
      if (cloned.dismissedSuggestionIds && cloned.dismissedSuggestionIds.length > 0) {
        const idMap = new Map<string, string>();
        cloned.measures.forEach((m, idx) => {
          const fresh = freshMeasures[idx];
          if (m.id && fresh?.id) idMap.set(m.id, fresh.id);
        });
        remappedDismissed = cloned.dismissedSuggestionIds.map((entry) =>
          entry
            .split(':')
            .map((part) => idMap.get(part) ?? part)
            .join(':'),
        );
      }

      const duplicate: SongDocument = {
        ...cloned,
        id: genId('song'),
        order: state.songs.length,
        meta: {
          ...cloned.meta,
          version: nextVersionLabel,
        },
        measures: freshMeasures,
        ...(remappedDismissed ? { dismissedSuggestionIds: remappedDismissed } : {}),
        createdAt: now,
        updatedAt: now,
      };

      const nextSongs = [...state.songs];
      nextSongs.splice(sourceIdx + 1, 0, duplicate);

      saveLastActiveSongId(duplicate.id);
      useSettingsStore.getState().recordSongViewed(duplicate.id);
      set({
        songs: nextSongs,
        activeSongId: duplicate.id,
        activeSetlistId: null,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        ghostSectionPaste: null,
        inlineTextEdit: null,
        rhythmEdit: null,
        staffEdit: null,
        stageCurrentPage: 0,
        stageAutoScrollActive: false,
        stageAutoScrollBeat: 0,
        stageAutoScrollCountInBeat: null,
        stageAutoScrollSeekTargetBeat: null,
        stageTransposeSemitones: 0,
        stagePreferFlat: false,
        undoStack: [],
        redoStack: [],
        dismissedSuggestionIds: duplicate.dismissedSuggestionIds ?? [],
        liveSuggestions: filterDismissedSuggestions(
          duplicate.measures,
          analyzePatterns(duplicate.measures),
          duplicate.dismissedSuggestionIds,
        ),
        syncMode: 'off',
        pickingAnchor: false,
        activeSyncPosition: null,
      });
      void saveSongToDb(duplicate);
      get().showToast(
        `Música duplicada: "${duplicate.meta.title || 'Sem Título'}" (${nextVersionLabel})`,
      );
      return duplicate;
    },

    importSongDocument: (song) => {
      const state = get();
      const targetSetlist =
        song.setlistId || state.activeSetlistId || state.setlists[0]?.id || 'setlist_1';
      const normalized = { ...song, setlistId: targetSetlist };

      // Detect duplicate song title -> prompt user (keep old, replace old, or keep both as new version)
      const normTitle = normalizeSongTitleKey(normalized.meta.title);
      const existingMatches = normTitle
        ? state.songs.filter((s) => normalizeSongTitleKey(s.meta.title) === normTitle)
        : [];
      if (existingMatches.length > 0) {
        set({
          pendingImportConflicts: {
            setlists: [],
            songs: [normalized],
            standaloneTargetSetlistId: targetSetlist,
            conflicts: [
              {
                incomingIndex: 0,
                incomingSong: normalized,
                existingSong: existingMatches[0],
                existingCount: existingMatches.length,
              },
            ],
            currentConflictIdx: 0,
            decisions: {},
          },
        });
        return;
      }

      let updatedSl: Setlist | undefined;
      const nextSetlists = state.setlists.map((sl) => {
        if (sl.id !== targetSetlist) return sl;
        if (sl.entries?.some((e) => e.songId === normalized.id)) return sl;
        updatedSl = {
          ...sl,
          entries: [...(sl.entries ?? []), { songId: normalized.id }],
          updatedAt: Date.now(),
        };
        return updatedSl;
      });

      set({
        songs: [...state.songs, normalized],
        setlists: nextSetlists,
        activeSongId: normalized.id,
        activeSetlistId: updatedSl ? targetSetlist : state.activeSetlistId,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        dismissedSuggestionIds: normalized.dismissedSuggestionIds ?? [],
        liveSuggestions: filterDismissedSuggestions(
          normalized.measures,
          analyzePatterns(normalized.measures),
          normalized.dismissedSuggestionIds,
        ),
      });
      void saveSongToDb(normalized);
      if (updatedSl) void saveSetlistToDb(updatedSl);
      saveLastActiveSongId(normalized.id);
      get().showToast(`"${normalized.meta.title}" importada!`);
    },

    importCifraBundle: (rawJson, options) => {
      const bundle = isIrealInput(rawJson)
        ? parseIrealToCifraBundle(rawJson)
        : parseCifraBundle(rawJson);
      const state = get();
      const fallbackSetlistId =
        state.activeSetlistId ?? state.setlists[0]?.id ?? 'setlist_1';
      const { setlists: newSetlists, songs: preparedSongs } = prepareCifraBundleForImport(
        bundle,
        state.setlists.length,
        fallbackSetlistId,
      );

      // Optional automated merge directly into an existing setlist by name (e.g. inbox auto-import)
      const targetNameNorm = options?.targetSetlistName
        ? normalizeSongTitleKey(options.targetSetlistName)
        : '';
      const existingTargetSetlist = targetNameNorm
        ? state.setlists.find((sl) => normalizeSongTitleKey(sl.name) === targetNameNorm)
        : undefined;

      if (existingTargetSetlist && options?.skipExistingTitles) {
        const existingResolved = getSetlistEntries(existingTargetSetlist, state.songs);
        const existingEntries = existingResolved.map((r) => r.entry);
        const existingTitlesInSetlist = new Set<string>();
        for (const { song } of existingResolved) {
          if (song.meta.title) {
            existingTitlesInSetlist.add(normalizeSongTitleKey(song.meta.title));
          }
        }

        const songsToAdd: SongDocument[] = [];
        let skippedCount = 0;
        const maxOrder = state.songs.reduce((m, s) => Math.max(m, s.order ?? 0), 0);

        for (const s of preparedSongs) {
          const normTitle = normalizeSongTitleKey(s.meta.title);
          if (existingTitlesInSetlist.has(normTitle)) {
            skippedCount += 1;
            continue;
          }
          existingTitlesInSetlist.add(normTitle);
          songsToAdd.push({
            ...s,
            setlistId: existingTargetSetlist.id,
            order: maxOrder + songsToAdd.length + 1,
          });
        }

        if (songsToAdd.length === 0) {
          get().showToast(
            `Nenhuma música nova para importar em "${existingTargetSetlist.name}".`,
          );
          return {
            importedCount: 0,
            skippedCount,
            setlistName: existingTargetSetlist.name,
            totalInSetlist: existingEntries.length,
          };
        }

        const updatedTargetSetlist: Setlist = {
          ...existingTargetSetlist,
          collapsed: false,
          updatedAt: Date.now(),
          entries: [
            ...existingEntries,
            ...songsToAdd.map((s) => ({ songId: s.id })),
          ],
        };

        const nextSetlists = state.setlists.map((sl) =>
          sl.id === existingTargetSetlist.id ? updatedTargetSetlist : sl,
        );
        const nextSongs = [...state.songs, ...songsToAdd];
        const firstSong = songsToAdd[0];

        set({
          setlists: nextSetlists,
          songs: nextSongs,
          activeSongId: firstSong.id,
          activeSetlistId: existingTargetSetlist.id,
          cursor: { measureIndex: 0, slotIndex: 0 },
          selection: null,
          ghostSectionPaste: null,
          inlineTextEdit: null,
          dismissedSuggestionIds: firstSong.dismissedSuggestionIds ?? [],
          liveSuggestions: filterDismissedSuggestions(
            firstSong.measures,
            analyzePatterns(firstSong.measures),
            firstSong.dismissedSuggestionIds,
          ),
        });

        void saveSetlistToDb(updatedTargetSetlist);
        void saveSongsToDb(songsToAdd);
        saveLastActiveSongId(firstSong.id);

        get().showToast(
          `${songsToAdd.length} música${songsToAdd.length > 1 ? 's' : ''} importada${songsToAdd.length > 1 ? 's' : ''} em "${existingTargetSetlist.name}"!`,
        );

        return {
          importedCount: songsToAdd.length,
          skippedCount,
          setlistName: existingTargetSetlist.name,
          totalInSetlist: updatedTargetSetlist.entries?.length ?? 0,
        };
      }

      // Interactive import: detect any incoming songs whose normalized title already exists in the library
      const conflicts: PendingImportConflictItem[] = [];
      preparedSongs.forEach((incomingSong, incomingIndex) => {
        const normTitle = normalizeSongTitleKey(incomingSong.meta.title);
        if (!normTitle) return;
        const matches = state.songs.filter(
          (s) => normalizeSongTitleKey(s.meta.title) === normTitle,
        );
        if (matches.length > 0) {
          conflicts.push({
            incomingIndex,
            incomingSong,
            existingSong: matches[0],
            existingCount: matches.length,
          });
        }
      });

      if (conflicts.length > 0) {
        set({
          pendingImportConflicts: {
            setlists: newSetlists,
            songs: preparedSongs,
            conflicts,
            currentConflictIdx: 0,
            decisions: {},
          },
        });
        return {
          importedCount: 0,
          skippedCount: 0,
          pendingConflicts: conflicts.length,
          setlistName: newSetlists[0]?.name,
        };
      }

      // Default behavior (no duplicates): create imported setlist(s) cleanly
      const newSongs = preparedSongs;
      const nextSetlists = [...state.setlists, ...newSetlists];
      const nextSongs = [...state.songs, ...newSongs];
      const firstSong = newSongs[0];
      const firstSetlist = newSetlists[0] ?? null;

      set({
        setlists: nextSetlists,
        songs: nextSongs,
        activeSongId: firstSong.id,
        activeSetlistId: firstSetlist ? firstSetlist.id : null,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        ghostSectionPaste: null,
        inlineTextEdit: null,
        rhythmEdit: null,
        staffEdit: null,
        dismissedSuggestionIds: firstSong.dismissedSuggestionIds ?? [],
        liveSuggestions: filterDismissedSuggestions(
          firstSong.measures,
          analyzePatterns(firstSong.measures),
          firstSong.dismissedSuggestionIds,
        ),
      });

      for (const sl of newSetlists) void saveSetlistToDb(sl);
      void saveSongsToDb(newSongs);
      saveLastActiveSongId(firstSong.id);

      if (newSetlists.length > 0) {
        get().showToast(
          `Setlist "${newSetlists[0].name}" importada (${newSongs.length} música${newSongs.length > 1 ? 's' : ''})!`,
        );
      } else {
        get().showToast(
          `${newSongs.length} cifra${newSongs.length > 1 ? 's' : ''} importada${newSongs.length > 1 ? 's' : ''} em Todas as músicas!`,
        );
      }

      return {
        importedCount: newSongs.length,
        skippedCount: 0,
        setlistName: newSetlists[0]?.name,
        totalInSetlist: newSongs.length,
      };
    },

    resolveImportConflict: (action, applyToAll) => {
      const state = get();
      const session = state.pendingImportConflicts;
      if (!session) return;

      const cur = session.conflicts[session.currentConflictIdx];
      if (!cur) return;

      const nextDecisions: Record<number, DuplicateResolution> = {
        ...session.decisions,
        [cur.incomingIndex]: action,
      };

      if (applyToAll) {
        for (let i = session.currentConflictIdx; i < session.conflicts.length; i++) {
          nextDecisions[session.conflicts[i].incomingIndex] = action;
        }
      } else if (session.currentConflictIdx + 1 < session.conflicts.length) {
        set({
          pendingImportConflicts: {
            ...session,
            decisions: nextDecisions,
            currentConflictIdx: session.currentConflictIdx + 1,
          },
        });
        return;
      }

      // Finalize the entire import applying every per-song decision!
      const conflictByIdx = new Map(session.conflicts.map((c) => [c.incomingIndex, c]));
      let workingSongs = [...state.songs];
      const songsToPersist = new Map<string, SongDocument>();
      const incomingIdToFinalId = new Map<string, string>();

      let addedCount = 0;
      let replacedCount = 0;
      let keptExistingCount = 0;
      let newVersionsCount = 0;
      let firstAffectedSongId: string | null = null;
      let maxOrder = workingSongs.reduce((m, s) => Math.max(m, s.order ?? 0), 0);

      session.songs.forEach((incomingSong, idx) => {
        const conflict = conflictByIdx.get(idx);
        const decision = conflict ? (nextDecisions[idx] ?? 'keep-existing') : undefined;

        if (!conflict) {
          maxOrder += 1;
          const added: SongDocument = { ...incomingSong, order: maxOrder };
          workingSongs.push(added);
          songsToPersist.set(added.id, added);
          incomingIdToFinalId.set(incomingSong.id, added.id);
          addedCount += 1;
          if (!firstAffectedSongId) firstAffectedSongId = added.id;
          return;
        }

        const existing =
          workingSongs.find((s) => s.id === conflict.existingSong.id) ?? conflict.existingSong;

        if (decision === 'keep-existing') {
          incomingIdToFinalId.set(incomingSong.id, existing.id);
          keptExistingCount += 1;
          if (!firstAffectedSongId) firstAffectedSongId = existing.id;
          return;
        }

        if (decision === 'replace-existing') {
          const replaced: SongDocument = {
            ...incomingSong,
            id: existing.id,
            setlistId: existing.setlistId,
            order: existing.order,
            createdAt: existing.createdAt,
            updatedAt: Date.now(),
            // Preserve existing audio/sync if the newly imported file doesn't carry audio
            audio: incomingSong.audio ?? existing.audio,
            meta: {
              ...incomingSong.meta,
              version: incomingSong.meta.version?.trim() || existing.meta.version,
            },
          };
          workingSongs = workingSongs.map((s) => (s.id === existing.id ? replaced : s));
          songsToPersist.set(replaced.id, replaced);
          incomingIdToFinalId.set(incomingSong.id, replaced.id);
          replacedCount += 1;
          if (!firstAffectedSongId) firstAffectedSongId = replaced.id;
          return;
        }

        // decision === 'keep-both' (save as an independent new version with automatic "Versão 1", "Versão 2"...)
        const normTitle = normalizeSongTitleKey(incomingSong.meta.title);
        let unlabeledAssigned = 0;
        workingSongs = workingSongs.map((s) => {
          if (normalizeSongTitleKey(s.meta.title) === normTitle && !s.meta.version?.trim()) {
            unlabeledAssigned += 1;
            const labeled: SongDocument = {
              ...s,
              meta: { ...s.meta, version: `Versão ${unlabeledAssigned}` },
              updatedAt: Date.now(),
            };
            songsToPersist.set(labeled.id, labeled);
            return labeled;
          }
          return s;
        });

        const nextVerLabel =
          incomingSong.meta.version?.trim() || getNextAutoVersionLabel(workingSongs, normTitle);
        maxOrder += 1;
        const versionedSong: SongDocument = {
          ...incomingSong,
          order: maxOrder,
          meta: {
            ...incomingSong.meta,
            version: nextVerLabel,
          },
        };
        workingSongs.push(versionedSong);
        songsToPersist.set(versionedSong.id, versionedSong);
        incomingIdToFinalId.set(incomingSong.id, versionedSong.id);
        addedCount += 1;
        newVersionsCount += 1;
        if (!firstAffectedSongId) firstAffectedSongId = versionedSong.id;
      });

      // Remap setlist entries to point to the resolved final song IDs
      const finalNewSetlists: Setlist[] = session.setlists.map((sl) => {
        const seen = new Set<string>();
        const remappedEntries = (sl.entries ?? [])
          .map((e) => ({
            ...e,
            songId: incomingIdToFinalId.get(e.songId) ?? e.songId,
          }))
          .filter((e) => {
            if (seen.has(e.songId)) return false;
            seen.add(e.songId);
            return true;
          });
        return { ...sl, entries: remappedEntries };
      });

      let nextSetlists = [...state.setlists, ...finalNewSetlists];
      const setlistsToPersist: Setlist[] = [...finalNewSetlists];

      if (session.standaloneTargetSetlistId && session.setlists.length === 0 && firstAffectedSongId) {
        const targetSlId = session.standaloneTargetSetlistId;
        const resolvedId = firstAffectedSongId;
        nextSetlists = nextSetlists.map((sl) => {
          if (sl.id !== targetSlId) return sl;
          if (sl.entries?.some((e) => e.songId === resolvedId)) return sl;
          const updated: Setlist = {
            ...sl,
            collapsed: false,
            updatedAt: Date.now(),
            entries: [...(sl.entries ?? []), { songId: resolvedId }],
          };
          setlistsToPersist.push(updated);
          return updated;
        });
      }

      const activeSong =
        workingSongs.find((s) => s.id === firstAffectedSongId) ??
        workingSongs.find((s) => s.id === state.activeSongId) ??
        workingSongs[0];
      const nextActiveSetlistId =
        finalNewSetlists[0]?.id ??
        (session.standaloneTargetSetlistId ?? state.activeSetlistId);

      set({
        pendingImportConflicts: null,
        setlists: nextSetlists,
        songs: workingSongs,
        activeSongId: activeSong.id,
        activeSetlistId: nextActiveSetlistId,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        ghostSectionPaste: null,
        inlineTextEdit: null,
        rhythmEdit: null,
        staffEdit: null,
        dismissedSuggestionIds: activeSong.dismissedSuggestionIds ?? [],
        liveSuggestions: filterDismissedSuggestions(
          activeSong.measures,
          analyzePatterns(activeSong.measures),
          activeSong.dismissedSuggestionIds,
        ),
      });

      for (const sl of setlistsToPersist) void saveSetlistToDb(sl);
      for (const s of songsToPersist.values()) void saveSongToDb(s);
      saveLastActiveSongId(activeSong.id);

      const summaryParts: string[] = [];
      if (addedCount > 0) {
        summaryParts.push(
          newVersionsCount > 0
            ? `${addedCount} adicionada${addedCount > 1 ? 's' : ''} (${newVersionsCount} nova${newVersionsCount > 1 ? 's' : ''} versão)`
            : `${addedCount} adicionada${addedCount > 1 ? 's' : ''}`,
        );
      }
      if (replacedCount > 0) {
        summaryParts.push(`${replacedCount} substituída${replacedCount > 1 ? 's' : ''}`);
      }
      if (keptExistingCount > 0) {
        summaryParts.push(`${keptExistingCount} mantida${keptExistingCount > 1 ? 's' : ''}`);
      }
      get().showToast(
        summaryParts.length > 0
          ? `Importação concluída: ${summaryParts.join(' · ')}.`
          : 'Importação concluída!',
      );
    },

    cancelImportConflict: () => {
      set({ pendingImportConflicts: null });
      get().showToast('Importação cancelada.');
    },

    deleteSong: (songId) => {
      const state = get();
      if (state.songs.length <= 1) {
        get().showToast('Mantenha pelo menos uma música na biblioteca.');
        return;
      }
      const nextSongs = state.songs.filter((s) => s.id !== songId);
      const changedSetlists: Setlist[] = [];
      const nextSetlists = state.setlists.map((sl) => {
        if (!sl.entries?.some((e) => e.songId === songId)) return sl;
        const updated = {
          ...sl,
          updatedAt: Date.now(),
          entries: sl.entries.filter((e) => e.songId !== songId),
        };
        changedSetlists.push(updated);
        return updated;
      });
      const nextActive =
        state.activeSongId === songId ? nextSongs[0].id : state.activeSongId;
      const activeObj = nextSongs.find((s) => s.id === nextActive) ?? nextSongs[0];
      set({
        songs: nextSongs,
        setlists: nextSetlists,
        activeSongId: nextActive,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        dismissedSuggestionIds: activeObj.dismissedSuggestionIds ?? [],
        liveSuggestions: filterDismissedSuggestions(
          activeObj.measures,
          analyzePatterns(activeObj.measures),
          activeObj.dismissedSuggestionIds,
        ),
      });
      saveLastActiveSongId(nextActive);
      for (const sl of changedSetlists) void saveSetlistToDb(sl);
      void deleteSongFromDb(songId);
      if (isNativeMacApp()) {
        void fetch(`/api/local-audio/file/${encodeURIComponent(songId)}`, {
          method: 'DELETE',
        }).catch(() => {});
      }
    },

    deleteSongs: (songIds) => {
      const state = get();
      const uniqueIds = Array.from(new Set(songIds)).filter((id) =>
        state.songs.some((s) => s.id === id),
      );
      if (uniqueIds.length === 0) return;

      const removableSet = new Set(uniqueIds);
      let remaining = state.songs.filter((s) => !removableSet.has(s.id));
      let keptOneFallback = false;
      if (remaining.length === 0) {
        // Keep at least one song in library
        const keeper = state.songs[0];
        removableSet.delete(keeper.id);
        remaining = [keeper];
        keptOneFallback = true;
      }
      const deletedIds = Array.from(removableSet);
      if (deletedIds.length === 0) {
        get().showToast('Mantenha pelo menos uma música na biblioteca.');
        return;
      }

      const now = Date.now();
      const changedSetlists: Setlist[] = [];
      const nextSetlists = state.setlists.map((sl) => {
        if (!sl.entries?.some((e) => removableSet.has(e.songId))) return sl;
        const updated: Setlist = {
          ...sl,
          updatedAt: now,
          entries: sl.entries.filter((e) => !removableSet.has(e.songId)),
        };
        changedSetlists.push(updated);
        return updated;
      });

      const nextActive = removableSet.has(state.activeSongId)
        ? remaining[0].id
        : state.activeSongId;
      const activeObj = remaining.find((s) => s.id === nextActive) ?? remaining[0];

      set({
        songs: remaining,
        setlists: nextSetlists,
        activeSongId: nextActive,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        dismissedSuggestionIds: activeObj.dismissedSuggestionIds ?? [],
        liveSuggestions: filterDismissedSuggestions(
          activeObj.measures,
          analyzePatterns(activeObj.measures),
          activeObj.dismissedSuggestionIds,
        ),
      });
      saveLastActiveSongId(nextActive);
      for (const sl of changedSetlists) void saveSetlistToDb(sl);
      for (const id of deletedIds) {
        void deleteSongFromDb(id);
        if (isNativeMacApp()) {
          void fetch(`/api/local-audio/file/${encodeURIComponent(id)}`, {
            method: 'DELETE',
          }).catch(() => {});
        }
      }
      get().showToast(
        keptOneFallback
          ? `${deletedIds.length} música${deletedIds.length > 1 ? 's' : ''} excluída${deletedIds.length > 1 ? 's' : ''} (1 mantida na biblioteca).`
          : `${deletedIds.length} música${deletedIds.length > 1 ? 's' : ''} excluída${deletedIds.length > 1 ? 's' : ''}.`,
      );
    },

    renameSongVersion: (songId, versionLabel) => {
      const state = get();
      const target = state.songs.find((s) => s.id === songId);
      if (!target) return;
      const trimmed = versionLabel?.trim() || undefined;
      if ((target.meta.version?.trim() || undefined) === trimmed) return;
      const updated: SongDocument = {
        ...target,
        meta: {
          ...target.meta,
          version: trimmed,
        },
        updatedAt: Date.now(),
      };
      set({
        songs: state.songs.map((s) => (s.id === songId ? updated : s)),
      });
      lastEditedSong = { id: updated.id, songRef: updated };
      void saveSongToDb(updated);
      get().showToast(
        trimmed
          ? `Versão renomeada para "${trimmed}"`
          : 'Rótulo de versão removido',
      );
    },

    mergeDuplicateVersions: (keepSongId, removeSongIds) => {
      const state = get();
      const keeper = state.songs.find((s) => s.id === keepSongId);
      if (!keeper) return;
      const removeSet = new Set(
        removeSongIds.filter((id) => id !== keepSongId && state.songs.some((s) => s.id === id)),
      );
      if (removeSet.size === 0) return;

      const now = Date.now();
      const changedSetlists: Setlist[] = [];
      const nextSetlists = state.setlists.map((sl) => {
        const entries = sl.entries ?? [];
        if (!entries.some((e) => removeSet.has(e.songId))) return sl;
        const seen = new Set<string>();
        const nextEntries: SetlistEntry[] = [];
        for (const entry of entries) {
          const mappedSongId = removeSet.has(entry.songId) ? keepSongId : entry.songId;
          if (seen.has(mappedSongId)) {
            // If keeper already present without targetKey and redirected entry has one, preserve it
            if (mappedSongId === keepSongId && entry.targetKey) {
              const existing = nextEntries.find((e) => e.songId === keepSongId);
              if (existing && !existing.targetKey) {
                existing.targetKey = entry.targetKey;
              }
            }
            continue;
          }
          seen.add(mappedSongId);
          nextEntries.push({
            ...entry,
            songId: mappedSongId,
          });
        }
        const updated: Setlist = {
          ...sl,
          updatedAt: now,
          entries: nextEntries,
        };
        changedSetlists.push(updated);
        return updated;
      });

      const nextSongs = state.songs.filter((s) => !removeSet.has(s.id));
      const nextActive = removeSet.has(state.activeSongId) ? keepSongId : state.activeSongId;
      const activeObj = nextSongs.find((s) => s.id === nextActive) ?? nextSongs[0];

      set({
        songs: nextSongs,
        setlists: nextSetlists,
        activeSongId: nextActive,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        dismissedSuggestionIds: activeObj.dismissedSuggestionIds ?? [],
        liveSuggestions: filterDismissedSuggestions(
          activeObj.measures,
          analyzePatterns(activeObj.measures),
          activeObj.dismissedSuggestionIds,
        ),
      });
      saveLastActiveSongId(nextActive);
      for (const sl of changedSetlists) void saveSetlistToDb(sl);
      for (const id of removeSet) {
        void deleteSongFromDb(id);
        if (isNativeMacApp()) {
          void fetch(`/api/local-audio/file/${encodeURIComponent(id)}`, {
            method: 'DELETE',
          }).catch(() => {});
        }
      }
      const n = removeSet.size;
      get().showToast(
        `Versões mescladas: ${n} duplicata${n > 1 ? 's' : ''} removida${n > 1 ? 's' : ''}${
          changedSetlists.length > 0
            ? ` · ${changedSetlists.length} setlist${changedSetlists.length > 1 ? 's' : ''} atualizada${changedSetlists.length > 1 ? 's' : ''}`
            : ''
        }.`,
      );
    },

    addSongToSetlist: (setlistId, songId) => {
      const state = get();
      const targetSl = state.setlists.find((sl) => sl.id === setlistId);
      const targetSong = state.songs.find((s) => s.id === songId);
      if (!targetSl || !targetSong) return;
      if (targetSl.entries?.some((e) => e.songId === songId)) {
        get().showToast(`"${targetSong.meta.title}" já está em ${targetSl.name}`);
        return;
      }
      const updatedSl: Setlist = {
        ...targetSl,
        collapsed: false,
        updatedAt: Date.now(),
        entries: [...(targetSl.entries ?? []), { songId }],
      };
      set({
        setlists: state.setlists.map((sl) => (sl.id === setlistId ? updatedSl : sl)),
      });
      void saveSetlistToDb(updatedSl);
      get().showToast(`"${targetSong.meta.title}" adicionada a ${targetSl.name}`);
    },

    addSongsToSetlist: (setlistId, songIds, insertIndex) => {
      const state = get();
      const targetSl = state.setlists.find((sl) => sl.id === setlistId);
      if (!targetSl) return 0;
      const validSongSet = new Set(state.songs.map((s) => s.id));
      const existingEntries = getSetlistEntries(targetSl, state.songs).map((r) => r.entry);
      const existingIds = new Set(existingEntries.map((e) => e.songId));
      const toAdd: SetlistEntry[] = [];
      const seenBatch = new Set<string>();
      for (const id of songIds) {
        if (!validSongSet.has(id) || existingIds.has(id) || seenBatch.has(id)) continue;
        seenBatch.add(id);
        toAdd.push({ songId: id });
      }
      if (toAdd.length === 0) {
        get().showToast(
          songIds.length === 1
            ? `Música já está em ${targetSl.name}`
            : `Todas as músicas selecionadas já estão em ${targetSl.name}`,
        );
        return 0;
      }
      const nextEntries = [...existingEntries];
      if (typeof insertIndex === 'number' && Number.isFinite(insertIndex)) {
        const clamped = Math.max(0, Math.min(nextEntries.length, Math.round(insertIndex)));
        nextEntries.splice(clamped, 0, ...toAdd);
      } else {
        nextEntries.push(...toAdd);
      }
      const updatedSl: Setlist = {
        ...targetSl,
        collapsed: false,
        updatedAt: Date.now(),
        entries: nextEntries,
      };
      set({
        setlists: state.setlists.map((sl) => (sl.id === setlistId ? updatedSl : sl)),
      });
      void saveSetlistToDb(updatedSl);
      if (toAdd.length === 1) {
        const song = state.songs.find((s) => s.id === toAdd[0].songId);
        get().showToast(`"${song?.meta.title || 'Música'}" adicionada a ${targetSl.name}`);
      } else {
        get().showToast(`${toAdd.length} músicas adicionadas a ${targetSl.name}`);
      }
      return toAdd.length;
    },

    reorderSongInSetlist: (setlistId, fromIndex, toIndex) => {
      const state = get();
      const targetSl = state.setlists.find((sl) => sl.id === setlistId);
      if (!targetSl) return;
      const resolvedEntries = getSetlistEntries(targetSl, state.songs).map((r) => r.entry);
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= resolvedEntries.length ||
        toIndex >= resolvedEntries.length
      ) {
        return;
      }
      const nextEntries = [...resolvedEntries];
      const [moved] = nextEntries.splice(fromIndex, 1);
      nextEntries.splice(toIndex, 0, moved);
      const updatedSl: Setlist = {
        ...targetSl,
        updatedAt: Date.now(),
        entries: nextEntries,
      };
      set({
        setlists: state.setlists.map((sl) => (sl.id === setlistId ? updatedSl : sl)),
      });
      void saveSetlistToDb(updatedSl);
    },

    switchSetlistEntryVersion: (setlistId, currentSongId, targetSongId) => {
      if (currentSongId === targetSongId) return;
      const state = get();
      const targetSl = state.setlists.find((sl) => sl.id === setlistId);
      const targetSong = state.songs.find((s) => s.id === targetSongId);
      if (!targetSl || !targetSong) return;

      const resolvedEntries = getSetlistEntries(targetSl, state.songs).map((r) => r.entry);
      const nextEntries = resolvedEntries.map((entry) =>
        entry.songId === currentSongId ? { ...entry, songId: targetSongId } : entry,
      );
      const updatedSl: Setlist = {
        ...targetSl,
        updatedAt: Date.now(),
        entries: nextEntries,
      };
      const nextSetlists = state.setlists.map((sl) => (sl.id === setlistId ? updatedSl : sl));

      const wasActiveInThisSetlist =
        state.activeSongId === currentSongId && state.activeSetlistId === setlistId;
      const stageOverride =
        wasActiveInThisSetlist && state.focusMode
          ? resolvePlaylistStageTranspose(targetSong, nextSetlists, setlistId)
          : null;

      set({
        setlists: nextSetlists,
        ...(wasActiveInThisSetlist
          ? {
              activeSongId: targetSongId,
              stageCurrentPage: 0,
              stageAutoScrollActive: false,
              stageAutoScrollBeat: 0,
              stageAutoScrollCountInBeat: null,
              stageAutoScrollSeekTargetBeat: null,
              cursor: { measureIndex: 0, slotIndex: 0 },
              selection: null,
              dismissedSuggestionIds: targetSong.dismissedSuggestionIds ?? [],
              liveSuggestions: filterDismissedSuggestions(
                targetSong.measures,
                analyzePatterns(targetSong.measures),
                targetSong.dismissedSuggestionIds,
              ),
              ...(stageOverride
                ? {
                    stageTransposeSemitones: stageOverride.semitones,
                    stagePreferFlat: stageOverride.preferFlat,
                  }
                : {}),
            }
          : {}),
      });
      void saveSetlistToDb(updatedSl);
      if (wasActiveInThisSetlist) {
        saveLastActiveSongId(targetSongId);
      }
      const verLabel = targetSong.meta.version?.trim() || 'versão selecionada';
      get().showToast(`"${targetSong.meta.title}" na setlist ${targetSl.name}: ${verLabel}`);
    },

    removeSongFromSetlist: (setlistId, songId) => {
      const state = get();
      const targetSl = state.setlists.find((sl) => sl.id === setlistId);
      const targetSong = state.songs.find((s) => s.id === songId);
      if (!targetSl) return;
      const updatedSl: Setlist = {
        ...targetSl,
        updatedAt: Date.now(),
        entries: (targetSl.entries ?? []).filter((e) => e.songId !== songId),
      };
      const nextSetlists = state.setlists.map((sl) => (sl.id === setlistId ? updatedSl : sl));
      const removedActiveFromCurrentSl =
        state.activeSetlistId === setlistId && state.activeSongId === songId;
      set({
        setlists: nextSetlists,
        activeSetlistId: removedActiveFromCurrentSl ? null : state.activeSetlistId,
      });
      void saveSetlistToDb(updatedSl);
      if (targetSong) {
        get().showToast(`"${targetSong.meta.title}" removida de ${targetSl.name}`);
      }
    },

    removeSongsFromSetlist: (setlistId, songIds) => {
      const state = get();
      const targetSl = state.setlists.find((sl) => sl.id === setlistId);
      if (!targetSl) return;
      const removeSet = new Set(songIds);
      const before = targetSl.entries ?? [];
      const after = before.filter((e) => !removeSet.has(e.songId));
      const removedCount = before.length - after.length;
      if (removedCount === 0) return;

      const updatedSl: Setlist = {
        ...targetSl,
        updatedAt: Date.now(),
        entries: after,
      };
      const removedActive =
        state.activeSetlistId === setlistId && removeSet.has(state.activeSongId);
      set({
        setlists: state.setlists.map((sl) => (sl.id === setlistId ? updatedSl : sl)),
        activeSetlistId: removedActive ? null : state.activeSetlistId,
      });
      void saveSetlistToDb(updatedSl);
      get().showToast(
        `${removedCount} música${removedCount > 1 ? 's' : ''} removida${removedCount > 1 ? 's' : ''} de ${targetSl.name}`,
      );
    },

    moveSongsBetweenSetlists: (fromSetlistId, toSetlistId, songIds, mode) => {
      if (fromSetlistId === toSetlistId) return;
      const state = get();
      const fromSl = state.setlists.find((sl) => sl.id === fromSetlistId);
      const toSl = state.setlists.find((sl) => sl.id === toSetlistId);
      if (!fromSl || !toSl) return;

      const selectedSet = new Set(songIds);
      const fromEntries = getSetlistEntries(fromSl, state.songs).map((r) => r.entry);
      const pickedEntries = fromEntries.filter((e) => selectedSet.has(e.songId));
      if (pickedEntries.length === 0) return;

      const toEntries = getSetlistEntries(toSl, state.songs).map((r) => r.entry);
      const existingToIds = new Set(toEntries.map((e) => e.songId));
      const newForTo = pickedEntries
        .filter((e) => !existingToIds.has(e.songId))
        .map((e) => ({ ...e }));

      const now = Date.now();
      const updatedTo: Setlist = {
        ...toSl,
        collapsed: false,
        updatedAt: now,
        entries: [...toEntries, ...newForTo],
      };
      const updatedFrom: Setlist =
        mode === 'move'
          ? {
              ...fromSl,
              updatedAt: now,
              entries: fromEntries.filter((e) => !selectedSet.has(e.songId)),
            }
          : fromSl;

      const movedActive =
        mode === 'move' &&
        state.activeSetlistId === fromSetlistId &&
        selectedSet.has(state.activeSongId);

      set({
        setlists: state.setlists.map((sl) => {
          if (sl.id === toSetlistId) return updatedTo;
          if (mode === 'move' && sl.id === fromSetlistId) return updatedFrom;
          return sl;
        }),
        activeSetlistId: movedActive ? toSetlistId : state.activeSetlistId,
      });
      void saveSetlistToDb(updatedTo);
      if (mode === 'move') void saveSetlistToDb(updatedFrom);

      const n = pickedEntries.length;
      get().showToast(
        mode === 'move'
          ? `${n} música${n > 1 ? 's' : ''} movida${n > 1 ? 's' : ''} para ${toSl.name}`
          : `${newForTo.length} música${newForTo.length !== 1 ? 's' : ''} copiada${newForTo.length !== 1 ? 's' : ''} para ${toSl.name}`,
      );
    },

    addSetlist: (name) => {
      const state = get();
      const now = Date.now();
      const sl: Setlist = {
        id: genId('setlist'),
        name: name?.trim() || `Setlist ${state.setlists.length + 1}`,
        order: 0,
        collapsed: false,
        updatedAt: now,
        entries: [],
      };
      const pinned = state.setlists
        .filter((s) => !s.archived && s.pinned)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const active = state.setlists
        .filter((s) => !s.archived && !s.pinned)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const archived = state.setlists
        .filter((s) => s.archived)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

      const combined = [...pinned, sl, ...active, ...archived];
      const changed: Setlist[] = [];
      const nextSetlists = combined.map((item, idx) => {
        if (item.id === sl.id) {
          const created = { ...item, order: idx };
          changed.push(created);
          return created;
        }
        if (item.order === idx) return item;
        const updated = { ...item, order: idx, updatedAt: now };
        changed.push(updated);
        return updated;
      });
      const createdSl = nextSetlists.find((item) => item.id === sl.id) ?? sl;
      set({ setlists: nextSetlists });
      for (const item of changed) void saveSetlistToDb(item);
      return createdSl;
    },

    duplicateSetlist: (setlistId) => {
      const state = get();
      const sourceIdx = state.setlists.findIndex((sl) => sl.id === setlistId);
      if (sourceIdx === -1) return null;
      const source = state.setlists[sourceIdx];
      const now = Date.now();
      const copy: Setlist = {
        id: genId('setlist'),
        name: `${source.name} (cópia)`,
        order: state.setlists.length,
        collapsed: false,
        pinned: false,
        archived: false,
        updatedAt: now,
        entries: (source.entries ?? []).map((e) => ({ ...e })),
      };
      const nextSetlists = [...state.setlists];
      nextSetlists.splice(sourceIdx + 1, 0, copy);
      const reordered = nextSetlists.map((sl, idx) =>
        sl.order === idx ? sl : { ...sl, order: idx, updatedAt: now },
      );
      set({ setlists: reordered });
      for (const sl of reordered) {
        const prev = state.setlists.find((p) => p.id === sl.id);
        if (!prev || prev.order !== sl.order) {
          void saveSetlistToDb(sl);
        }
      }
      get().showToast(`Setlist duplicada: "${copy.name}"`);
      return copy;
    },

    renameSetlist: (setlistId, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const next = get().setlists.map((sl) =>
        sl.id === setlistId ? { ...sl, name: trimmed, updatedAt: Date.now() } : sl,
      );
      set({ setlists: next });
      const target = next.find((sl) => sl.id === setlistId);
      if (target) void saveSetlistToDb(target);
    },

    moveSetlistOrder: (setlistId, direction) => {
      const state = get();
      const groupOf = (sl: Setlist): 'pinned' | 'active' | 'archived' =>
        sl.archived ? 'archived' : sl.pinned ? 'pinned' : 'active';
      const target = state.setlists.find((sl) => sl.id === setlistId);
      if (!target) return;
      const group = groupOf(target);

      const pinned = state.setlists
        .filter((sl) => groupOf(sl) === 'pinned')
        .sort((a, b) => a.order - b.order);
      const active = state.setlists
        .filter((sl) => groupOf(sl) === 'active')
        .sort((a, b) => a.order - b.order);
      const archived = state.setlists
        .filter((sl) => groupOf(sl) === 'archived')
        .sort((a, b) => a.order - b.order);

      const bucket = group === 'pinned' ? pinned : group === 'archived' ? archived : active;
      const idx = bucket.findIndex((sl) => sl.id === setlistId);
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (idx === -1 || swapIdx < 0 || swapIdx >= bucket.length) return;
      [bucket[idx], bucket[swapIdx]] = [bucket[swapIdx], bucket[idx]];

      const now = Date.now();
      const combined = [...pinned, ...active, ...archived];
      const changed: Setlist[] = [];
      const nextSetlists = combined.map((sl, i) => {
        if (sl.order === i) return sl;
        const updated = { ...sl, order: i, updatedAt: now };
        changed.push(updated);
        return updated;
      });
      set({ setlists: nextSetlists });
      for (const sl of changed) void saveSetlistToDb(sl);
    },

    reorderSetlist: (fromSetlistId, targetSetlistId, position) => {
      if (fromSetlistId === targetSetlistId) return;
      const state = get();
      const groupOf = (sl: Setlist): 'pinned' | 'active' | 'archived' =>
        sl.archived ? 'archived' : sl.pinned ? 'pinned' : 'active';
      const fromSl = state.setlists.find((sl) => sl.id === fromSetlistId);
      const targetSl = state.setlists.find((sl) => sl.id === targetSetlistId);
      if (!fromSl || !targetSl) return;

      const fromGroup = groupOf(fromSl);
      const targetGroup = groupOf(targetSl);
      if (fromGroup !== targetGroup) return;

      const pinned = state.setlists
        .filter((sl) => groupOf(sl) === 'pinned')
        .sort((a, b) => a.order - b.order);
      const active = state.setlists
        .filter((sl) => groupOf(sl) === 'active')
        .sort((a, b) => a.order - b.order);
      const archived = state.setlists
        .filter((sl) => groupOf(sl) === 'archived')
        .sort((a, b) => a.order - b.order);

      const bucket =
        fromGroup === 'pinned' ? pinned : fromGroup === 'archived' ? archived : active;
      const fromIdx = bucket.findIndex((sl) => sl.id === fromSetlistId);
      const targetIdx = bucket.findIndex((sl) => sl.id === targetSetlistId);
      if (fromIdx === -1 || targetIdx === -1) return;

      const rawInsert = position === 'below' ? targetIdx + 1 : targetIdx;
      const toIdx = rawInsert > fromIdx ? rawInsert - 1 : rawInsert;
      if (toIdx === fromIdx) return;

      const [moved] = bucket.splice(fromIdx, 1);
      bucket.splice(toIdx, 0, moved);

      const now = Date.now();
      const combined = [...pinned, ...active, ...archived];
      const changed: Setlist[] = [];
      const nextSetlists = combined.map((sl, i) => {
        if (sl.order === i) return sl;
        const updated = { ...sl, order: i, updatedAt: now };
        changed.push(updated);
        return updated;
      });
      set({ setlists: nextSetlists });
      for (const sl of changed) void saveSetlistToDb(sl);
    },

    toggleSetlistPinned: (setlistId) => {
      const state = get();
      const target = state.setlists.find((sl) => sl.id === setlistId);
      if (!target) return;
      const nextPinned = !target.pinned;
      const now = Date.now();
      const updated: Setlist = {
        ...target,
        pinned: nextPinned,
        archived: nextPinned ? false : target.archived,
        updatedAt: now,
      };
      set({
        setlists: state.setlists.map((sl) => (sl.id === setlistId ? updated : sl)),
      });
      void saveSetlistToDb(updated);
      get().showToast(
        nextPinned ? `"${target.name}" fixada no topo` : `"${target.name}" desafixada`,
      );
    },

    toggleSetlistArchived: (setlistId) => {
      const state = get();
      const target = state.setlists.find((sl) => sl.id === setlistId);
      if (!target) return;
      const nextArchived = !target.archived;
      const now = Date.now();
      const updated: Setlist = {
        ...target,
        archived: nextArchived,
        pinned: nextArchived ? false : target.pinned,
        collapsed: nextArchived ? true : false,
        updatedAt: now,
      };
      set({
        setlists: state.setlists.map((sl) => (sl.id === setlistId ? updated : sl)),
      });
      void saveSetlistToDb(updated);
      get().showToast(
        nextArchived ? `"${target.name}" arquivada` : `"${target.name}" restaurada`,
      );
    },

    toggleSetlistCollapse: (setlistId) => {
      const next = get().setlists.map((sl) =>
        sl.id === setlistId ? { ...sl, collapsed: !sl.collapsed } : sl,
      );
      set({ setlists: next });
      const target = next.find((s) => s.id === setlistId);
      if (target) void saveSetlistToDb(target, { uiOnly: true });
    },

    deleteSetlist: (setlistId) => {
      const state = get();
      const nextSetlists = state.setlists.filter((s) => s.id !== setlistId);
      set({
        setlists: nextSetlists,
        activeSetlistId:
          state.activeSetlistId === setlistId
            ? nextSetlists[0]?.id ?? null
            : state.activeSetlistId,
      });
      void deleteSetlistFromDb(setlistId);
    },

    setPlaylistEntryKey: (setlistId, songId, targetKey) => {
      const state = get();
      const sl = state.setlists.find((s) => s.id === setlistId);
      const song = state.songs.find((s) => s.id === songId);
      if (!sl || !song) return;
      const normalizedTarget = targetKey?.trim() ? parseKeyLabel(targetKey).label : undefined;
      const updatedSl: Setlist = {
        ...sl,
        updatedAt: Date.now(),
        entries: (sl.entries ?? []).map((e) =>
          e.songId === songId ? { ...e, targetKey: normalizedTarget } : e,
        ),
      };
      const nextSetlists = state.setlists.map((s) => (s.id === setlistId ? updatedSl : s));
      const updateStage =
        state.focusMode && state.activeSetlistId === setlistId && state.activeSongId === songId;
      const stageOverride = updateStage
        ? resolvePlaylistStageTranspose(song, nextSetlists, setlistId)
        : null;

      set({
        setlists: nextSetlists,
        ...(stageOverride
          ? {
              stageTransposeSemitones: stageOverride.semitones,
              stagePreferFlat: stageOverride.preferFlat,
            }
          : {}),
      });
      void saveSetlistToDb(updatedSl);
      if (normalizedTarget) {
        get().showToast(
          `Tom de "${song.meta.title}" na setlist ${sl.name}: ${normalizedTarget} (modo visualização)`,
        );
      } else {
        get().showToast(`Tom na setlist ${sl.name} restaurado para o original`);
      }
    },

    recreateIrealPlaylists: (playlists) => {
      const state = get();
      const res = matchAndBuildIrealPlaylists(playlists, state.setlists, state.songs);
      if (res.changedSetlists.length > 0) {
        set({ setlists: res.nextSetlists });
        for (const sl of res.changedSetlists) {
          void saveSetlistToDb(sl);
        }
        get().showToast(
          `Playlists do iReal recriadas: ${res.createdCount} criadas, ${res.updatedCount} atualizadas (${res.totalKeyOverrides} tons ajustados).`,
        );
      }
      return {
        createdCount: res.createdCount,
        updatedCount: res.updatedCount,
        totalMatchedEntries: res.totalMatchedEntries,
        totalKeyOverrides: res.totalKeyOverrides,
        unmatchedCount: res.unmatchedCount,
        unmatchedSample: res.unmatchedSample,
      };
    },

    setEditorMode: (mode) => set({ editorMode: mode }),
    setSheetZoom: (zoom) => {
      const clamped = Math.max(0.6, Math.min(2.0, Math.round(zoom * 100) / 100));
      set({ sheetZoom: clamped });
    },
    adjustSheetZoom: (delta) => {
      const next = get().sheetZoom + delta;
      const clamped = Math.max(0.6, Math.min(2.0, Math.round(next * 100) / 100));
      set({ sheetZoom: clamped });
    },
    setStageZoom: (zoom) => {
      const clamped = Math.max(0.5, Math.min(3.0, Math.round(zoom * 100) / 100));
      set({ stageZoom: clamped });
    },
    adjustStageZoom: (delta) => {
      const next = get().stageZoom + delta;
      const clamped = Math.max(0.5, Math.min(3.0, Math.round(next * 100) / 100));
      set({ stageZoom: clamped });
    },
    resetStageZoom: () => {
      set({ stageZoom: 1.0 });
    },
    setStageCurrentPage: (page) => {
      const maxPage = Math.max(0, get().stageTotalPages - 1);
      const clamped = Math.max(0, Math.min(maxPage, Math.floor(page)));
      if (clamped !== get().stageCurrentPage) {
        set({ stageCurrentPage: clamped });
      }
    },
    setStageTotalPages: (total) => {
      const safeTotal = Math.max(1, Math.floor(total));
      const prevTotal = get().stageTotalPages;
      const prevPage = get().stageCurrentPage;
      const clampedPage = Math.min(prevPage, safeTotal - 1);
      if (safeTotal !== prevTotal || clampedPage !== prevPage) {
        set({ stageTotalPages: safeTotal, stageCurrentPage: clampedPage });
      }
    },
    stepStagePage: (delta) => {
      const layout = useSettingsStore.getState().stagePageLayout;
      const { stageCurrentPage, stageTotalPages } = get();
      if (layout !== 'single' || stageTotalPages <= 1) return false;
      const next = stageCurrentPage + delta;
      if (next < 0 || next >= stageTotalPages) return false;
      set({ stageCurrentPage: next });
      return true;
    },
    setStageAutoScrollActive: (active) => {
      const prev = get();
      if (prev.stageAutoScrollActive === active) return;
      set({
        stageAutoScrollActive: active,
        ...(active ? {} : { stageAutoScrollCountInBeat: null, stageAutoScrollCountInBar: null }),
      });
    },
    toggleStageAutoScroll: () => {
      const next = !get().stageAutoScrollActive;
      set({
        stageAutoScrollActive: next,
        ...(next ? {} : { stageAutoScrollCountInBeat: null, stageAutoScrollCountInBar: null }),
      });
    },
    seekStageAutoScrollBeat: (beat) => {
      const st = get();
      const clamped = Math.max(0, Math.min(Math.max(0, st.stageAutoScrollTotalBeats), beat));
      set({
        stageAutoScrollBeat: clamped,
        stageAutoScrollCountInBeat: null,
        stageAutoScrollCountInBar: null,
        stageAutoScrollSeekNonce: st.stageAutoScrollSeekNonce + 1,
        stageAutoScrollSeekTargetBeat: clamped,
      });
    },
    syncStageAutoScrollTelemetry: (patch) => {
      const st = get();
      const nextBeat = patch.beat !== undefined ? patch.beat : st.stageAutoScrollBeat;
      const nextTotal = patch.totalBeats !== undefined ? patch.totalBeats : st.stageAutoScrollTotalBeats;
      const nextBpm = patch.effectiveBpm !== undefined ? patch.effectiveBpm : st.stageAutoScrollEffectiveBpm;
      const nextCount =
        patch.countInBeat !== undefined ? patch.countInBeat : st.stageAutoScrollCountInBeat;
      const nextCountBar =
        patch.countInBar !== undefined
          ? patch.countInBar
          : nextCount === null
            ? null
            : st.stageAutoScrollCountInBar;
      const nextCountTotalBars =
        patch.countInTotalBars !== undefined
          ? patch.countInTotalBars
          : st.stageAutoScrollCountInTotalBars;
      if (
        nextBeat === st.stageAutoScrollBeat &&
        nextTotal === st.stageAutoScrollTotalBeats &&
        nextBpm === st.stageAutoScrollEffectiveBpm &&
        nextCount === st.stageAutoScrollCountInBeat &&
        nextCountBar === st.stageAutoScrollCountInBar &&
        nextCountTotalBars === st.stageAutoScrollCountInTotalBars
      ) {
        return;
      }
      set({
        stageAutoScrollBeat: nextBeat,
        stageAutoScrollTotalBeats: nextTotal,
        stageAutoScrollEffectiveBpm: nextBpm,
        stageAutoScrollCountInBeat: nextCount,
        stageAutoScrollCountInBar: nextCountBar,
        stageAutoScrollCountInTotalBars: nextCountTotalBars,
      });
    },
    resetStageAutoScroll: () => {
      set({
        stageAutoScrollActive: false,
        stageAutoScrollBeat: 0,
        stageAutoScrollCountInBeat: null,
        stageAutoScrollCountInBar: null,
        stageAutoScrollSeekTargetBeat: null,
      });
    },
    toggleFocusMode: () => {
      const s = get();
      const entering = !s.focusMode;
      const activeSong = s.songs.find((song) => song.id === s.activeSongId) ?? s.songs[0];

      let nextSongs = s.songs;
      let trimmedSong: SongDocument | null = null;
      if (entering && activeSong) {
        const res = trimSyncedSongIfNeeded(s.songs, activeSong.id);
        nextSongs = res.songs;
        trimmedSong = res.trimmedSong;
      }

      const effectiveSong = trimmedSong ?? activeSong;
      const stageOverride =
        entering && effectiveSong
          ? resolvePlaylistStageTranspose(effectiveSong, s.setlists, s.activeSetlistId)
          : { semitones: 0, preferFlat: false };

      const maxMeasureIdx = Math.max(0, (effectiveSong?.measures.length ?? 1) - 1);
      const clampedMeasureIdx = Math.min(s.cursor.measureIndex, maxMeasureIdx);
      const maxSlotIdx = Math.max(
        0,
        (effectiveSong?.measures[clampedMeasureIdx]?.slots.length ?? 1) - 1,
      );
      const clampedSlotIdx = Math.min(s.cursor.slotIndex, maxSlotIdx);

      set({
        ...(trimmedSong
          ? {
              songs: nextSongs,
              cursor: { measureIndex: clampedMeasureIdx, slotIndex: clampedSlotIdx },
              liveSuggestions: filterDismissedSuggestions(
                trimmedSong.measures,
                analyzePatterns(trimmedSong.measures),
                trimmedSong.dismissedSuggestionIds,
              ),
            }
          : {}),
        focusMode: entering,
        inlineTextEdit: null,
        rhythmEdit: null,
        staffEdit: null,
        ghostSectionPaste: null,
        selection: null,
        stageCurrentPage: 0,
        stageAutoScrollActive: false,
        stageAutoScrollBeat: 0,
        stageAutoScrollCountInBeat: null,
        stageAutoScrollSeekTargetBeat: null,
        stageTransposeSemitones: stageOverride.semitones,
        stagePreferFlat: stageOverride.preferFlat,
      });
      if (trimmedSong) {
        void saveSongToDb(trimmedSong);
      }
    },
    toggleLinearView: () => {
      const next = !get().linearView;
      set({ linearView: next, selection: null, inlineTextEdit: null, ghostSectionPaste: null });
      const stats = getFormRealBarStats(get().getActiveSong().measures);
      if (next) {
        get().showToast(
          stats.realBars !== stats.writtenBars
            ? `Visão Linear: ${stats.realBars} compassos reais (${stats.writtenBars} escritos) — símbolos preservados`
            : `Visão Linear ativa (${stats.realBars} compassos)`,
        );
      } else {
        get().showToast('Visão Normal (com retornellos, casas e símbolos)');
      }
    },
    setStageTranspose: (semitones, preferFlat = false) => {
      const normalized = (((semitones % 12) + 12) % 12);
      const signed = normalized > 6 ? normalized - 12 : normalized;
      set({ stageTransposeSemitones: signed, stagePreferFlat: preferFlat });
    },
    stepActiveSongInSetlist: (delta) => {
      const state = get();
      const active = state.getActiveSong();
      const currentSl = state.activeSetlistId
        ? state.setlists.find((sl) => sl.id === state.activeSetlistId)
        : undefined;
      const effectivePool = resolveStageNavigationSongs(
        state.songs,
        state.setlists,
        currentSl ? currentSl.id : null,
        useSettingsStore.getState(),
        { preserveLastViewedSnapshot: true },
      );
      if (effectivePool.length === 0) return;
      const idx = effectivePool.findIndex((s) => s.id === active.id);
      if (idx === -1) {
        const target = delta > 0 ? effectivePool[0] : effectivePool[effectivePool.length - 1];
        steppingViaSetlistNavigation = true;
        try {
          state.selectSong(target.id, currentSl ? currentSl.id : null);
        } finally {
          steppingViaSetlistNavigation = false;
        }
        return;
      }
      if (effectivePool.length <= 1) return;
      const nextIdx = (idx + delta + effectivePool.length) % effectivePool.length;
      steppingViaSetlistNavigation = true;
      try {
        state.selectSong(effectivePool[nextIdx].id, currentSl ? currentSl.id : null);
      } finally {
        steppingViaSetlistNavigation = false;
      }
    },
    toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
    toggleSidebarExpanded: () => set((s) => ({ sidebarExpanded: !s.sidebarExpanded })),
    setSidebarExpanded: (expanded) => set({ sidebarExpanded: expanded }),
    setSidebarNavActive: (active) => set({ sidebarNavActive: active }),
    toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
    setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
    setPatternModalOpen: (open) => set({ patternModalOpen: open }),
    setDuplicateModalOpen: (open) => set({ duplicateModalOpen: open }),

    startInlineTextEdit: (measureIndex, annotationId) => {
      const state = get();
      const song = state.getActiveSong();
      const idx = Math.max(
        0,
        Math.min(song.measures.length - 1, measureIndex ?? state.cursor.measureIndex),
      );
      const m = song.measures[idx];
      if (!m) return;

      if (annotationId) {
        const existing = m.annotations.find((a) => a.id === annotationId);
        if (existing) {
          set({
            rhythmEdit: null,
            staffEdit: null,
            inlineTextEdit: {
              measureIndex: idx,
              beat: existing.beat ?? 1,
              annotationId: existing.id,
              text: existing.text,
              position: existing.position,
            },
            editorMode: 'text',
          });
          return;
        }
      }

      const activeBeat = m.slots[state.cursor.slotIndex]?.beat ?? 1;
      set({
        rhythmEdit: null,
        staffEdit: null,
        inlineTextEdit: {
          measureIndex: idx,
          beat: activeBeat,
          annotationId: null,
          text: '',
          position: 'above',
        },
        editorMode: 'text',
      });
    },

    updateInlineTextEdit: (patch) => {
      const curr = get().inlineTextEdit;
      if (!curr) return;
      set({ inlineTextEdit: { ...curr, ...patch } });
    },

    commitInlineTextEdit: () => {
      const edit = get().inlineTextEdit;
      if (!edit) return;
      const trimmed = edit.text.trim();

      if (edit.annotationId) {
        commitSongChange((draft) => {
          const m = draft.measures[edit.measureIndex];
          if (!m) return;
          const prevTarget = m.annotations.find((a) => a.id === edit.annotationId);
          const hadJumpAnnotation = Boolean(prevTarget && parseNavJumpText(prevTarget.text));
          const hadRepeatAnnotation = Boolean(prevTarget && parseRepeatCountText(prevTarget.text));
          if (!trimmed) {
            m.annotations = m.annotations.filter((a) => a.id !== edit.annotationId);
          } else if (prevTarget) {
            prevTarget.text = trimmed;
            prevTarget.position = edit.position;
          }
          syncMeasureFormFromAnnotations(m, { hadJumpAnnotation, hadRepeatAnnotation });
        });
      } else if (trimmed) {
        commitSongChange((draft) => {
          const m = draft.measures[edit.measureIndex];
          if (!m) return;
          m.annotations.push({
            id: genId('ann'),
            beat: edit.beat,
            text: trimmed,
            position: edit.position,
          });
          syncMeasureFormFromAnnotations(m);
        });
      }

      set({ inlineTextEdit: null, editorMode: 'chord' });
    },

    cancelInlineTextEdit: () => set({ inlineTextEdit: null, editorMode: 'chord' }),

    startRhythmEdit: (measureIndex, rhythmId, slotIndex, eventIndex = null) => {
      const state = get();
      const song = state.getActiveSong();
      const mIdx = Math.max(
        0,
        Math.min(measureIndex ?? state.cursor.measureIndex, song.measures.length - 1),
      );
      const m = song.measures[mIdx];
      if (!m) return;

      const ts = getEffectiveTimeSignature(song.measures, song.meta.timeSignature, mIdx);
      const list = m.rhythmAnnotations ?? [];
      if (rhythmId) {
        const existing = list.find((r) => r.id === rhythmId);
        if (existing) {
          const offsetQ = Math.max(0, existing.startBeatOffset ?? 0);
          const matchingSlot = startBeatOffsetToSlotIndex(m, offsetQ, ts);
          const clampedEventIdx =
            eventIndex !== null && eventIndex >= 0 && eventIndex < existing.events.length
              ? eventIndex
              : null;
          set({
            inlineTextEdit: null,
            secondaryChordEdit: null,
            selectedNavJumpMeasure: null,
            cursor: { measureIndex: mIdx, slotIndex: matchingSlot },
            selection: null,
            rhythmEdit: {
              measureIndex: mIdx,
              rhythmId: existing.id,
              position: existing.position,
              startBeatOffset: offsetQ,
              selectedEventIndex: clampedEventIdx,
              selection: null,
              insertMode: false,
            },
            staffEdit: null,
          });
          return;
        }
      }

      const rawSlotIdx =
        slotIndex ??
        (measureIndex === undefined || measureIndex === state.cursor.measureIndex
          ? state.cursor.slotIndex
          : 0);
      const targetSlotIdx = Math.max(0, Math.min(rawSlotIdx, Math.max(0, m.slots.length - 1)));
      const offsetQ = slotToStartBeatOffset(m, targetSlotIdx, ts);

      // Resume an existing rhythm annotation at this exact beat offset if one exists;
      // otherwise prepare a brand-new rhythm starting right at the selected cell!
      const matchingAtOffset =
        list.find((r) => Math.abs((r.startBeatOffset ?? 0) - offsetQ) < 1e-4) ?? null;

      set({
        inlineTextEdit: null,
        secondaryChordEdit: null,
        selectedNavJumpMeasure: null,
        cursor: { measureIndex: mIdx, slotIndex: targetSlotIdx },
        selection: null,
        rhythmEdit: {
          measureIndex: mIdx,
          rhythmId: matchingAtOffset?.id ?? null,
          position: matchingAtOffset?.position ?? 'above',
          startBeatOffset: matchingAtOffset ? (matchingAtOffset.startBeatOffset ?? 0) : offsetQ,
          selectedEventIndex: null,
          selection: null,
          insertMode: false,
        },
        staffEdit: null,
      });
    },

    retargetRhythmEdit: (measureIndex, slotIndex) => {
      const state = get();
      if (!state.rhythmEdit) return;
      const song = state.getActiveSong();
      const mIdx = Math.max(0, Math.min(measureIndex, song.measures.length - 1));
      const m = song.measures[mIdx];
      if (!m) return;

      const ts = getEffectiveTimeSignature(song.measures, song.meta.timeSignature, mIdx);
      const targetSlotIdx = Math.max(
        0,
        Math.min(slotIndex ?? 0, Math.max(0, m.slots.length - 1)),
      );
      const offsetQ = slotToStartBeatOffset(m, targetSlotIdx, ts);
      const list = m.rhythmAnnotations ?? [];
      const matching =
        list.find(
          (r) =>
            r.position === state.rhythmEdit!.position &&
            Math.abs((r.startBeatOffset ?? 0) - offsetQ) < 1e-4,
        ) ??
        (slotIndex === undefined
          ? (list.find((r) => r.position === state.rhythmEdit!.position) ??
            list[list.length - 1] ??
            null)
          : null);

      set({
        cursor: { measureIndex: mIdx, slotIndex: targetSlotIdx },
        selection: null,
        rhythmEdit: {
          measureIndex: mIdx,
          rhythmId: matching?.id ?? null,
          position: matching?.position ?? state.rhythmEdit.position,
          startBeatOffset: matching ? (matching.startBeatOffset ?? 0) : offsetQ,
          selectedEventIndex: null,
          selection: null,
          insertMode: false,
        },
      });
    },

    selectRhythmEvent: (measureIndex, rhythmId, eventIndex, extend = false) => {
      const state = get();
      const song = state.getActiveSong();
      const mIdx = Math.max(0, Math.min(measureIndex, song.measures.length - 1));
      const m = song.measures[mIdx];
      const rhy = m?.rhythmAnnotations?.find((r) => r.id === rhythmId);
      if (!m || !rhy) return;

      if (!state.rhythmEdit) {
        get().startRhythmEdit(mIdx, rhythmId, undefined, eventIndex);
        return;
      }

      const ts = getEffectiveTimeSignature(song.measures, song.meta.timeSignature, mIdx);
      const offsetQ = Math.max(0, rhy.startBeatOffset ?? 0);
      const matchingSlot = startBeatOffsetToSlotIndex(m, offsetQ, ts);
      const clampedIdx =
        eventIndex !== null && eventIndex >= 0 && eventIndex < rhy.events.length
          ? eventIndex
          : null;

      let nextSelection: RhythmSelectionRange | null = null;
      if (extend && clampedIdx !== null) {
        const prev = state.rhythmEdit;
        const anchorMeasure = prev.selection?.anchorMeasure ?? prev.measureIndex;
        const anchorRhythmId = prev.selection?.anchorRhythmId ?? prev.rhythmId ?? rhy.id;
        const anchorEventIndex =
          prev.selection !== null
            ? prev.selection.anchorEventIndex
            : prev.selectedEventIndex ?? clampedIdx;
        nextSelection = {
          anchorMeasure,
          anchorRhythmId,
          anchorEventIndex,
          focusMeasure: mIdx,
          focusRhythmId: rhy.id,
          focusEventIndex: clampedIdx,
        };
      }

      set({
        cursor: { measureIndex: mIdx, slotIndex: matchingSlot },
        selection: null,
        rhythmEdit: {
          ...state.rhythmEdit,
          measureIndex: mIdx,
          rhythmId: rhy.id,
          position: rhy.position,
          startBeatOffset: offsetQ,
          selectedEventIndex: clampedIdx,
          selection: nextSelection,
          insertMode: clampedIdx === null || nextSelection !== null ? false : state.rhythmEdit.insertMode,
        },
      });
    },

    selectAllRhythmEvents: () => {
      const state = get();
      const edit = state.rhythmEdit;
      if (!edit || !edit.rhythmId) return;
      const song = state.getActiveSong();
      const rhy = song.measures[edit.measureIndex]?.rhythmAnnotations?.find(
        (r) => r.id === edit.rhythmId,
      );
      if (!rhy || rhy.events.length === 0) return;

      const resolved = resolveRhythmSelection(song, edit);
      const alreadyAllInCurrent =
        resolved.events.length === rhy.events.length &&
        resolved.events.every(
          (e) => e.measureIndex === edit.measureIndex && e.rhythmId === rhy.id,
        );

      if (alreadyAllInCurrent) {
        // Second Ctrl+A extends across contiguous measures containing rhythms in the same position
        let loM = edit.measureIndex;
        let hiM = edit.measureIndex;
        const hasPosRhythm = (mi: number) =>
          Boolean(
            song.measures[mi]?.rhythmAnnotations?.some(
              (r) => r.position === edit.position && r.events.length > 0,
            ),
          );
        while (loM > 0 && hasPosRhythm(loM - 1)) loM -= 1;
        while (hiM < song.measures.length - 1 && hasPosRhythm(hiM + 1)) hiM += 1;

        const flat = flattenSongRhythmEvents(song, edit.position).filter(
          (it) => it.measureIndex >= loM && it.measureIndex <= hiM,
        );
        if (flat.length > 0) {
          const first = flat[0];
          const last = flat[flat.length - 1];
          set({
            rhythmEdit: {
              ...edit,
              selectedEventIndex: last.eventIndex,
              insertMode: false,
              selection: {
                anchorMeasure: first.measureIndex,
                anchorRhythmId: first.rhythmId,
                anchorEventIndex: first.eventIndex,
                focusMeasure: last.measureIndex,
                focusRhythmId: last.rhythmId,
                focusEventIndex: last.eventIndex,
              },
            },
          });
          return;
        }
      }

      set({
        rhythmEdit: {
          ...edit,
          selectedEventIndex: rhy.events.length - 1,
          insertMode: false,
          selection: {
            anchorMeasure: edit.measureIndex,
            anchorRhythmId: rhy.id,
            anchorEventIndex: 0,
            focusMeasure: edit.measureIndex,
            focusRhythmId: rhy.id,
            focusEventIndex: rhy.events.length - 1,
          },
        },
      });
    },

    clearRhythmSelection: () => {
      const edit = get().rhythmEdit;
      if (!edit) return;
      set({
        rhythmEdit: {
          ...edit,
          selectedEventIndex: null,
          selection: null,
          insertMode: false,
        },
      });
    },

    toggleRhythmInsertMode: () => {
      const edit = get().rhythmEdit;
      if (!edit) return;
      if (edit.selectedEventIndex === null) {
        set({ rhythmEdit: { ...edit, insertMode: false } });
        return;
      }
      set({
        rhythmEdit: {
          ...edit,
          selection: null,
          insertMode: !edit.insertMode,
        },
      });
    },

    stepRhythmCursor: (delta, extend = false) => {
      const state = get();
      const edit = state.rhythmEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const m = song.measures[edit.measureIndex];
      const activeRhy = edit.rhythmId
        ? m?.rhythmAnnotations?.find((r) => r.id === edit.rhythmId)
        : undefined;
      const events = activeRhy?.events ?? [];

      const findOrderedRhythmsInMeasure = (mi: number) =>
        [...(song.measures[mi]?.rhythmAnnotations ?? [])]
          .filter((r) => r.events.length > 0)
          .sort((a, b) => (a.startBeatOffset ?? 0) - (b.startBeatOffset ?? 0));

      if (extend) {
        const flat = flattenSongRhythmEvents(song, edit.position);
        if (flat.length === 0) return;

        const focusM = edit.selection?.focusMeasure ?? edit.measureIndex;
        const focusRhyId = edit.selection?.focusRhythmId ?? edit.rhythmId;
        const focusE =
          edit.selection?.focusEventIndex ??
          edit.selectedEventIndex ??
          (events.length > 0 ? events.length - 1 : 0);

        let curFlatIdx = flat.findIndex(
          (it) =>
            it.measureIndex === focusM &&
            it.rhythmId === focusRhyId &&
            it.eventIndex === focusE,
        );
        if (curFlatIdx === -1) {
          curFlatIdx = flat.reduce(
            (best, it, idx) => (it.measureIndex <= focusM ? idx : best),
            0,
          );
          if (delta < 0 && edit.selectedEventIndex === null && edit.selection === null) {
            const target = flat[curFlatIdx];
            get().selectRhythmEvent(target.measureIndex, target.rhythmId, target.eventIndex, true);
            return;
          }
        }

        const nextFlatIdx = Math.max(0, Math.min(flat.length - 1, curFlatIdx + delta));
        const target = flat[nextFlatIdx];
        get().selectRhythmEvent(target.measureIndex, target.rhythmId, target.eventIndex, true);
        return;
      }

      if (delta < 0) {
        if (edit.selectedEventIndex === null) {
          if (activeRhy && events.length > 0) {
            get().selectRhythmEvent(edit.measureIndex, activeRhy.id, events.length - 1, false);
            return;
          }
        } else if (edit.selectedEventIndex > 0 && activeRhy) {
          get().selectRhythmEvent(edit.measureIndex, activeRhy.id, edit.selectedEventIndex - 1, false);
          return;
        }

        // Check for an earlier rhythm annotation in the same measure
        if (activeRhy) {
          const sameBar = findOrderedRhythmsInMeasure(edit.measureIndex);
          const curRhyPos = sameBar.findIndex((r) => r.id === activeRhy.id);
          if (curRhyPos > 0) {
            const prevRhy = sameBar[curRhyPos - 1];
            get().selectRhythmEvent(edit.measureIndex, prevRhy.id, prevRhy.events.length - 1, false);
            return;
          }
        }

        // Step to previous measure's last rhythm event (or retarget previous cell if none)
        if (edit.measureIndex > 0) {
          const prevBarRhythms = findOrderedRhythmsInMeasure(edit.measureIndex - 1);
          const preferred =
            [...prevBarRhythms].reverse().find((r) => r.position === edit.position) ??
            prevBarRhythms[prevBarRhythms.length - 1];
          if (preferred) {
            get().selectRhythmEvent(edit.measureIndex - 1, preferred.id, preferred.events.length - 1, false);
            return;
          }
        }
        get().stepRhythmCell(-1);
        return;
      }

      // delta > 0
      if (edit.selectedEventIndex !== null && activeRhy) {
        if (edit.selectedEventIndex < events.length - 1) {
          get().selectRhythmEvent(edit.measureIndex, activeRhy.id, edit.selectedEventIndex + 1, false);
          return;
        }
        // Step from last figure to live append caret at end of this rhythm annotation
        set({
          rhythmEdit: {
            ...edit,
            selectedEventIndex: null,
            selection: null,
            insertMode: false,
          },
        });
        return;
      }

      // Currently at append caret: check for a later rhythm annotation in the same bar
      if (activeRhy) {
        const sameBar = findOrderedRhythmsInMeasure(edit.measureIndex);
        const curRhyPos = sameBar.findIndex((r) => r.id === activeRhy.id);
        if (curRhyPos !== -1 && curRhyPos < sameBar.length - 1) {
          const nextRhy = sameBar[curRhyPos + 1];
          get().selectRhythmEvent(edit.measureIndex, nextRhy.id, 0, false);
          return;
        }
      }

      // Step to next measure's first rhythm event (or retarget next bar/cell if none)
      if (edit.measureIndex < song.measures.length - 1) {
        const nextBarRhythms = findOrderedRhythmsInMeasure(edit.measureIndex + 1);
        const preferred =
          nextBarRhythms.find((r) => r.position === edit.position) ?? nextBarRhythms[0];
        if (preferred) {
          get().selectRhythmEvent(edit.measureIndex + 1, preferred.id, 0, false);
          return;
        }
        if (activeRhy) {
          get().retargetRhythmEdit(edit.measureIndex + 1, 0);
          return;
        }
      }
      get().stepRhythmCell(1);
    },

    stepRhythmCell: (delta) => {
      const state = get();
      if (!state.rhythmEdit) return;
      const song = state.getActiveSong();
      const mIdx = state.rhythmEdit.measureIndex;
      const m = song.measures[mIdx];
      if (!m) return;

      const curSlot = Math.max(0, Math.min(state.cursor.slotIndex, Math.max(0, m.slots.length - 1)));
      const nextSlot = curSlot + delta;
      if (nextSlot >= 0 && nextSlot < m.slots.length) {
        get().retargetRhythmEdit(mIdx, nextSlot);
        return;
      }
      if (delta < 0 && mIdx > 0) {
        const prevM = song.measures[mIdx - 1];
        get().retargetRhythmEdit(mIdx - 1, Math.max(0, (prevM?.slots.length ?? 1) - 1));
      } else if (delta > 0 && mIdx < song.measures.length - 1) {
        get().retargetRhythmEdit(mIdx + 1, 0);
      }
    },

    setRhythmStartOffset: (offsetQ) => {
      const state = get();
      const edit = state.rhythmEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const m = song.measures[edit.measureIndex];
      if (!m) return;

      const ts = getEffectiveTimeSignature(song.measures, song.meta.timeSignature, edit.measureIndex);
      const capQ = measureCapacityInQuarterBeats(ts);
      const clamped = Math.max(
        0,
        Math.min(Math.max(0, capQ - 0.25), Math.round(offsetQ * 16) / 16),
      );
      const matchingSlot = startBeatOffsetToSlotIndex(m, clamped, ts);

      if (edit.rhythmId) {
        commitSongChange(
          (draft) => {
            const targetM = draft.measures[edit.measureIndex];
            const target = targetM?.rhythmAnnotations?.find((r) => r.id === edit.rhythmId);
            if (target) {
              target.startBeatOffset = clamped > 1e-4 ? clamped : undefined;
            }
          },
          { keepRhythmEdit: true },
        );
        set({
          cursor: { measureIndex: edit.measureIndex, slotIndex: matchingSlot },
          rhythmEdit: { ...edit, startBeatOffset: clamped },
        });
        return;
      }

      const existing = (m.rhythmAnnotations ?? []).find(
        (r) =>
          r.position === edit.position && Math.abs((r.startBeatOffset ?? 0) - clamped) < 1e-4,
      );
      set({
        cursor: { measureIndex: edit.measureIndex, slotIndex: matchingSlot },
        rhythmEdit: {
          ...edit,
          rhythmId: existing?.id ?? null,
          startBeatOffset: clamped,
          selectedEventIndex: null,
          selection: null,
          insertMode: false,
        },
      });
    },

    closeRhythmEdit: () => set({ rhythmEdit: null }),

    inputRhythmFigure: (duration, options = {}) => {
      const state = get();
      const song = state.getActiveSong();
      const fallbackTs = getEffectiveTimeSignature(
        song.measures,
        song.meta.timeSignature,
        state.cursor.measureIndex,
      );
      const fallbackM = song.measures[state.cursor.measureIndex];
      const fallbackOffset = fallbackM
        ? slotToStartBeatOffset(fallbackM, state.cursor.slotIndex, fallbackTs)
        : 0;
      const activeEdit: RhythmEditState = state.rhythmEdit ?? {
        measureIndex: state.cursor.measureIndex,
        rhythmId: null,
        position: 'above',
        startBeatOffset: fallbackOffset,
        selectedEventIndex: null,
        selection: null,
        insertMode: false,
      };

      // 1. If one or more figures are selected: either INSERT BEFORE (insertMode / Shift) or REPLACE IN-PLACE!
      const resolved = resolveRhythmSelection(song, activeEdit);
      if (resolved.events.length > 0) {
        const shouldInsertBefore = Boolean(options.insertBefore || activeEdit.insertMode);
        if (shouldInsertBefore) {
          const first = resolved.events[0];
          commitSongChange(
            (draft) => {
              const target = draft.measures[first.measureIndex]?.rhythmAnnotations?.find(
                (r) => r.id === first.rhythmId,
              );
              if (!target) return;
              target.events.splice(first.eventIndex, 0, {
                id: genId('rev'),
                duration,
              });
            },
            { keepRhythmEdit: true },
          );
          // Advance selectedEventIndex to the shifted original figure so consecutive inserts flow naturally left-to-right!
          set({
            rhythmEdit: {
              ...activeEdit,
              measureIndex: first.measureIndex,
              rhythmId: first.rhythmId,
              selectedEventIndex: first.eventIndex + 1,
              selection: null,
            },
          });
          return;
        }

        // Replace duration in-place on all selected figure(s) without disturbing the rest of the bar!
        commitSongChange(
          (draft) => {
            for (const ref of resolved.events) {
              const ev = draft.measures[ref.measureIndex]?.rhythmAnnotations?.find(
                (r) => r.id === ref.rhythmId,
              )?.events[ref.eventIndex];
              if (ev) {
                ev.duration = duration;
              }
            }
          },
          { keepRhythmEdit: true },
        );
        return;
      }

      // 2. Append mode (caret at end): append figure & auto-flow to next measure when full!
      let targetMeasureIdx = activeEdit.measureIndex;
      let resolvedId = activeEdit.rhythmId;
      let resolvedOffset = Math.max(0, activeEdit.startBeatOffset ?? 0);
      let resolvedSlotIdx = state.cursor.slotIndex;
      const pos = activeEdit.position;

      commitSongChange(
        (draft) => {
          if (targetMeasureIdx < 0 || targetMeasureIdx >= draft.measures.length) return;
          let m = draft.measures[targetMeasureIdx];
          if (!m.rhythmAnnotations) m.rhythmAnnotations = [];

          let target = resolvedId
            ? m.rhythmAnnotations.find((r) => r.id === resolvedId)
            : m.rhythmAnnotations.find(
                (r) =>
                  r.position === pos &&
                  Math.abs((r.startBeatOffset ?? 0) - resolvedOffset) < 1e-4,
              );

          const ts = getEffectiveTimeSignature(
            draft.measures,
            draft.meta.timeSignature,
            targetMeasureIdx,
          );
          const capacityQ = measureCapacityInQuarterBeats(ts);
          const targetOffsetQ = target ? Math.max(0, target.startBeatOffset ?? 0) : resolvedOffset;
          const usedQ = target
            ? target.events.reduce(
                (acc, ev) => acc + effectiveEventQuarterBeats(ev.duration, ev.dotted, capacityQ),
                0,
              )
            : 0;
          const figQ = effectiveEventQuarterBeats(duration, false, capacityQ);

          // Automatically flow into the next measure (beat 1) when the current measure has no room left
          if (usedQ > 1e-6 && targetOffsetQ + usedQ + figQ > capacityQ + 1e-6) {
            targetMeasureIdx += 1;
            if (targetMeasureIdx >= draft.measures.length) {
              draft.measures.push(createEmptyMeasure(ts));
            }
            m = draft.measures[targetMeasureIdx];
            if (!m.rhythmAnnotations) m.rhythmAnnotations = [];
            resolvedOffset = 0;
            resolvedSlotIdx = 0;

            const nextTs = getEffectiveTimeSignature(
              draft.measures,
              draft.meta.timeSignature,
              targetMeasureIdx,
            );
            const nextCapQ = measureCapacityInQuarterBeats(nextTs);
            const existingNext = m.rhythmAnnotations.find(
              (r) => r.position === pos && Math.abs(r.startBeatOffset ?? 0) < 1e-4,
            );
            const nextUsedQ = existingNext
              ? existingNext.events.reduce(
                  (acc, ev) => acc + effectiveEventQuarterBeats(ev.duration, ev.dotted, nextCapQ),
                  0,
                )
              : 0;
            if (
              existingNext &&
              nextUsedQ + effectiveEventQuarterBeats(duration, false, nextCapQ) <= nextCapQ + 1e-6
            ) {
              target = existingNext;
              resolvedId = existingNext.id;
            } else {
              resolvedId = genId('rhy');
              target = {
                id: resolvedId,
                position: pos,
                events: [],
              };
              m.rhythmAnnotations.push(target);
            }
          } else if (!target) {
            resolvedId = genId('rhy');
            target = {
              id: resolvedId,
              position: pos,
              ...(resolvedOffset > 1e-4 ? { startBeatOffset: resolvedOffset } : {}),
              events: [],
            };
            m.rhythmAnnotations.push(target);
            resolvedSlotIdx = startBeatOffsetToSlotIndex(m, resolvedOffset, ts);
          } else {
            resolvedId = target.id;
            resolvedOffset = Math.max(0, target.startBeatOffset ?? 0);
            resolvedSlotIdx = startBeatOffsetToSlotIndex(m, resolvedOffset, ts);
          }

          target.events.push({
            id: genId('rev'),
            duration,
          });
        },
        { keepRhythmEdit: true },
      );

      set({
        cursor: { measureIndex: targetMeasureIdx, slotIndex: resolvedSlotIdx },
        selection: null,
        rhythmEdit: {
          measureIndex: targetMeasureIdx,
          rhythmId: resolvedId,
          position: pos,
          startBeatOffset: resolvedOffset,
          selectedEventIndex: null,
          selection: null,
          insertMode: false,
        },
      });
    },

    appendRhythmFigure: (duration) => {
      get().inputRhythmFigure(duration);
    },

    toggleSelectedRhythmDot: () => {
      const state = get();
      const edit = state.rhythmEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const resolved = resolveRhythmSelection(song, edit);
      if (resolved.events.length > 0) {
        const firstRef = resolved.events[0];
        const firstEv = song.measures[firstRef.measureIndex]?.rhythmAnnotations?.find(
          (r) => r.id === firstRef.rhythmId,
        )?.events[firstRef.eventIndex];
        const nextVal = !firstEv?.dotted;
        commitSongChange(
          (draft) => {
            for (const ref of resolved.events) {
              const ev = draft.measures[ref.measureIndex]?.rhythmAnnotations?.find(
                (r) => r.id === ref.rhythmId,
              )?.events[ref.eventIndex];
              if (ev) ev.dotted = nextVal || undefined;
            }
          },
          { keepRhythmEdit: true },
        );
        return;
      }
      if (!edit.rhythmId) return;
      commitSongChange(
        (draft) => {
          const m = draft.measures[edit.measureIndex];
          const target = m?.rhythmAnnotations?.find((r) => r.id === edit.rhythmId);
          if (!target || target.events.length === 0) return;
          const last = target.events[target.events.length - 1];
          last.dotted = !last.dotted;
        },
        { keepRhythmEdit: true },
      );
    },

    toggleSelectedRhythmTie: () => {
      const state = get();
      const edit = state.rhythmEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const resolved = resolveRhythmSelection(song, edit);
      if (resolved.events.length > 0) {
        const firstSounding = resolved.events
          .map(
            (ref) =>
              song.measures[ref.measureIndex]?.rhythmAnnotations?.find(
                (r) => r.id === ref.rhythmId,
              )?.events[ref.eventIndex],
          )
          .find((ev) => ev && !ev.isRest);
        if (!firstSounding) return;
        const nextVal = !firstSounding.tieToNext;
        commitSongChange(
          (draft) => {
            for (const ref of resolved.events) {
              const ev = draft.measures[ref.measureIndex]?.rhythmAnnotations?.find(
                (r) => r.id === ref.rhythmId,
              )?.events[ref.eventIndex];
              if (ev && !ev.isRest) ev.tieToNext = nextVal || undefined;
            }
          },
          { keepRhythmEdit: true },
        );
        return;
      }
      if (!edit.rhythmId) return;
      commitSongChange(
        (draft) => {
          const m = draft.measures[edit.measureIndex];
          const target = m?.rhythmAnnotations?.find((r) => r.id === edit.rhythmId);
          if (!target || target.events.length === 0) return;
          const last = target.events[target.events.length - 1];
          if (last.isRest) return;
          last.tieToNext = !last.tieToNext;
        },
        { keepRhythmEdit: true },
      );
    },

    toggleSelectedRhythmRest: () => {
      const state = get();
      const edit = state.rhythmEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const resolved = resolveRhythmSelection(song, edit);
      if (resolved.events.length > 0) {
        const firstRef = resolved.events[0];
        const firstEv = song.measures[firstRef.measureIndex]?.rhythmAnnotations?.find(
          (r) => r.id === firstRef.rhythmId,
        )?.events[firstRef.eventIndex];
        const nextVal = !firstEv?.isRest;
        commitSongChange(
          (draft) => {
            for (const ref of resolved.events) {
              const ev = draft.measures[ref.measureIndex]?.rhythmAnnotations?.find(
                (r) => r.id === ref.rhythmId,
              )?.events[ref.eventIndex];
              if (!ev) continue;
              ev.isRest = nextVal || undefined;
              if (ev.isRest) ev.tieToNext = false;
            }
          },
          { keepRhythmEdit: true },
        );
        return;
      }
      if (!edit.rhythmId) return;
      commitSongChange(
        (draft) => {
          const m = draft.measures[edit.measureIndex];
          const target = m?.rhythmAnnotations?.find((r) => r.id === edit.rhythmId);
          if (!target || target.events.length === 0) return;
          const last = target.events[target.events.length - 1];
          last.isRest = !last.isRest;
          if (last.isRest) {
            last.tieToNext = false;
          }
        },
        { keepRhythmEdit: true },
      );
    },

    toggleLastRhythmDot: () => {
      get().toggleSelectedRhythmDot();
    },

    toggleLastRhythmTie: () => {
      get().toggleSelectedRhythmTie();
    },

    toggleLastRhythmRest: () => {
      get().toggleSelectedRhythmRest();
    },

    backspaceRhythmEvent: () => {
      const state = get();
      const edit = state.rhythmEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const resolved = resolveRhythmSelection(song, edit);

      // 1. Delete explicit selection (1 or more selected figures across 1 or more bars)
      if (resolved.events.length > 0) {
        const isSingle = resolved.events.length === 1;
        const first = resolved.events[0];
        const grouped = new Map<string, { measureIndex: number; rhythmId: string; indices: number[] }>();
        for (const ref of resolved.events) {
          const key = `${ref.measureIndex}:${ref.rhythmId}`;
          const bucket = grouped.get(key) ?? {
            measureIndex: ref.measureIndex,
            rhythmId: ref.rhythmId,
            indices: [],
          };
          bucket.indices.push(ref.eventIndex);
          grouped.set(key, bucket);
        }

        let remainingCountInFirst = 0;
        commitSongChange(
          (draft) => {
            for (const { measureIndex, rhythmId, indices } of grouped.values()) {
              const m = draft.measures[measureIndex];
              if (!m?.rhythmAnnotations) continue;
              const target = m.rhythmAnnotations.find((r) => r.id === rhythmId);
              if (!target) continue;
              const desc = [...indices].sort((a, b) => b - a);
              for (const idx of desc) {
                target.events.splice(idx, 1);
              }
              if (measureIndex === first.measureIndex && rhythmId === first.rhythmId) {
                remainingCountInFirst = target.events.length;
              }
              if (target.events.length === 0) {
                m.rhythmAnnotations = m.rhythmAnnotations.filter((r) => r.id !== rhythmId);
              }
            }
          },
          { keepRhythmEdit: true },
        );

        const nextSelIdx =
          isSingle && remainingCountInFirst > 0
            ? Math.min(first.eventIndex, remainingCountInFirst - 1)
            : null;
        set({
          rhythmEdit: {
            ...edit,
            measureIndex: first.measureIndex,
            rhythmId: remainingCountInFirst > 0 ? first.rhythmId : null,
            selectedEventIndex: nextSelIdx,
            selection: null,
            insertMode: nextSelIdx === null ? false : edit.insertMode,
          },
        });
        return;
      }

      // 2. Append caret mode: pop last event (or step back into previous bar's rhythm)
      if (!edit.rhythmId) {
        if (edit.measureIndex > 0) {
          get().retargetRhythmEdit(edit.measureIndex - 1);
        }
        return;
      }
      let emptied = false;
      commitSongChange(
        (draft) => {
          const m = draft.measures[edit.measureIndex];
          if (!m?.rhythmAnnotations) return;
          const target = m.rhythmAnnotations.find((r) => r.id === edit.rhythmId);
          if (!target) return;
          target.events.pop();
          if (target.events.length === 0) {
            m.rhythmAnnotations = m.rhythmAnnotations.filter((r) => r.id !== edit.rhythmId);
            emptied = true;
          }
        },
        { keepRhythmEdit: true },
      );
      if (emptied) {
        set({
          rhythmEdit: {
            measureIndex: edit.measureIndex,
            rhythmId: null,
            position: edit.position,
            startBeatOffset: edit.startBeatOffset,
            selectedEventIndex: null,
            selection: null,
            insertMode: false,
          },
        });
      }
    },

    setRhythmPosition: (position) => {
      const edit = get().rhythmEdit;
      if (!edit) return;
      if (edit.rhythmId) {
        commitSongChange(
          (draft) => {
            const m = draft.measures[edit.measureIndex];
            const target = m?.rhythmAnnotations?.find((r) => r.id === edit.rhythmId);
            if (target) {
              target.position = position;
            }
          },
          { keepRhythmEdit: true },
        );
      }
      set({ rhythmEdit: { ...edit, position } });
    },

    deleteRhythmAnnotation: (measureIndex, rhythmId) => {
      const edit = get().rhythmEdit;
      const mIdx = measureIndex ?? edit?.measureIndex;
      const targetId = rhythmId ?? edit?.rhythmId;
      if (mIdx === undefined || !targetId) return;
      commitSongChange(
        (draft) => {
          const m = draft.measures[mIdx];
          if (!m?.rhythmAnnotations) return;
          m.rhythmAnnotations = m.rhythmAnnotations.filter((r) => r.id !== targetId);
        },
        { keepRhythmEdit: true },
      );
      if (edit && edit.measureIndex === mIdx && edit.rhythmId === targetId) {
        set({
          rhythmEdit: {
            measureIndex: mIdx,
            rhythmId: null,
            position: edit.position,
            startBeatOffset: edit.startBeatOffset,
            selectedEventIndex: null,
            selection: null,
            insertMode: false,
          },
        });
      }
    },

    // =========================================================================
    // OCCASIONAL STAFF (OSSIA) EDITING ACTIONS
    // =========================================================================
    startStaffEdit: (measureIndex, eventIndex = null) => {
      const state = get();
      const song = state.getActiveSong();
      const mIdx = Math.max(
        0,
        Math.min(measureIndex ?? state.cursor.measureIndex, song.measures.length - 1),
      );
      const m = song.measures[mIdx];
      if (!m) return;

      const prevOssia = mIdx > 0 ? song.measures[mIdx - 1]?.ossia : undefined;
      const existing = m.ossia;
      const clef: ClefType = existing?.clef ?? prevOssia?.clef ?? 'treble';
      const defaultPianoOctave = clef === 'bass' ? 2 : 4;

      // Ensure an ossia container exists on this measure so the staff immediately appears on-sheet
      if (!existing) {
        const ts = getEffectiveTimeSignature(song.measures, song.meta.timeSignature, mIdx);
        const startSlotIdx =
          measureIndex === undefined || measureIndex === state.cursor.measureIndex
            ? state.cursor.slotIndex
            : 0;
        const offsetQ = slotToStartBeatOffset(m, startSlotIdx, ts);
        commitSongChange(
          (draft) => {
            const target = draft.measures[mIdx];
            if (!target) return;
            target.ossia = {
              clef,
              keySignatureMode: prevOssia?.keySignatureMode ?? 'auto',
              customKey: prevOssia?.customKey,
              octaveShift: prevOssia?.octaveShift,
              startBeatOffset: offsetQ > 1e-4 ? offsetQ : undefined,
              events: [],
            };
          },
          { keepStaffEdit: true },
        );
      }

      const prevEdit = state.staffEdit;
      const refreshedM = get().getActiveSong().measures[mIdx];
      const evLen = refreshedM?.ossia?.events.length ?? 0;
      const clampedEventIdx =
        eventIndex !== null && eventIndex >= 0 && eventIndex < evLen ? eventIndex : null;

      set({
        inlineTextEdit: null,
        secondaryChordEdit: null,
        rhythmEdit: null,
        selectedNavJumpMeasure: null,
        cursor: { measureIndex: mIdx, slotIndex: state.cursor.measureIndex === mIdx ? state.cursor.slotIndex : 0 },
        selection: null,
        staffEdit: {
          measureIndex: mIdx,
          selectedEventIndex: clampedEventIdx,
          selection: null,
          activeDuration: prevEdit?.activeDuration ?? 'quarter',
          activeDotted: prevEdit?.activeDotted ?? false,
          activeTriplet: prevEdit?.activeTriplet ?? false,
          chordStackMode: prevEdit?.chordStackMode ?? false,
          muted: prevEdit?.muted ?? false,
          showVirtualPiano: prevEdit?.showVirtualPiano ?? false,
          pianoBaseOctave:
            prevEdit && existing?.clef === song.measures[prevEdit.measureIndex]?.ossia?.clef
              ? prevEdit.pianoBaseOctave
              : defaultPianoOctave,
        },
      });
    },

    closeStaffEdit: () => {
      const edit = get().staffEdit;
      if (edit) {
        const song = get().getActiveSong();
        const m = song.measures[edit.measureIndex];
        // Clean up untouched empty staff so closing never leaves blank ghost staves
        if (m?.ossia && m.ossia.events.length === 0) {
          commitSongChange(
            (draft) => {
              const target = draft.measures[edit.measureIndex];
              if (target?.ossia && target.ossia.events.length === 0) {
                delete target.ossia;
              }
            },
            { pushUndo: false, keepStaffEdit: false },
          );
          return;
        }
      }
      set({ staffEdit: null });
    },

    selectStaffEvent: (measureIndex, eventIndex, extend = false) => {
      const state = get();
      const song = state.getActiveSong();
      const mIdx = Math.max(0, Math.min(measureIndex, song.measures.length - 1));
      const m = song.measures[mIdx];
      if (!m) return;

      if (!state.staffEdit) {
        get().startStaffEdit(mIdx, eventIndex);
        return;
      }

      if (!m.ossia) {
        get().startStaffEdit(mIdx, null);
        return;
      }

      const evLen = m.ossia.events.length;
      const clampedIdx =
        eventIndex !== null && eventIndex >= 0 && eventIndex < evLen ? eventIndex : null;
      const selectedEv = clampedIdx !== null ? m.ossia.events[clampedIdx] : null;
      if (selectedEv && !selectedEv.isRest && selectedEv.pitches.length > 0 && !state.staffEdit.muted) {
        playStaffPitchesPreview(selectedEv.pitches);
      }

      let nextSelection: StaffSelectionRange | null = null;
      if (extend && clampedIdx !== null) {
        const prevEdit = state.staffEdit;
        const anchorMeasure = prevEdit.selection?.anchorMeasure ?? prevEdit.measureIndex;
        const anchorEventIndex =
          prevEdit.selection !== null
            ? prevEdit.selection.anchorEventIndex
            : prevEdit.selectedEventIndex ?? clampedIdx;
        nextSelection = {
          anchorMeasure,
          anchorEventIndex,
          focusMeasure: mIdx,
          focusEventIndex: clampedIdx,
        };
      }

      set({
        cursor: { measureIndex: mIdx, slotIndex: 0 },
        selection: null,
        staffEdit: {
          ...state.staffEdit,
          measureIndex: mIdx,
          selectedEventIndex: clampedIdx,
          selection: nextSelection,
          activeDuration: selectedEv?.duration ?? state.staffEdit.activeDuration,
          activeDotted: selectedEv ? Boolean(selectedEv.dotted) : state.staffEdit.activeDotted,
          activeTriplet: selectedEv ? selectedEv.tuplet === 3 : state.staffEdit.activeTriplet,
        },
      });
    },

    selectStaffMeasure: (measureIndex, extend = false) => {
      const state = get();
      const song = state.getActiveSong();
      const mIdx = Math.max(0, Math.min(measureIndex, song.measures.length - 1));
      if (!song.measures[mIdx]?.ossia) return;

      if (!state.staffEdit) {
        get().startStaffEdit(mIdx, null);
      }
      const currEdit = get().staffEdit;
      if (!currEdit) return;

      const anchorMeasure = extend
        ? (currEdit.selection?.anchorMeasure ?? currEdit.measureIndex)
        : mIdx;

      set({
        cursor: { measureIndex: mIdx, slotIndex: 0 },
        selection: null,
        staffEdit: {
          ...currEdit,
          measureIndex: mIdx,
          selectedEventIndex: null,
          selection: {
            anchorMeasure,
            anchorEventIndex: null,
            focusMeasure: mIdx,
            focusEventIndex: null,
          },
        },
      });
    },

    selectAllStaffPassage: () => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const groups = findContiguousOssiaGroups(song.measures);
      const group = groups.find(([s, e]) => edit.measureIndex >= s && edit.measureIndex <= e);
      if (!group) return;
      set({
        staffEdit: {
          ...edit,
          selectedEventIndex: null,
          selection: {
            anchorMeasure: group[0],
            anchorEventIndex: null,
            focusMeasure: group[1],
            focusEventIndex: null,
          },
        },
      });
    },

    clearStaffSelection: () => {
      const edit = get().staffEdit;
      if (!edit) return;
      set({ staffEdit: { ...edit, selectedEventIndex: null, selection: null } });
    },

    stepStaffCursor: (delta, extend = false) => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const m = song.measures[edit.measureIndex];
      const events = m?.ossia?.events ?? [];

      if (extend) {
        // Build flattened list of all events across the active contiguous ossia passage (or all ossia bars)
        const allOssiaEvents: Array<{ mIdx: number; eIdx: number }> = [];
        for (let mi = 0; mi < song.measures.length; mi++) {
          const evs = song.measures[mi]?.ossia?.events;
          if (!evs) continue;
          for (let ei = 0; ei < evs.length; ei++) {
            allOssiaEvents.push({ mIdx: mi, eIdx: ei });
          }
        }
        if (allOssiaEvents.length === 0) return;

        // Locate current focus event in flattened list
        const focusM = edit.selection?.focusMeasure ?? edit.measureIndex;
        const focusE =
          edit.selection?.focusEventIndex ??
          edit.selectedEventIndex ??
          (events.length > 0 ? events.length - 1 : 0);

        let curFlatIdx = allOssiaEvents.findIndex((it) => it.mIdx === focusM && it.eIdx === focusE);
        if (curFlatIdx === -1) {
          // If starting from append caret at end of bar, start at last event in that bar
          curFlatIdx = allOssiaEvents.reduce(
            (best, it, idx) => (it.mIdx <= focusM ? idx : best),
            0,
          );
          if (delta < 0 && edit.selectedEventIndex === null && edit.selection === null) {
            const target = allOssiaEvents[curFlatIdx];
            get().selectStaffEvent(target.mIdx, target.eIdx, true);
            return;
          }
        }

        const nextFlatIdx = Math.max(0, Math.min(allOssiaEvents.length - 1, curFlatIdx + delta));
        const target = allOssiaEvents[nextFlatIdx];
        get().selectStaffEvent(target.mIdx, target.eIdx, true);
        return;
      }

      if (delta < 0) {
        if (edit.selectedEventIndex === null) {
          if (events.length > 0) {
            get().selectStaffEvent(edit.measureIndex, events.length - 1, false);
            return;
          }
        } else if (edit.selectedEventIndex > 0) {
          get().selectStaffEvent(edit.measureIndex, edit.selectedEventIndex - 1, false);
          return;
        }
        // Step to previous measure
        if (edit.measureIndex > 0) {
          const prevM = song.measures[edit.measureIndex - 1];
          const prevLen = prevM?.ossia?.events.length ?? 0;
          get().selectStaffEvent(edit.measureIndex - 1, prevLen > 0 ? prevLen - 1 : null, false);
        }
      } else {
        if (edit.selectedEventIndex !== null) {
          if (edit.selectedEventIndex < events.length - 1) {
            get().selectStaffEvent(edit.measureIndex, edit.selectedEventIndex + 1, false);
            return;
          }
          // Move from last event to append caret in same bar
          set({ staffEdit: { ...edit, selectedEventIndex: null, selection: null } });
          return;
        }
        // Step to next measure
        if (edit.measureIndex < song.measures.length - 1) {
          const nextM = song.measures[edit.measureIndex + 1];
          const nextLen = nextM?.ossia?.events.length ?? 0;
          get().selectStaffEvent(edit.measureIndex + 1, nextLen > 0 ? 0 : null, false);
        }
      }
    },

    setStaffDuration: (duration) => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const resolved = resolveStaffSelection(state.getActiveSong(), edit);
      if (resolved.events.length > 0) {
        commitSongChange(
          (draft) => {
            for (const { measureIndex, eventIndex } of resolved.events) {
              const ev = draft.measures[measureIndex]?.ossia?.events[eventIndex];
              if (ev) ev.duration = duration;
            }
          },
          { keepStaffEdit: true },
        );
      }
      set({ staffEdit: { ...edit, activeDuration: duration } });
    },

    toggleStaffDotted: () => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const next = !edit.activeDotted;
      const resolved = resolveStaffSelection(state.getActiveSong(), edit);
      if (resolved.events.length > 0) {
        commitSongChange(
          (draft) => {
            for (const { measureIndex, eventIndex } of resolved.events) {
              const ev = draft.measures[measureIndex]?.ossia?.events[eventIndex];
              if (ev) ev.dotted = next || undefined;
            }
          },
          { keepStaffEdit: true },
        );
      }
      set({ staffEdit: { ...edit, activeDotted: next } });
    },

    toggleStaffTriplet: () => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const next = !edit.activeTriplet;
      const resolved = resolveStaffSelection(state.getActiveSong(), edit);
      if (resolved.events.length > 0) {
        commitSongChange(
          (draft) => {
            for (const { measureIndex, eventIndex } of resolved.events) {
              const ev = draft.measures[measureIndex]?.ossia?.events[eventIndex];
              if (ev) ev.tuplet = next ? 3 : undefined;
            }
          },
          { keepStaffEdit: true },
        );
      }
      set({ staffEdit: { ...edit, activeTriplet: next } });
    },

    toggleStaffChordStackMode: () => {
      const edit = get().staffEdit;
      if (!edit) return;
      set({ staffEdit: { ...edit, chordStackMode: !edit.chordStackMode } });
    },

    toggleStaffMuted: () => {
      const edit = get().staffEdit;
      if (!edit) return;
      set({ staffEdit: { ...edit, muted: !edit.muted } });
    },

    toggleStaffVirtualPiano: () => {
      const edit = get().staffEdit;
      if (!edit) return;
      set({ staffEdit: { ...edit, showVirtualPiano: !edit.showVirtualPiano } });
    },

    shiftStaffPianoOctave: (delta) => {
      const edit = get().staffEdit;
      if (!edit) return;
      const next = Math.max(1, Math.min(5, edit.pianoBaseOctave + delta));
      set({ staffEdit: { ...edit, pianoBaseOctave: next } });
    },

    inputStaffNote: (pitchOrStep, stackIntoCurrent = false) => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      let targetMIdx = edit.measureIndex;
      const currM = song.measures[targetMIdx];
      if (!currM) return;

      const songKey = getSongWrittenKey(song).label;
      const currOssia: OssiaMeasure = currM.ossia ?? {
        clef: 'treble',
        keySignatureMode: 'auto',
        events: [],
      };
      const keySig = resolveOssiaKeySignature(currOssia, songKey);

      // Find reference pitch for nearest-octave selection (last sounding pitch in current or previous bar)
      const findRefPitch = (): StaffPitch | null => {
        const refIdx =
          edit.selectedEventIndex !== null
            ? edit.selectedEventIndex
            : currOssia.events.length - 1;
        for (let i = Math.min(refIdx, currOssia.events.length - 1); i >= 0; i--) {
          const ev = currOssia.events[i];
          if (!ev.isRest && ev.pitches.length > 0) {
            return ev.pitches[ev.pitches.length - 1];
          }
        }
        if (targetMIdx > 0) {
          const prevEvs = song.measures[targetMIdx - 1]?.ossia?.events ?? [];
          for (let i = prevEvs.length - 1; i >= 0; i--) {
            if (!prevEvs[i].isRest && prevEvs[i].pitches.length > 0) {
              return prevEvs[i].pitches[prevEvs[i].pitches.length - 1];
            }
          }
        }
        return null;
      };

      const pitch: StaffPitch =
        typeof pitchOrStep === 'string'
          ? pickNearestOctavePitch(
              pitchOrStep,
              keySig.alterMap,
              currOssia.clef,
              findRefPitch(),
              currOssia.octaveShift ?? 0,
            )
          : { ...pitchOrStep };

      const shouldStack = stackIntoCurrent || edit.chordStackMode;
      if (shouldStack) {
        // Stack onto selected event, or last event if at append caret and last event is not a rest
        const stackIdx =
          edit.selectedEventIndex !== null
            ? edit.selectedEventIndex
            : currOssia.events.length > 0 && !currOssia.events[currOssia.events.length - 1].isRest
              ? currOssia.events.length - 1
              : -1;

        if (stackIdx >= 0) {
          let previewPitches: StaffPitch[] = [pitch];
          commitSongChange(
            (draft) => {
              const targetM = draft.measures[targetMIdx];
              if (!targetM?.ossia) return;
              const ev = targetM.ossia.events[stackIdx];
              if (!ev) return;
              ev.isRest = false;
              const alreadyExists = ev.pitches.some((p) => isSamePitch(p, pitch));
              if (alreadyExists && ev.pitches.length > 1) {
                ev.pitches = ev.pitches.filter((p) => !isSamePitch(p, pitch));
              } else {
                ev.pitches = normalizeChordPitches([...ev.pitches, pitch]);
              }
              previewPitches = ev.pitches;
            },
            { keepStaffEdit: true },
          );
          if (!edit.muted) {
            playStaffPitchesPreview(previewPitches);
          }
          // Preserve append caret (null) when stacking via Shift+note at the end of the bar,
          // so typing the next unshifted note immediately advances to a new event!
          set({
            staffEdit: {
              ...edit,
              selectedEventIndex: edit.selectedEventIndex !== null ? stackIdx : null,
            },
          });
          return;
        }
      }

      // Sequential note entry: replace selected event's pitch if an event is selected,
      // OR append at end (auto-flowing to next measure when current measure is full!)
      if (edit.selectedEventIndex !== null && edit.selectedEventIndex < currOssia.events.length) {
        const replaceIdx = edit.selectedEventIndex;
        commitSongChange(
          (draft) => {
            const ev = draft.measures[targetMIdx]?.ossia?.events[replaceIdx];
            if (!ev) return;
            ev.isRest = false;
            ev.pitches = [pitch];
            ev.duration = edit.activeDuration;
            ev.dotted = edit.activeDotted || undefined;
            ev.tuplet = edit.activeTriplet ? 3 : undefined;
          },
          { keepStaffEdit: true },
        );
        if (!edit.muted) {
          playStaffPitchesPreview([pitch]);
        }
        const nextSel =
          replaceIdx + 1 < currOssia.events.length ? replaceIdx + 1 : null;
        set({ staffEdit: { ...edit, selectedEventIndex: nextSel, selection: null } });
        return;
      }

      // Check capacity for append -> auto-flow into next measure if full!
      const ts = getEffectiveTimeSignature(song.measures, song.meta.timeSignature, targetMIdx);
      const capQ = measureCapacityInQuarterBeats(ts);
      const usedQ =
        (currOssia.startBeatOffset ?? 0) +
        currOssia.events.reduce((acc, ev) => acc + staffEventQuarterBeats(ev, capQ), 0);
      const newEvDurQ = staffEventQuarterBeats(
        {
          duration: edit.activeDuration,
          dotted: edit.activeDotted || undefined,
          tuplet: edit.activeTriplet ? 3 : undefined,
        },
        capQ,
      );

      if (usedQ + newEvDurQ > capQ + 1e-4 && targetMIdx + 1 < song.measures.length) {
        targetMIdx += 1;
      }

      const newEv: StaffEvent = {
        id: genId('stf'),
        duration: edit.activeDuration,
        dotted: edit.activeDotted || undefined,
        tuplet: edit.activeTriplet ? 3 : undefined,
        pitches: [pitch],
      };

      commitSongChange(
        (draft) => {
          const targetM = draft.measures[targetMIdx];
          if (!targetM) return;
          if (!targetM.ossia) {
            targetM.ossia = {
              clef: currOssia.clef,
              keySignatureMode: currOssia.keySignatureMode,
              customKey: currOssia.customKey,
              octaveShift: currOssia.octaveShift,
              events: [],
            };
          }
          targetM.ossia.events.push(newEv);
        },
        { keepStaffEdit: true },
      );

      if (!edit.muted) {
        playStaffPitchesPreview([pitch]);
      }

      set({
        cursor: { measureIndex: targetMIdx, slotIndex: 0 },
        staffEdit: {
          ...edit,
          measureIndex: targetMIdx,
          selectedEventIndex: null,
          selection: null,
        },
      });
    },

    inputStaffRest: () => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      let targetMIdx = edit.measureIndex;
      const currM = song.measures[targetMIdx];
      if (!currM) return;

      const currOssia: OssiaMeasure = currM.ossia ?? {
        clef: 'treble',
        keySignatureMode: 'auto',
        events: [],
      };

      const resolved = resolveStaffSelection(song, edit);
      if (resolved.events.length > 0) {
        commitSongChange(
          (draft) => {
            for (const { measureIndex, eventIndex } of resolved.events) {
              const ev = draft.measures[measureIndex]?.ossia?.events[eventIndex];
              if (!ev) continue;
              ev.isRest = true;
              ev.pitches = [];
              ev.tieToNext = undefined;
              ev.articulations = undefined;
            }
          },
          { keepStaffEdit: true },
        );
        return;
      }

      const ts = getEffectiveTimeSignature(song.measures, song.meta.timeSignature, targetMIdx);
      const capQ = measureCapacityInQuarterBeats(ts);
      const usedQ =
        (currOssia.startBeatOffset ?? 0) +
        currOssia.events.reduce((acc, ev) => acc + staffEventQuarterBeats(ev, capQ), 0);
      const newEvDurQ = staffEventQuarterBeats(
        {
          duration: edit.activeDuration,
          dotted: edit.activeDotted || undefined,
          tuplet: edit.activeTriplet ? 3 : undefined,
        },
        capQ,
      );

      if (usedQ + newEvDurQ > capQ + 1e-4 && targetMIdx + 1 < song.measures.length) {
        targetMIdx += 1;
      }

      commitSongChange(
        (draft) => {
          const targetM = draft.measures[targetMIdx];
          if (!targetM) return;
          if (!targetM.ossia) {
            targetM.ossia = {
              clef: currOssia.clef,
              keySignatureMode: currOssia.keySignatureMode,
              customKey: currOssia.customKey,
              octaveShift: currOssia.octaveShift,
              events: [],
            };
          }
          targetM.ossia.events.push({
            id: genId('stf'),
            duration: edit.activeDuration,
            dotted: edit.activeDotted || undefined,
            tuplet: edit.activeTriplet ? 3 : undefined,
            isRest: true,
            pitches: [],
          });
        },
        { keepStaffEdit: true },
      );

      set({
        cursor: { measureIndex: targetMIdx, slotIndex: 0 },
        staffEdit: { ...edit, measureIndex: targetMIdx, selectedEventIndex: null },
      });
    },

    shiftSelectedStaffPitchSemitone: (delta) => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const resolved = resolveStaffSelection(song, edit);
      const targets =
        resolved.events.length > 0
          ? resolved.events
          : (() => {
              const evs = song.measures[edit.measureIndex]?.ossia?.events ?? [];
              return evs.length > 0
                ? [{ measureIndex: edit.measureIndex, eventIndex: evs.length - 1 }]
                : [];
            })();
      if (targets.length === 0) return;

      const songKey = getSongWrittenKey(song).label;
      let lastPreview: StaffPitch[] = [];

      commitSongChange(
        (draft) => {
          for (const { measureIndex, eventIndex } of targets) {
            const ossia = draft.measures[measureIndex]?.ossia;
            const ev = ossia?.events[eventIndex];
            if (!ossia || !ev || ev.isRest || ev.pitches.length === 0) continue;
            const keySig = resolveOssiaKeySignature(ossia, songKey);
            const preferFlat = delta < 0 ? true : keySig.preferFlat;
            ev.pitches = normalizeChordPitches(
              ev.pitches.map((p) => shiftPitchSemitone(p, delta, preferFlat, keySig.alterMap)),
            );
            lastPreview = ev.pitches;
          }
        },
        { keepStaffEdit: true },
      );

      if (!edit.muted && lastPreview.length > 0) {
        playStaffPitchesPreview(lastPreview);
      }
    },

    shiftSelectedStaffPitchOctave: (delta) => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const resolved = resolveStaffSelection(song, edit);
      const targets =
        resolved.events.length > 0
          ? resolved.events
          : (() => {
              const evs = song.measures[edit.measureIndex]?.ossia?.events ?? [];
              return evs.length > 0
                ? [{ measureIndex: edit.measureIndex, eventIndex: evs.length - 1 }]
                : [];
            })();
      if (targets.length === 0) return;

      let lastPreview: StaffPitch[] = [];
      commitSongChange(
        (draft) => {
          for (const { measureIndex, eventIndex } of targets) {
            const ev = draft.measures[measureIndex]?.ossia?.events[eventIndex];
            if (!ev || ev.isRest || ev.pitches.length === 0) continue;
            ev.pitches = normalizeChordPitches(ev.pitches.map((p) => shiftPitchOctave(p, delta)));
            lastPreview = ev.pitches;
          }
        },
        { keepStaffEdit: true },
      );

      if (!edit.muted && lastPreview.length > 0) {
        playStaffPitchesPreview(lastPreview);
      }
    },

    setSelectedStaffAccidental: (alter) => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const resolved = resolveStaffSelection(song, edit);
      const targets =
        resolved.events.length > 0
          ? resolved.events
          : (() => {
              const evs = song.measures[edit.measureIndex]?.ossia?.events ?? [];
              return evs.length > 0
                ? [{ measureIndex: edit.measureIndex, eventIndex: evs.length - 1 }]
                : [];
            })();
      if (targets.length === 0) return;

      let lastPreview: StaffPitch[] = [];
      commitSongChange(
        (draft) => {
          for (const { measureIndex, eventIndex } of targets) {
            const ev = draft.measures[measureIndex]?.ossia?.events[eventIndex];
            if (!ev || ev.isRest || ev.pitches.length === 0) continue;
            const topIdx = ev.pitches.length - 1;
            ev.pitches[topIdx] = {
              ...ev.pitches[topIdx],
              alter,
              forceAccidental: alter === 0 ? true : undefined,
            };
            lastPreview = ev.pitches;
          }
        },
        { keepStaffEdit: true },
      );

      if (!edit.muted && lastPreview.length > 0) {
        playStaffPitchesPreview(lastPreview);
      }
    },

    toggleSelectedStaffTie: () => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const resolved = resolveStaffSelection(song, edit);
      const targets =
        resolved.events.length > 0
          ? resolved.events
          : (() => {
              const evs = song.measures[edit.measureIndex]?.ossia?.events ?? [];
              return evs.length > 0
                ? [{ measureIndex: edit.measureIndex, eventIndex: evs.length - 1 }]
                : [];
            })();
      if (targets.length === 0) return;

      commitSongChange(
        (draft) => {
          const allTied = targets.every(({ measureIndex, eventIndex }) => {
            const ev = draft.measures[measureIndex]?.ossia?.events[eventIndex];
            return !ev || ev.isRest || Boolean(ev.tieToNext);
          });
          for (const { measureIndex, eventIndex } of targets) {
            const ev = draft.measures[measureIndex]?.ossia?.events[eventIndex];
            if (!ev || ev.isRest) continue;
            ev.tieToNext = !allTied || undefined;
          }
        },
        { keepStaffEdit: true },
      );
    },

    toggleSelectedStaffArticulation: (art) => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const resolved = resolveStaffSelection(song, edit);
      const targets =
        resolved.events.length > 0
          ? resolved.events
          : (() => {
              const evs = song.measures[edit.measureIndex]?.ossia?.events ?? [];
              return evs.length > 0
                ? [{ measureIndex: edit.measureIndex, eventIndex: evs.length - 1 }]
                : [];
            })();
      if (targets.length === 0) return;

      commitSongChange(
        (draft) => {
          const allHave = targets.every(({ measureIndex, eventIndex }) => {
            const ev = draft.measures[measureIndex]?.ossia?.events[eventIndex];
            return !ev || ev.isRest || Boolean(ev.articulations?.includes(art));
          });
          for (const { measureIndex, eventIndex } of targets) {
            const ev = draft.measures[measureIndex]?.ossia?.events[eventIndex];
            if (!ev || ev.isRest) continue;
            const list = ev.articulations ?? [];
            if (allHave) {
              const next = list.filter((a) => a !== art);
              ev.articulations = next.length > 0 ? next : undefined;
            } else if (!list.includes(art)) {
              ev.articulations = [...list, art];
            }
          }
        },
        { keepStaffEdit: true },
      );
    },

    backspaceStaffEvent: () => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const resolved = resolveStaffSelection(song, edit);

      // Multi-measure selection: clear all events in all selected measures
      if (resolved.kind === 'measures' && resolved.measureIndices.length > 0) {
        commitSongChange(
          (draft) => {
            for (const mIdx of resolved.measureIndices) {
              const target = draft.measures[mIdx]?.ossia;
              if (target) target.events = [];
            }
          },
          { keepStaffEdit: true },
        );
        const firstM = resolved.measureIndices[0];
        set({
          cursor: { measureIndex: firstM, slotIndex: 0 },
          staffEdit: { ...edit, measureIndex: firstM, selectedEventIndex: null, selection: null },
        });
        return;
      }

      // Multi-event selection (2+ events, possibly across multiple bars)
      if (resolved.kind === 'events' && resolved.events.length > 1) {
        const grouped = new Map<number, number[]>();
        for (const { measureIndex, eventIndex } of resolved.events) {
          const arr = grouped.get(measureIndex) ?? [];
          arr.push(eventIndex);
          grouped.set(measureIndex, arr);
        }
        commitSongChange(
          (draft) => {
            for (const [mIdx, indices] of grouped.entries()) {
              const target = draft.measures[mIdx]?.ossia;
              if (!target) continue;
              const sortedDesc = [...indices].sort((a, b) => b - a);
              for (const idx of sortedDesc) {
                target.events.splice(idx, 1);
              }
            }
          },
          { keepStaffEdit: true },
        );
        const firstM = resolved.events[0].measureIndex;
        set({
          cursor: { measureIndex: firstM, slotIndex: 0 },
          staffEdit: { ...edit, measureIndex: firstM, selectedEventIndex: null, selection: null },
        });
        return;
      }

      const m = song.measures[edit.measureIndex];
      const ossia = m?.ossia;
      if (!ossia || ossia.events.length === 0) {
        // Step back into previous measure if it has an ossia staff
        if (edit.measureIndex > 0 && song.measures[edit.measureIndex - 1]?.ossia) {
          const prevIdx = edit.measureIndex - 1;
          commitSongChange(
            (draft) => {
              if (draft.measures[edit.measureIndex]?.ossia?.events.length === 0) {
                delete draft.measures[edit.measureIndex].ossia;
              }
            },
            { pushUndo: false, keepStaffEdit: true },
          );
          set({
            cursor: { measureIndex: prevIdx, slotIndex: 0 },
            staffEdit: { ...edit, measureIndex: prevIdx, selectedEventIndex: null, selection: null },
          });
        }
        return;
      }

      const removeIdx =
        edit.selectedEventIndex !== null ? edit.selectedEventIndex : ossia.events.length - 1;
      commitSongChange(
        (draft) => {
          const target = draft.measures[edit.measureIndex]?.ossia;
          if (!target) return;
          target.events.splice(removeIdx, 1);
        },
        { keepStaffEdit: true },
      );

      const newLen = Math.max(0, ossia.events.length - 1);
      set({
        staffEdit: {
          ...edit,
          selection: null,
          selectedEventIndex:
            edit.selectedEventIndex !== null
              ? newLen === 0
                ? null
                : Math.min(edit.selectedEventIndex, newLen - 1)
              : null,
        },
      });
    },

    setStaffClef: (clef) => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const resolved = resolveStaffSelection(state.getActiveSong(), edit);
      const targetMeasures =
        resolved.measureIndices.length > 0 ? resolved.measureIndices : [edit.measureIndex];
      commitSongChange(
        (draft) => {
          for (const mIdx of targetMeasures) {
            const m = draft.measures[mIdx];
            if (!m) continue;
            if (!m.ossia) {
              m.ossia = { clef, keySignatureMode: 'auto', events: [] };
            } else {
              m.ossia.clef = clef;
            }
          }
        },
        { keepStaffEdit: true },
      );
      set({
        staffEdit: {
          ...edit,
          pianoBaseOctave: clef === 'bass' ? 2 : 4,
        },
      });
    },

    setStaffKeySignatureMode: (mode, customKey) => {
      const edit = get().staffEdit;
      if (!edit) return;
      commitSongChange(
        (draft) => {
          // Apply across the entire contiguous ossia passage so key signature stays coherent
          const groups = findContiguousOssiaGroups(draft.measures);
          const group = groups.find(
            ([s, e]) => edit.measureIndex >= s && edit.measureIndex <= e,
          );
          const start = group ? group[0] : edit.measureIndex;
          const end = group ? group[1] : edit.measureIndex;
          for (let i = start; i <= end; i++) {
            const target = draft.measures[i]?.ossia;
            if (!target) continue;
            target.keySignatureMode = mode;
            if (mode === 'custom') {
              target.customKey = customKey ?? target.customKey ?? 'C';
            } else {
              target.customKey = undefined;
            }
          }
        },
        { keepStaffEdit: true },
      );
    },

    setStaffOctaveShift: (shift) => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const resolved = resolveStaffSelection(state.getActiveSong(), edit);
      const targetMeasures =
        resolved.measureIndices.length > 0 ? resolved.measureIndices : [edit.measureIndex];
      commitSongChange(
        (draft) => {
          for (const mIdx of targetMeasures) {
            const target = draft.measures[mIdx]?.ossia;
            if (target) {
              target.octaveShift = shift === 0 ? undefined : shift;
            }
          }
        },
        { keepStaffEdit: true },
      );
    },

    transposeActiveOssiaOctave: (delta) => {
      const state = get();
      const edit = state.staffEdit;
      if (!edit) return;
      const song = state.getActiveSong();
      const resolved = resolveStaffSelection(song, edit);

      // Respect explicit selection (single note, multi-note range, or selected whole measure(s))!
      if (resolved.events.length > 0) {
        let lastPreview: StaffPitch[] = [];
        commitSongChange(
          (draft) => {
            for (const { measureIndex, eventIndex } of resolved.events) {
              const ev = draft.measures[measureIndex]?.ossia?.events[eventIndex];
              if (!ev || ev.isRest || ev.pitches.length === 0) continue;
              ev.pitches = normalizeChordPitches(ev.pitches.map((p) => shiftPitchOctave(p, delta)));
              lastPreview = ev.pitches;
            }
          },
          { keepStaffEdit: true },
        );
        if (!edit.muted && lastPreview.length > 0) {
          playStaffPitchesPreview(lastPreview);
        }
        const label =
          resolved.kind === 'measures'
            ? `${resolved.measureIndices.length} compasso(s) transposto(s)`
            : resolved.events.length === 1
              ? 'Nota transposta'
              : `${resolved.events.length} notas transpostas`;
        get().showToast(`${label} ${delta > 0 ? '+1' : '−1'} oitava`);
        return;
      }

      // No specific note/measure selected -> transpose the active contiguous ossia passage
      commitSongChange(
        (draft) => {
          const groups = findContiguousOssiaGroups(draft.measures);
          const group = groups.find(
            ([s, e]) => edit.measureIndex >= s && edit.measureIndex <= e,
          );
          const start = group ? group[0] : edit.measureIndex;
          const end = group ? group[1] : edit.measureIndex;
          for (let i = start; i <= end; i++) {
            const target = draft.measures[i]?.ossia;
            if (!target) continue;
            target.events = target.events.map((ev) => ({
              ...ev,
              pitches: ev.pitches.map((p) => shiftPitchOctave(p, delta)),
            }));
          }
        },
        { keepStaffEdit: true },
      );
      get().showToast(`Trecho da pauta transposto ${delta > 0 ? '+1' : '−1'} oitava`);
    },

    setStaffStartOffset: (offsetQ) => {
      const edit = get().staffEdit;
      if (!edit) return;
      const song = get().getActiveSong();
      const ts = getEffectiveTimeSignature(song.measures, song.meta.timeSignature, edit.measureIndex);
      const capQ = measureCapacityInQuarterBeats(ts);
      const clamped = Math.max(0, Math.min(Math.max(0, capQ - 0.25), Math.round(offsetQ * 16) / 16));
      commitSongChange(
        (draft) => {
          const target = draft.measures[edit.measureIndex]?.ossia;
          if (target) {
            target.startBeatOffset = clamped > 1e-4 ? clamped : undefined;
          }
        },
        { keepStaffEdit: true },
      );
    },

    deleteOssiaMeasure: (measureIndex) => {
      const state = get();
      const edit = state.staffEdit;
      if (measureIndex === undefined && edit) {
        const resolved = resolveStaffSelection(state.getActiveSong(), edit);
        // If specific note(s) are selected, delete only those selected notes!
        if (resolved.kind === 'events' && resolved.events.length > 0) {
          get().backspaceStaffEvent();
          return;
        }
        // If whole measure(s) are selected, delete the ossia from all selected measures!
        if (resolved.kind === 'measures' && resolved.measureIndices.length > 0) {
          commitSongChange(
            (draft) => {
              for (const mIdx of resolved.measureIndices) {
                const m = draft.measures[mIdx];
                if (m) delete m.ossia;
              }
            },
            { keepStaffEdit: false },
          );
          set({ staffEdit: null });
          return;
        }
      }
      const mIdx = measureIndex ?? edit?.measureIndex;
      if (mIdx === undefined) return;
      commitSongChange(
        (draft) => {
          const m = draft.measures[mIdx];
          if (m) delete m.ossia;
        },
        { keepStaffEdit: false },
      );
      set({ staffEdit: null });
    },

    startSecondaryChordEdit: (measureIndex, slotIndex) => {
      const state = get();
      const song = state.getActiveSong();
      const mIdx = Math.max(
        0,
        Math.min(song.measures.length - 1, measureIndex ?? state.cursor.measureIndex),
      );
      const m = song.measures[mIdx];
      if (!m) return;
      const sIdx = Math.max(
        0,
        Math.min(m.slots.length - 1, slotIndex ?? state.cursor.slotIndex),
      );
      const existing = m.slots[sIdx]?.secondaryChord ?? '';
      set({
        inlineTextEdit: null,
        secondaryChordEdit: { measureIndex: mIdx, slotIndex: sIdx, text: existing },
        cursor: { measureIndex: mIdx, slotIndex: sIdx },
        selection: null,
      });
    },

    updateSecondaryChordEdit: (text) =>
      set((s) => {
        if (!s.secondaryChordEdit) return {};
        const song = s.getActiveSong();
        const formatted = song.meta.autoCapitalize ? autoCapitalizeChordInput(text) : text;
        return { secondaryChordEdit: { ...s.secondaryChordEdit, text: formatted } };
      }),

    commitSecondaryChordEdit: (advanceToNextSlot = false) => {
      const state = get();
      const edit = state.secondaryChordEdit;
      if (!edit) return;
      const trimmed = edit.text.trim();
      state.setSlotSecondaryChord(edit.measureIndex, edit.slotIndex, trimmed);

      if (advanceToNextSlot) {
        const song = get().getActiveSong();
        const currM = song.measures[edit.measureIndex];
        let nextM = edit.measureIndex;
        let nextS = edit.slotIndex + 1;
        if (!currM || nextS >= currM.slots.length) {
          if (edit.measureIndex + 1 < song.measures.length) {
            nextM = edit.measureIndex + 1;
            nextS = 0;
          } else {
            set({ secondaryChordEdit: null });
            return;
          }
        }
        const existingNext = song.measures[nextM]?.slots[nextS]?.secondaryChord ?? '';
        set({
          cursor: { measureIndex: nextM, slotIndex: nextS },
          secondaryChordEdit: { measureIndex: nextM, slotIndex: nextS, text: existingNext },
        });
      } else {
        set({ secondaryChordEdit: null });
      }
    },

    cancelSecondaryChordEdit: () => set({ secondaryChordEdit: null }),

    setSlotSecondaryChord: (measureIndex, slotIndex, text) => {
      const song = get().getActiveSong();
      const trimmed = text.trim();
      const formatted =
        trimmed && song.meta.autoCapitalize ? autoCapitalizeChordInput(trimmed) : trimmed;
      commitSongChange((draft) => {
        const slot = draft.measures[measureIndex]?.slots[slotIndex];
        if (!slot) return;
        slot.secondaryChord = formatted || undefined;
      });
    },

    setSelectionRange: (range) => set({ selection: range, ghostSectionPaste: null }),

    setMeasureWidthScales: (updates, pushUndo = true) => {
      if (updates.length === 0) return;
      commitSongChange(
        (draft) => {
          for (const u of updates) {
            const m = draft.measures[u.measureIndex];
            if (!m) continue;
            const clamped = Math.round(Math.max(0.4, Math.min(4.5, u.widthScale)) * 100) / 100;
            const nextScale = Math.abs(clamped - 1.0) < 0.03 ? undefined : clamped;
            m.widthScale = nextScale;
            const effTs = getEffectiveTimeSignature(
              draft.measures,
              draft.meta.timeSignature,
              u.measureIndex,
            );
            m.slots = reconcileSlotsForSubdivision(m.slots, effTs, nextScale ?? 1.0);
          }
        },
        { pushUndo, clearGhost: false },
      );
      const { measureIndex, slotIndex } = get().cursor;
      const curM = get().getActiveSong().measures[measureIndex];
      if (curM && slotIndex >= curM.slots.length) {
        set({ cursor: { measureIndex, slotIndex: Math.max(0, curM.slots.length - 1) } });
      }
    },

    resetAllMeasureWidths: () => {
      commitSongChange((draft) => {
        draft.meta.measureWidthScale = 1.0;
        draft.measures.forEach((m, idx) => {
          m.widthScale = undefined;
          const effTs = getEffectiveTimeSignature(draft.measures, draft.meta.timeSignature, idx);
          m.slots = reconcileSlotsForSubdivision(m.slots, effTs, 1.0);
        });
      });
      const { measureIndex, slotIndex } = get().cursor;
      const curM = get().getActiveSong().measures[measureIndex];
      if (curM && slotIndex >= curM.slots.length) {
        set({ cursor: { measureIndex, slotIndex: Math.max(0, curM.slots.length - 1) } });
      }
      get().showToast('Largura dos compassos restaurada para 100%');
    },

    setCursor: (pos, extendSelection = false) => {
      verticalNavAnchor = null;
      const song = get().getActiveSong();
      const mIdx = Math.max(0, Math.min(song.measures.length - 1, pos.measureIndex));
      const m = song.measures[mIdx];
      const sIdx = Math.max(0, Math.min((m?.slots.length ?? 1) - 1, pos.slotIndex));

      if (extendSelection) {
        const prevAnchor = get().selection?.startMeasure ?? get().cursor.measureIndex;
        set({
          cursor: { measureIndex: mIdx, slotIndex: sIdx },
          selection: {
            startMeasure: Math.min(prevAnchor, mIdx),
            endMeasure: Math.max(prevAnchor, mIdx),
          },
          ghostSectionPaste: null,
          sidebarNavActive: false,
        });
      } else {
        set({
          cursor: { measureIndex: mIdx, slotIndex: sIdx },
          selection: null,
          ghostSectionPaste: null,
          sidebarNavActive: false,
        });
      }
    },

    clearSelection: () => set({ selection: null }),

    selectAllMeasures: () => {
      const song = get().getActiveSong();
      if (song.measures.length === 0) return;
      set({
        selection: { startMeasure: 0, endMeasure: song.measures.length - 1 },
      });
    },

    moveCursor: (dir, extendSelection = false) => {
      const state = get();
      const song = state.getActiveSong();
      const { measureIndex, slotIndex } = state.cursor;
      const m = song.measures[measureIndex];
      if (!m) return;

      if (dir === 'right') {
        if (slotIndex + 1 < m.slots.length) {
          state.setCursor({ measureIndex, slotIndex: slotIndex + 1 }, extendSelection);
        } else if (measureIndex + 1 < song.measures.length) {
          state.setCursor({ measureIndex: measureIndex + 1, slotIndex: 0 }, extendSelection);
        }
      } else if (dir === 'left') {
        if (slotIndex > 0) {
          state.setCursor({ measureIndex, slotIndex: slotIndex - 1 }, extendSelection);
        } else if (measureIndex > 0) {
          const prevM = song.measures[measureIndex - 1];
          state.setCursor(
            { measureIndex: measureIndex - 1, slotIndex: Math.max(0, prevM.slots.length - 1) },
            extendSelection,
          );
        }
      } else if (dir === 'down' || dir === 'up') {
        const preferredX =
          verticalNavAnchor &&
          verticalNavAnchor.songRef === song &&
          verticalNavAnchor.measureIndex === measureIndex &&
          verticalNavAnchor.slotIndex === slotIndex
            ? verticalNavAnchor.x
            : null;
        const target = findVerticalCursorTarget(song, measureIndex, slotIndex, dir, preferredX);
        if (!target) return;
        state.setCursor(
          { measureIndex: target.measureIndex, slotIndex: target.slotIndex },
          extendSelection,
        );
        verticalNavAnchor = {
          songRef: song,
          measureIndex: target.measureIndex,
          slotIndex: target.slotIndex,
          x: target.anchorX,
        };
      }
    },

    advanceBeat: () => {
      const state = get();
      const song = state.getActiveSong();
      const { measureIndex, slotIndex } = state.cursor;
      const m = song.measures[measureIndex];
      if (!m) return;

      // Expand standalone 'n' shorthand cleanly if user typed 'n' and pressed Enter
      const currRaw = m.slots[slotIndex]?.rawText.trim();
      if (currRaw === 'n' || currRaw === 'N') {
        state.setSlotText(measureIndex, slotIndex, 'N.C.', false);
      }

      if (slotIndex + 1 < m.slots.length) {
        set({ cursor: { measureIndex, slotIndex: slotIndex + 1 }, selection: null, ghostSectionPaste: null });
        return;
      }

      if (measureIndex + 1 < song.measures.length) {
        set({ cursor: { measureIndex: measureIndex + 1, slotIndex: 0 }, selection: null, ghostSectionPaste: null });
        return;
      }

      // Auto-append a fresh measure inheriting the active effective time signature!
      commitSongChange((draft) => {
        const last = draft.measures[draft.measures.length - 1];
        if (last && last.rightBarline === 'double') {
          last.rightBarline = 'single';
        }
        const activeTs = getEffectiveTimeSignature(
          draft.measures,
          draft.meta.timeSignature,
          draft.measures.length - 1,
        );
        draft.measures.push(createEmptyMeasure(activeTs, { rightBarline: 'double' }));
      });
      set({
        cursor: { measureIndex: song.measures.length, slotIndex: 0 },
        selection: null,
        ghostSectionPaste: null,
      });
    },

    advanceMeasure: (backwards = false) => {
      const state = get();
      const song = state.getActiveSong();
      const { measureIndex, slotIndex } = state.cursor;

      // Expand standalone 'n' shorthand when tabbing away
      const currRaw = song.measures[measureIndex]?.slots[slotIndex]?.rawText.trim();
      if (currRaw === 'n' || currRaw === 'N') {
        state.setSlotText(measureIndex, slotIndex, 'N.C.', false);
      }

      if (backwards) {
        const prev = Math.max(0, measureIndex - 1);
        set({ cursor: { measureIndex: prev, slotIndex: 0 }, selection: null, ghostSectionPaste: null });
        return;
      }

      if (measureIndex + 1 < song.measures.length) {
        set({
          cursor: { measureIndex: measureIndex + 1, slotIndex: 0 },
          selection: null,
          ghostSectionPaste: null,
        });
        return;
      }

      commitSongChange((draft) => {
        const last = draft.measures[draft.measures.length - 1];
        if (last && last.rightBarline === 'double') {
          last.rightBarline = 'single';
        }
        const activeTs = getEffectiveTimeSignature(
          draft.measures,
          draft.meta.timeSignature,
          draft.measures.length - 1,
        );
        draft.measures.push(createEmptyMeasure(activeTs, { rightBarline: 'double' }));
      });
      set({
        cursor: { measureIndex: song.measures.length, slotIndex: 0 },
        selection: null,
        ghostSectionPaste: null,
      });
    },

    setSlotText: (measureIndex, slotIndex, text, applyAutoCap = true) => {
      const song = get().getActiveSong();
      const formatted =
        applyAutoCap && song.meta.autoCapitalize ? autoCapitalizeChordInput(text) : text;

      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m || !m.slots[slotIndex]) return;
        m.repeatSymbol = undefined;
        m.slots[slotIndex].rawText = formatted;
      });
    },

    appendCharToCurrentSlot: (ch) => {
      const state = get();
      const song = state.getActiveSong();
      const { measureIndex, slotIndex } = state.cursor;
      const m = song.measures[measureIndex];
      if (!m || !m.slots[slotIndex]) return;

      const current = m.slots[slotIndex].rawText;
      // If cell had auto-expanded 'N.C.' from typing 'n' and user keeps typing a letter (e.g. "nota"),
      // revert 'N.C.' back to 'n' + ch so free-form text is NEVER blocked!
      const base = current === 'N.C.' && /^[a-zA-ZÀ-ÿ]$/.test(ch) ? 'n' : current;
      state.setSlotText(measureIndex, slotIndex, base + ch, true);
    },

    backspaceCurrentSlot: () => {
      const state = get();
      if (state.selection) {
        state.clearCurrentSlot();
        return;
      }
      const song = state.getActiveSong();
      const { measureIndex, slotIndex } = state.cursor;
      const m = song.measures[measureIndex];
      if (!m) return;

      if (m.repeatSymbol) {
        commitSongChange((draft) => {
          draft.measures[measureIndex].repeatSymbol = undefined;
        });
        return;
      }

      const curr = m.slots[slotIndex]?.rawText ?? '';
      if (curr.length > 0) {
        const nextText = curr === 'N.C.' ? '' : curr.slice(0, -1);
        state.setSlotText(measureIndex, slotIndex, nextText, false);
      } else {
        state.moveCursor('left', false);
      }
    },

    clearCurrentSlot: () => {
      const state = get();
      const { measureIndex, slotIndex } = state.cursor;
      const sel = state.selection;
      if (sel) {
        commitSongChange((draft) => {
          for (let i = sel.startMeasure; i <= sel.endMeasure; i++) {
            const m = draft.measures[i];
            if (!m) continue;
            m.repeatSymbol = undefined;
            m.slots.forEach((s) => {
              s.rawText = '';
              s.secondaryChord = undefined;
            });
          }
        });
        return;
      }
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        if (m.repeatSymbol) {
          m.repeatSymbol = undefined;
        } else if (m.slots[slotIndex]) {
          m.slots[slotIndex].rawText = '';
          m.slots[slotIndex].secondaryChord = undefined;
        }
      });
    },

    subdivideCurrentSlot: () => {
      const state = get();
      const song = state.getActiveSong();
      const { measureIndex, slotIndex } = state.cursor;
      const m = song.measures[measureIndex];
      if (!m) return;

      const effTs = getEffectiveTimeSignature(song.measures, song.meta.timeSignature, measureIndex);
      const maxAllowed = getAllowedSlotCountForMeasure(effTs, m.widthScale ?? 1.0);
      const maxPossible = getAllowedSlotCountForMeasure(effTs, 4.5);
      if (m.slots.length >= maxAllowed) {
        state.showToast(
          maxAllowed < maxPossible
            ? `Estique a barra do compasso para liberar subdivisões (atual: ${maxAllowed} · máx. ${maxPossible} acordes)`
            : `Limite de subdivisão atingido para ${effTs.beats}/${effTs.beatType} (máx. ${maxPossible} acordes/compasso)`,
        );
        return;
      }

      commitSongChange((draft) => {
        const dm = draft.measures[measureIndex];
        if (!dm || dm.slots.length >= maxAllowed) return;
        const curr = dm.slots[slotIndex];
        if (!curr) return;
        const nextBeat =
          slotIndex + 1 < dm.slots.length ? dm.slots[slotIndex + 1].beat : effTs.beats + 1;
        const midBeat = Number(((curr.beat + nextBeat) / 2).toFixed(2));
        const newSlot: BeatSlot = {
          id: genId('slot'),
          beat: midBeat,
          rawText: '',
        };
        dm.slots.splice(slotIndex + 1, 0, newSlot);
      });
      set({ cursor: { measureIndex, slotIndex: slotIndex + 1 }, selection: null });
    },

    applyQuickOneBarRepeat: () => {
      const state = get();
      const sel = state.selection;
      if (sel && sel.endMeasure > sel.startMeasure) {
        let filledCount = 0;
        commitSongChange((draft) => {
          const start = Math.max(0, sel.startMeasure);
          const end = Math.min(draft.measures.length - 1, sel.endMeasure);
          for (let i = start; i <= end; i++) {
            const m = draft.measures[i];
            if (!m) continue;
            const isSecondOfTwoBar = i > 0 && draft.measures[i - 1]?.repeatSymbol === 'two-bar';
            const isEmpty =
              !m.repeatSymbol &&
              !isSecondOfTwoBar &&
              m.slots.every((s) => s.rawText.trim().length === 0);
            if (isEmpty) {
              m.repeatSymbol = 'one-bar';
              filledCount += 1;
            }
          }
        });
        state.showToast(
          filledCount > 0
            ? `${filledCount} ${filledCount === 1 ? 'compasso vazio preenchido' : 'compassos vazios preenchidos'} com %`
            : 'Nenhum compasso vazio na seleção',
        );
        return;
      }

      const { measureIndex } = state.cursor;
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        m.repeatSymbol = 'one-bar';
        m.slots.forEach((s) => {
          s.rawText = '';
        });
      });
      state.advanceMeasure(false);
    },

    applyQuickTwoBarRepeat: () => {
      const state = get();
      const { measureIndex } = state.cursor;
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        m.repeatSymbol = 'two-bar';
        m.slots.forEach((s) => {
          s.rawText = '';
        });
        // Ensure a second measure exists for the 2-bar span and clear it
        if (measureIndex + 1 >= draft.measures.length) {
          draft.measures.push(createEmptyMeasure(draft.meta.timeSignature, { rightBarline: 'double' }));
        } else {
          draft.measures[measureIndex + 1].repeatSymbol = undefined;
          draft.measures[measureIndex + 1].slots.forEach((s) => {
            s.rawText = '';
          });
        }
      });
      // Advance 2 measures!
      const updated = get().getActiveSong();
      const target = measureIndex + 2;
      if (target >= updated.measures.length) {
        commitSongChange(
          (draft) => {
            draft.measures.push(
              createEmptyMeasure(draft.meta.timeSignature, { rightBarline: 'double' }),
            );
          },
          { pushUndo: false },
        );
      }
      set({ cursor: { measureIndex: target, slotIndex: 0 }, selection: null });
    },

    applyQuickNoChord: () => {
      const state = get();
      const { measureIndex, slotIndex } = state.cursor;
      state.setSlotText(measureIndex, slotIndex, 'N.C.', false);
    },

    toggleContextualRepeatBarline: () => {
      const state = get();
      const song = state.getActiveSong();
      const { measureIndex, slotIndex } = state.cursor;
      const m = song.measures[measureIndex];
      if (!m) return;

      const totalSlots = Math.max(1, m.slots.length);
      // Left half -> repeat-start ({:), Right half -> repeat-end (:})
      const isLeftSide =
        totalSlots === 1 ? m.leftBarline !== 'repeat-start' : slotIndex < totalSlots / 2;

      commitSongChange((draft) => {
        const target = draft.measures[measureIndex];
        if (!target) return;
        if (isLeftSide) {
          target.leftBarline = target.leftBarline === 'repeat-start' ? 'single' : 'repeat-start';
        } else {
          target.rightBarline = target.rightBarline === 'repeat-end' ? 'single' : 'repeat-end';
        }
      });
    },

    triggerSectionMarker: (label) => {
      const state = get();
      const { measureIndex } = state.cursor;
      const song = state.getActiveSong();
      const currSection = song.measures[measureIndex]?.section;

      // Repeating the same section button or Alt+Letter shortcut toggles the section marker OFF!
      if (currSection && currSection.toUpperCase() === label.toUpperCase()) {
        commitSongChange((draft) => {
          const m = draft.measures[measureIndex];
          if (!m) return;
          m.section = undefined;
          if (measureIndex > 0 && m.leftBarline === 'double') {
            m.leftBarline = 'single';
          }
          if (measureIndex > 0 && draft.measures[measureIndex - 1]?.lineBreakAfter === false) {
            draft.measures[measureIndex - 1].lineBreakAfter = undefined;
          }
        });
        set({ ghostSectionPaste: null });
        return;
      }

      const prevSlice = findPreviousSectionSlice(song.measures, label, measureIndex);

      commitSongChange(
        (draft) => {
          const m = draft.measures[measureIndex];
          if (!m) return;
          m.section = label;
          if (!m.leftBarline || m.leftBarline === 'single') {
            m.leftBarline = 'double';
          }
          // Inserting a fresh section marker restores its default automatic line break
          if (measureIndex > 0 && draft.measures[measureIndex - 1]?.lineBreakAfter === false) {
            draft.measures[measureIndex - 1].lineBreakAfter = undefined;
          }
        },
        { clearGhost: false },
      );

      if (prevSlice && prevSlice.length > 0) {
        set({
          ghostSectionPaste: {
            sectionLabel: label,
            targetMeasureIndex: measureIndex,
            sourceMeasures: prevSlice,
          },
        });
      } else {
        set({ ghostSectionPaste: null });
      }
    },

    acceptGhostSectionPaste: () => {
      const state = get();
      const ghost = state.ghostSectionPaste;
      if (!ghost) return;

      const { targetMeasureIndex, sourceMeasures, sectionLabel } = ghost;
      const cloned = cloneMeasuresFresh(sourceMeasures);
      cloned[0].section = sectionLabel;

      commitSongChange((draft) => {
        // Count consecutive empty measures starting at targetMeasureIndex so we overwrite clean blanks cleanly
        let emptyRun = 0;
        for (let i = targetMeasureIndex; i < draft.measures.length && emptyRun < cloned.length; i++) {
          const m = draft.measures[i];
          const isEmpty = !m.repeatSymbol && m.slots.every((s) => !s.rawText.trim());
          if (isEmpty) emptyRun++;
          else break;
        }
        const replaceCount = Math.max(1, emptyRun);
        draft.measures.splice(targetMeasureIndex, replaceCount, ...cloned);
      });

      const afterIdx = targetMeasureIndex + cloned.length;
      const updated = get().getActiveSong();
      if (afterIdx >= updated.measures.length) {
        commitSongChange(
          (draft) => {
            draft.measures.push(
              createEmptyMeasure(draft.meta.timeSignature, { rightBarline: 'double' }),
            );
          },
          { pushUndo: false },
        );
      }

      set({
        cursor: { measureIndex: afterIdx, slotIndex: 0 },
        ghostSectionPaste: null,
      });
      get().showToast(`Seção ${sectionLabel} colada (${cloned.length} compassos)!`);
    },

    dismissGhostSectionPaste: () => set({ ghostSectionPaste: null }),

    setMeasureLeftBarline: (measureIndex, barline) => {
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        m.leftBarline = m.leftBarline === barline ? 'single' : barline;
      });
    },

    setMeasureRightBarline: (measureIndex, barline) => {
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        const nextBarline = m.rightBarline === barline ? 'single' : barline;
        m.rightBarline = nextBarline;
        if (nextBarline !== 'repeat-end') {
          m.repeatCount = undefined;
        }
      });
    },

    setMeasureRepeatEnd: (measureIndex, repeatCount) => {
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        if (repeatCount === null) {
          m.rightBarline = 'single';
          m.repeatCount = undefined;
          m.annotations = m.annotations.filter((a) => !parseRepeatCountText(a.text));
          return;
        }
        const safeCount = Math.max(2, Math.min(99, Math.round(repeatCount)));
        m.rightBarline = 'repeat-end';
        m.repeatCount = safeCount;
        const existingIdx = m.annotations.findIndex((a) => parseRepeatCountText(a.text) !== null);
        const lastBeat = m.slots[m.slots.length - 1]?.beat ?? 1;
        if (existingIdx !== -1) {
          const parsed = parseRepeatCountText(m.annotations[existingIdx].text);
          const trailing = parsed?.trailing ?? '';
          m.annotations[existingIdx].text = `${safeCount}x${trailing}`;
        } else {
          m.annotations.push({
            id: genId('ann'),
            beat: lastBeat,
            text: `${safeCount}x`,
            position: 'above',
          });
        }
      });
    },

    setMeasureVolta: (measureIndex, volta) => {
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        if (volta === undefined) {
          m.volta = undefined;
          m.voltas = undefined;
          m.voltaLabel = undefined;
          return;
        }
        const current = getMeasureVoltas(m);
        const next: VoltaNum[] = current.includes(volta)
          ? current.filter((v) => v !== volta)
          : [...current, volta].sort((a, b) => a - b);
        if (next.length === 0) {
          m.volta = undefined;
          m.voltas = undefined;
          m.voltaLabel = undefined;
        } else if (next.length === 1) {
          m.volta = next[0];
          m.voltas = undefined;
          m.voltaLabel = undefined;
        } else {
          m.volta = next[0];
          m.voltas = next;
          m.voltaLabel = undefined;
        }
      });
    },

    toggleMeasureNavMarker: (measureIndex, marker) => {
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        const curr = m.navMarkers ?? [];
        if (curr.includes(marker)) {
          m.navMarkers = curr.filter((x) => x !== marker);
        } else {
          m.navMarkers = [...curr, marker];
        }
        if (m.navMarkers.length === 0) m.navMarkers = undefined;
      });
    },

    setMeasureNavJump: (measureIndex, marker, repeatCount = 1) => {
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        const withoutJumps = (m.navMarkers ?? []).filter(
          (x) => !NAV_JUMP_MARKERS.includes(x as (typeof NAV_JUMP_MARKERS)[number]),
        );
        const existingJumpAnnIdx = m.annotations.findIndex(
          (a) => parseNavJumpText(a.text) !== null,
        );
        if (marker === null) {
          m.navMarkers = withoutJumps.length > 0 ? withoutJumps : undefined;
          m.navRepeatCount = undefined;
          if (existingJumpAnnIdx !== -1) {
            m.annotations.splice(existingJumpAnnIdx, 1);
          }
        } else {
          const safeCount = Math.max(1, Math.min(99, Math.round(repeatCount)));
          m.navMarkers = [...withoutJumps, marker];
          m.navRepeatCount = safeCount > 1 ? safeCount : undefined;
          const formatted = formatNavJumpText(marker, safeCount);
          if (existingJumpAnnIdx !== -1) {
            const parsed = parseNavJumpText(m.annotations[existingJumpAnnIdx].text);
            const trailing = parsed?.trailing ?? '';
            m.annotations[existingJumpAnnIdx].text = `${formatted}${trailing}`;
          } else {
            const lastBeat = m.slots[m.slots.length - 1]?.beat ?? 1;
            m.annotations.push({
              id: genId('ann'),
              beat: lastBeat,
              text: formatted,
              position: m.navJumpPosition ?? 'above',
            });
          }
        }
      });
    },

    setMeasureNavJumpPosition: (measureIndex, position) => {
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        m.navJumpPosition = position === 'above' ? undefined : 'below';
        const jumpAnn = m.annotations.find((a) => parseNavJumpText(a.text) !== null);
        if (jumpAnn) {
          jumpAnn.position = position;
        }
      });
    },

    setSelectedNavJumpMeasure: (measureIndex) => set({ selectedNavJumpMeasure: measureIndex }),

    toggleSlotCue: (cue) => {
      const { measureIndex, slotIndex } = get().cursor;
      commitSongChange((draft) => {
        const s = draft.measures[measureIndex]?.slots[slotIndex];
        if (!s) return;
        s[cue] = !s[cue];
      });
    },

    setSlotBreakHit: (count) => {
      const { measureIndex, slotIndex } = get().cursor;
      commitSongChange((draft) => {
        const s = draft.measures[measureIndex]?.slots[slotIndex];
        if (!s) return;
        s.breakHit = s.breakHit === count ? undefined : count;
      });
    },

    setRowSpaceAbove: (level) => {
      const state = get();
      const song = state.getActiveSong();
      const targetIdx = state.cursor.measureIndex;

      // Identify ALL measures on the exact visual row containing the cursor!
      const scene = layoutSongScene(song);
      let rowMeasureIndices: number[] = [targetIdx];
      for (const page of scene.pages) {
        const box = page.measureBoxes.find((mb) => mb.measureIndex === targetIdx);
        if (box) {
          rowMeasureIndices = page.measureBoxes
            .filter((mb) => mb.systemIndex === box.systemIndex)
            .map((mb) => mb.measureIndex);
          break;
        }
      }

      const firstInRow = rowMeasureIndices[0] ?? targetIdx;
      const currentRowLevel = Math.max(
        0,
        ...rowMeasureIndices.map((idx) => song.measures[idx]?.spaceAbove ?? 0),
      );
      const nextLevel = currentRowLevel === level ? undefined : level;

      commitSongChange((draft) => {
        for (const idx of rowMeasureIndices) {
          if (draft.measures[idx]) {
            draft.measures[idx].spaceAbove = undefined;
          }
        }
        if (draft.measures[firstInRow]) {
          draft.measures[firstInRow].spaceAbove = nextLevel;
        }
      });
    },

    toggleLineBreakAfter: (measureIndex) => {
      commitSongChange((draft) => {
        const info = getMeasureLineBreakState(draft, measureIndex);
        const target = draft.measures[info.targetMeasureIndex];
        if (!target) return;

        if (info.sectionLabel) {
          // Section boundary: toggle between automatic break (undefined) and explicitly suppressed (false)
          target.lineBreakAfter = info.active ? false : undefined;
        } else {
          // Regular measure: toggle explicit manual line break after this measure
          target.lineBreakAfter = target.lineBreakAfter === true ? undefined : true;
        }
      });
    },

    togglePageBreakAfter: (measureIndex) => {
      commitSongChange((draft) => {
        const target = draft.measures[measureIndex];
        if (!target) return;
        target.pageBreakAfter = target.pageBreakAfter === true ? undefined : true;
      });
    },

    addAnnotation: (measureIndex, text, position = 'above') => {
      const clean = text.trim();
      if (!clean) return;
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        m.annotations.push({ id: genId('ann'), text: clean, position });
      });
    },

    removeAnnotation: (measureIndex, annotationId) => {
      commitSongChange((draft) => {
        const m = draft.measures[measureIndex];
        if (!m) return;
        m.annotations = m.annotations.filter((a) => a.id !== annotationId);
      });
    },

    copySelection: () => {
      const state = get();
      const song = state.getActiveSong();
      const start = state.selection?.startMeasure ?? state.cursor.measureIndex;
      const end = state.selection?.endMeasure ?? state.cursor.measureIndex;
      const slice = song.measures.slice(start, end + 1);
      set({ clipboard: cloneMeasuresFresh(slice) });
      state.showToast(
        slice.length === 1 ? '1 compasso copiado' : `${slice.length} compassos copiados`,
      );
    },

    pasteAtCursor: () => {
      const state = get();
      if (!state.clipboard || state.clipboard.length === 0) return;
      const targetIdx = state.cursor.measureIndex;
      const fresh = cloneMeasuresFresh(state.clipboard);
      commitSongChange((draft) => {
        draft.measures.splice(targetIdx, Math.min(fresh.length, draft.measures.length - targetIdx), ...fresh);
      });
      set({
        cursor: { measureIndex: Math.min(targetIdx + fresh.length, get().getActiveSong().measures.length - 1), slotIndex: 0 },
        selection: null,
      });
    },

    pasteInsertAfterSelection: () => {
      const state = get();
      if (!state.clipboard || state.clipboard.length === 0) return;
      const song = state.getActiveSong();
      const insertAfterIdx = state.selection?.endMeasure ?? state.cursor.measureIndex;
      const insertAt = Math.min(song.measures.length, Math.max(0, insertAfterIdx + 1));
      const fresh = cloneMeasuresFresh(state.clipboard);
      commitSongChange((draft) => {
        draft.measures.splice(insertAt, 0, ...fresh);
      });
      set({
        cursor: { measureIndex: insertAt, slotIndex: 0 },
        selection: { startMeasure: insertAt, endMeasure: insertAt + fresh.length - 1 },
      });
      state.showToast(
        fresh.length === 1
          ? `1 compasso inserido após c.${insertAfterIdx + 1}`
          : `${fresh.length} compassos inseridos após c.${insertAfterIdx + 1}`,
      );
    },

    duplicateSelection: () => {
      const state = get();
      const song = state.getActiveSong();
      const start = state.selection?.startMeasure ?? state.cursor.measureIndex;
      const end = state.selection?.endMeasure ?? state.cursor.measureIndex;
      const slice = cloneMeasuresFresh(song.measures.slice(start, end + 1));
      commitSongChange((draft) => {
        draft.measures.splice(end + 1, 0, ...slice);
      });
      set({
        cursor: { measureIndex: end + 1, slotIndex: 0 },
        selection: { startMeasure: end + 1, endMeasure: end + slice.length },
      });
      state.showToast(`${slice.length} compasso(s) duplicado(s)`);
    },

    insertMeasureAt: (index) => {
      commitSongChange((draft) => {
        const activeTs = getEffectiveTimeSignature(
          draft.measures,
          draft.meta.timeSignature,
          Math.max(0, index - 1),
        );
        draft.measures.splice(index, 0, createEmptyMeasure(activeTs));
      });
      set({ cursor: { measureIndex: index, slotIndex: 0 }, selection: null });
    },

    insertMeasureAfter: (index) => {
      const state = get();
      const targetIdx = index ?? state.cursor.measureIndex;
      let insertedIdx = 0;

      commitSongChange((draft) => {
        if (draft.measures.length === 0) {
          draft.measures.push(createEmptyMeasure(draft.meta.timeSignature));
          insertedIdx = 0;
          return;
        }
        const anchorIdx = Math.max(0, Math.min(draft.measures.length - 1, targetIdx));
        const anchorMeasure = draft.measures[anchorIdx];
        const activeTs = getEffectiveTimeSignature(
          draft.measures,
          draft.meta.timeSignature,
          anchorIdx,
        );
        const newMeasure = createEmptyMeasure(activeTs);

        // Transfer explicit lineBreakAfter / pageBreakAfter from the selected measure
        // to the newly added measure right after it so line & page boundaries stay intact.
        if (anchorMeasure && anchorMeasure.lineBreakAfter !== undefined) {
          newMeasure.lineBreakAfter = anchorMeasure.lineBreakAfter;
          delete anchorMeasure.lineBreakAfter;
        }
        if (anchorMeasure && anchorMeasure.pageBreakAfter !== undefined) {
          newMeasure.pageBreakAfter = anchorMeasure.pageBreakAfter;
          delete anchorMeasure.pageBreakAfter;
        }

        insertedIdx = anchorIdx + 1;
        draft.measures.splice(insertedIdx, 0, newMeasure);
      });

      set({ cursor: { measureIndex: insertedIdx, slotIndex: 0 }, selection: null });
    },

    deleteMeasureAt: (index) => {
      const song = get().getActiveSong();
      if (song.measures.length <= 1) return;
      commitSongChange((draft) => {
        draft.measures.splice(index, 1);
      });
      set({
        cursor: { measureIndex: Math.max(0, Math.min(index, song.measures.length - 2)), slotIndex: 0 },
        selection: null,
      });
    },

    deleteSelectedMeasures: () => {
      const state = get();
      const song = state.getActiveSong();
      if (song.measures.length === 0) return;
      const start = Math.max(0, state.selection?.startMeasure ?? state.cursor.measureIndex);
      const end = Math.min(song.measures.length - 1, state.selection?.endMeasure ?? state.cursor.measureIndex);
      const removeCount = Math.max(1, end - start + 1);

      commitSongChange((draft) => {
        if (removeCount >= draft.measures.length) {
          draft.measures = [
            createEmptyMeasure(draft.meta.timeSignature, {
              leftBarline: 'double',
              rightBarline: 'double',
            }),
          ];
        } else {
          draft.measures.splice(start, removeCount);
        }
      });

      const updatedLen = get().getActiveSong().measures.length;
      set({
        cursor: { measureIndex: Math.max(0, Math.min(start, updatedLen - 1)), slotIndex: 0 },
        selection: null,
      });
      state.showToast(
        removeCount === 1 ? '1 compasso removido' : `${removeCount} compassos removidos`,
      );
    },

    updateMeta: (patch) => {
      commitSongChange((draft) => {
        Object.assign(draft.meta, patch);
        // Apply genre template barsPerSystem if user selects a known genre and didn't override barsPerSystem explicitly
        if (patch.genre && patch.barsPerSystem === undefined && patch.timeSignature === undefined) {
          const tpl = getGenreTemplate(patch.genre);
          // Only suggest/update genre string; user explicitly controls compasso/bars
          void tpl;
        }
      });
    },

    changeTimeSignature: (ts) => {
      commitSongChange((draft) => {
        draft.meta.timeSignature = { ...ts };
        if (ts.beats === 2 && ts.beatType === 4) {
          draft.meta.barsPerSystem = 8;
        } else if (ts.beats === 4 && ts.beatType === 4 && draft.meta.barsPerSystem === 8) {
          draft.meta.barsPerSystem = 4;
        }
        // Adjust measure slot counts smoothly ONLY up to the first mid-song meter change
        for (let i = 0; i < draft.measures.length; i++) {
          const m = draft.measures[i];
          if (i === 0) m.timeSignature = undefined;
          if (i > 0 && m.timeSignature) break;
          const fresh = createSlotsForTimeSignature(ts);
          m.slots.forEach((oldSlot, idx) => {
            if (idx < fresh.length) {
              fresh[idx].rawText = oldSlot.rawText;
              fresh[idx].secondaryChord = oldSlot.secondaryChord;
              fresh[idx].fermata = oldSlot.fermata;
              fresh[idx].diamond = oldSlot.diamond;
              fresh[idx].breakHit = oldSlot.breakHit;
              fresh[idx].small = oldSlot.small;
            }
          });
          m.slots = fresh;
        }
      });
      set({ cursor: { measureIndex: get().cursor.measureIndex, slotIndex: 0 } });
    },

    setMeasureTimeSignature: (measureIndex, ts, endMeasureIndex) => {
      const sel = get().selection;
      const isRangeScoped = endMeasureIndex !== undefined || sel !== null;
      const rawStart =
        endMeasureIndex !== undefined
          ? Math.min(measureIndex, endMeasureIndex)
          : sel !== null
            ? Math.min(sel.startMeasure, sel.endMeasure)
            : measureIndex;
      const rawEnd =
        endMeasureIndex !== undefined
          ? Math.max(measureIndex, endMeasureIndex)
          : sel !== null
            ? Math.max(sel.startMeasure, sel.endMeasure)
            : measureIndex;

      const sameTs = (a: TimeSignature, b: TimeSignature) =>
        a.beats === b.beats && a.beatType === b.beatType;

      const adaptSlots = (cur: Measure, targetTs: TimeSignature) => {
        const fresh = createSlotsForTimeSignature(targetTs);
        cur.slots.forEach((oldSlot, idx) => {
          if (idx < fresh.length) {
            fresh[idx].rawText = oldSlot.rawText;
            fresh[idx].secondaryChord = oldSlot.secondaryChord;
            fresh[idx].fermata = oldSlot.fermata;
            fresh[idx].diamond = oldSlot.diamond;
            fresh[idx].breakHit = oldSlot.breakHit;
            fresh[idx].small = oldSlot.small;
          }
        });
        cur.slots = fresh;
      };

      // Unscoped change on measure 0 behaves as global song time signature change
      if (!isRangeScoped && rawStart <= 0) {
        if (ts) get().changeTimeSignature(ts);
        return;
      }

      let revertedTo: TimeSignature | null = null;
      let finalStart = rawStart;
      let finalEnd = rawEnd;

      commitSongChange((draft) => {
        if (draft.measures.length === 0) return;
        const clampedStart = Math.max(0, Math.min(rawStart, draft.measures.length - 1));
        const clampedEnd = Math.max(clampedStart, Math.min(rawEnd, draft.measures.length - 1));
        finalStart = clampedStart;
        finalEnd = clampedEnd;

        const startMeasure = draft.measures[clampedStart];
        if (!startMeasure) return;

        const prevTs =
          clampedStart > 0
            ? getEffectiveTimeSignature(draft.measures, draft.meta.timeSignature, clampedStart - 1)
            : draft.meta.timeSignature;

        if (!isRangeScoped) {
          const isSameAsPrev = ts !== undefined && sameTs(ts, prevTs);
          startMeasure.timeSignature = !ts || isSameAsPrev ? undefined : { ...ts };
          const effectiveTs = startMeasure.timeSignature ?? prevTs;

          // Adapt slot counts from measureIndex forward until the next mid-song meter change
          for (let i = clampedStart; i < draft.measures.length; i++) {
            const cur = draft.measures[i];
            if (i > clampedStart && cur.timeSignature) break;
            adaptSlots(cur, effectiveTs);
          }
          return;
        }

        // Range-scoped change (1 whole measure or multiple selected measures):
        // Apply meter ONLY across [clampedStart..clampedEnd], and automatically restore
        // the original/prevailing time signature on measure (clampedEnd + 1)!
        const afterIdx = clampedEnd + 1;
        const afterMeasure = draft.measures[afterIdx];
        const restoreTs: TimeSignature =
          afterMeasure?.timeSignature ?? (clampedStart > 0 ? prevTs : draft.meta.timeSignature);

        const isSameAsPrev = ts !== undefined && sameTs(ts, prevTs);
        startMeasure.timeSignature = !ts || isSameAsPrev ? undefined : { ...ts };

        // Clear any intermediate mid-song meter overrides inside the selected range
        for (let i = clampedStart + 1; i <= clampedEnd; i++) {
          draft.measures[i].timeSignature = undefined;
        }

        const rangeEffectiveTs = startMeasure.timeSignature ?? prevTs;
        for (let i = clampedStart; i <= clampedEnd; i++) {
          adaptSlots(draft.measures[i], rangeEffectiveTs);
        }

        if (afterMeasure) {
          if (sameTs(restoreTs, rangeEffectiveTs)) {
            afterMeasure.timeSignature = undefined;
          } else {
            afterMeasure.timeSignature = { ...restoreTs };
            revertedTo = { ...restoreTs };
          }
          // Ensure measures from afterIdx until the next explicit meter change match restoreTs
          for (let i = afterIdx; i < draft.measures.length; i++) {
            const cur = draft.measures[i];
            if (i > afterIdx && cur.timeSignature) break;
            adaptSlots(cur, restoreTs);
          }
        }
      });

      const updated = get().getActiveSong();
      const targetSlots = updated.measures[get().cursor.measureIndex]?.slots.length ?? 1;
      set((s) => ({
        cursor: {
          measureIndex: s.cursor.measureIndex,
          slotIndex: Math.min(s.cursor.slotIndex, Math.max(0, targetSlots - 1)),
        },
      }));

      if (isRangeScoped) {
        const rangeLabel =
          finalStart === finalEnd
            ? `Compasso ${finalStart + 1}`
            : `Compassos ${finalStart + 1}–${finalEnd + 1}`;
        if (ts) {
          const revertSuffix = revertedTo
            ? ` (volta para ${(revertedTo as TimeSignature).beats}/${(revertedTo as TimeSignature).beatType} no compasso ${finalEnd + 2})`
            : '';
          get().showToast(`${rangeLabel}: fórmula ${ts.beats}/${ts.beatType}${revertSuffix}`);
        } else {
          get().showToast(`Mudança de compasso removida (${rangeLabel.toLowerCase()})`);
        }
      } else if (ts) {
        get().showToast(`Compasso ${finalStart + 1}: fórmula alterada para ${ts.beats}/${ts.beatType}`);
      } else {
        get().showToast(`Mudança de compasso removida no compasso ${finalStart + 1}`);
      }
    },

    setSongWrittenKey: (newKey, mode) => {
      if (newKey === undefined) {
        commitSongChange(
          (draft) => {
            draft.meta.key = undefined;
          },
          { pushUndo: false, clearGhost: false },
        );
        get().showToast('Tonalidade definida como detecção automática');
        return;
      }
      const parsedTarget = parseKeyLabel(newKey);
      if (mode === 'nominal') {
        commitSongChange(
          (draft) => {
            draft.meta.key = parsedTarget.label;
          },
          { pushUndo: false, clearGhost: false },
        );
        get().showToast(`Tonalidade marcada como ${parsedTarget.label}`);
        return;
      }

      const active = get().getActiveSong();
      const current = getSongWrittenKey(active);
      const { semitones, preferFlat } = computeKeyTransposition(current.label, parsedTarget.label);
      commitSongChange((draft) => {
        if (semitones !== 0) {
          transposeMeasuresInPlace(
            draft.measures,
            0,
            draft.measures.length - 1,
            semitones,
            preferFlat,
            parsedTarget.label,
          );
        }
        draft.meta.key = parsedTarget.label;
      });
      get().showToast(`Cifra transposta para ${parsedTarget.label}`);
    },

    transpose: (semitones, preferFlat = false) => {
      const sel = get().selection;
      commitSongChange((draft) => {
        const start = sel ? sel.startMeasure : 0;
        const end = sel ? sel.endMeasure : draft.measures.length - 1;
        let nextSongKeyLabel: string | undefined;
        if (!sel && draft.meta.key) {
          const parsed = parseKeyLabel(draft.meta.key);
          const nextIdx = (((parsed.semitone + semitones) % 12) + 12) % 12;
          const table = parsed.isMinor ? MINOR_KEY_OPTIONS : KEY_OPTIONS;
          nextSongKeyLabel = (table[nextIdx] ?? table[0]).label;
          draft.meta.key = nextSongKeyLabel;
        }
        transposeMeasuresInPlace(
          draft.measures,
          start,
          end,
          semitones,
          preferFlat,
          nextSongKeyLabel,
        );
      });
      get().showToast(`Transposto ${semitones > 0 ? `+${semitones}` : semitones} semitom(s)`);
    },

    toggleEnharmonic: () => {
      const sel = get().selection;
      commitSongChange((draft) => {
        const start = sel ? sel.startMeasure : 0;
        const end = sel ? sel.endMeasure : draft.measures.length - 1;
        toggleEnharmonicMeasuresInPlace(draft.measures, start, end);
      });
      get().showToast('Enarmonia alternada (# ↔ ♭)');
    },

    applySuggestion: (suggestion) => {
      commitSongChange((draft) => {
        draft.measures = applyPatternSuggestion(draft.measures, suggestion);
      });
      const song = get().getActiveSong();
      set({
        cursor: {
          measureIndex: Math.min(get().cursor.measureIndex, Math.max(0, song.measures.length - 1)),
          slotIndex: 0,
        },
      });
      get().showToast(`Aplicado: ${suggestion.title}`);
    },

    dismissSuggestion: (id) => {
      const state = get();
      const current = state.songs.find((s) => s.id === state.activeSongId) ?? state.songs[0];
      if (!current) return;
      const matched = state.liveSuggestions.find((x) => x.id === id);
      const dismissKey = matched ? getSuggestionDismissKey(current.measures, matched) : id;
      const prevIds = current.dismissedSuggestionIds ?? [];
      const nextDismissed = prevIds.includes(dismissKey)
        ? prevIds
        : [...prevIds, dismissKey];
      const nextSong: SongDocument = {
        ...current,
        dismissedSuggestionIds: nextDismissed,
        updatedAt: Date.now(),
      };
      const nextSongs = state.songs.map((s) => (s.id === nextSong.id ? nextSong : s));
      set({
        songs: nextSongs,
        dismissedSuggestionIds: nextDismissed,
        liveSuggestions: state.liveSuggestions.filter(
          (x) => x.id !== id && getSuggestionDismissKey(current.measures, x) !== dismissKey,
        ),
      });
      void saveSongToDb(nextSong);
    },

    restoreDismissedSuggestions: () => {
      const state = get();
      const current = state.songs.find((s) => s.id === state.activeSongId) ?? state.songs[0];
      if (!current || !current.dismissedSuggestionIds?.length) return;
      const { dismissedSuggestionIds: _cleared, ...rest } = current;
      const nextSong: SongDocument = {
        ...rest,
        updatedAt: Date.now(),
      };
      const nextSongs = state.songs.map((s) => (s.id === nextSong.id ? nextSong : s));
      set({
        songs: nextSongs,
        dismissedSuggestionIds: [],
        liveSuggestions: analyzePatterns(nextSong.measures),
      });
      void saveSongToDb(nextSong);
      get().showToast('Sugestões ignoradas restauradas nesta cifra.');
    },

    runAutoCompact: (options) => {
      const before = get().getActiveSong().measures.length;
      commitSongChange((draft) => {
        draft.measures = autoCompactMeasures(draft.measures, options);
      });
      const after = get().getActiveSong().measures.length;
      set({
        cursor: { measureIndex: 0, slotIndex: 0 },
        patternModalOpen: false,
      });
      get().showToast(
        after < before
          ? `Cifra enxugada: ${before} → ${after} compassos!`
          : 'Símbolos de repetição aplicados!',
      );
    },

    expandChartToLinear: () => {
      commitSongChange((draft) => {
        draft.measures = materializeLinearMeasures(draft);
      });
      const count = get().getActiveSong().measures.length;
      set({
        linearView: false,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        inlineTextEdit: null,
        ghostSectionPaste: null,
      });
      get().showToast(
        `Visão linear aplicada (${count} compassos abertos — Ctrl+Z para desfazer)`,
      );
    },

    undo: () => {
      const state = get();
      if (state.undoStack.length === 0) return;
      const current = state.getActiveSong();
      const prevBase = state.undoStack[state.undoStack.length - 1];
      const dismissed =
        current.dismissedSuggestionIds && current.dismissedSuggestionIds.length > 0
          ? current.dismissedSuggestionIds
          : prevBase.dismissedSuggestionIds;
      const previous: SongDocument = {
        ...prevBase,
        ...(dismissed && dismissed.length > 0 ? { dismissedSuggestionIds: dismissed } : {}),
        updatedAt: Date.now(),
      };
      const nextSongs = state.songs.map((s) => (s.id === previous.id ? previous : s));
      set({
        songs: nextSongs,
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [cloneSong(current), ...state.redoStack.slice(0, 79)],
        dismissedSuggestionIds: previous.dismissedSuggestionIds ?? [],
        liveSuggestions: filterDismissedSuggestions(
          previous.measures,
          analyzePatterns(previous.measures),
          previous.dismissedSuggestionIds,
        ),
        ghostSectionPaste: null,
      });
      lastEditedSong = { id: previous.id, songRef: previous };
      void saveSongToDb(previous);
    },

    redo: () => {
      const state = get();
      if (state.redoStack.length === 0) return;
      const current = state.getActiveSong();
      const nextBase = state.redoStack[0];
      const dismissed =
        current.dismissedSuggestionIds && current.dismissedSuggestionIds.length > 0
          ? current.dismissedSuggestionIds
          : nextBase.dismissedSuggestionIds;
      const nextSnap: SongDocument = {
        ...nextBase,
        ...(dismissed && dismissed.length > 0 ? { dismissedSuggestionIds: dismissed } : {}),
        updatedAt: Date.now(),
      };
      const nextSongs = state.songs.map((s) => (s.id === nextSnap.id ? nextSnap : s));
      set({
        songs: nextSongs,
        redoStack: state.redoStack.slice(1),
        undoStack: [...state.undoStack, cloneSong(current)],
        dismissedSuggestionIds: nextSnap.dismissedSuggestionIds ?? [],
        liveSuggestions: filterDismissedSuggestions(
          nextSnap.measures,
          analyzePatterns(nextSnap.measures),
          nextSnap.dismissedSuggestionIds,
        ),
        ghostSectionPaste: null,
      });
      lastEditedSong = { id: nextSnap.id, songRef: nextSnap };
      void saveSongToDb(nextSnap);
    },

    setAudioConfig: (audio, autoMeta, targetSongId) => {
      const state = get();
      const songId = targetSongId ?? state.getActiveSong().id;
      const targetSong = state.songs.find((s) => s.id === songId);
      if (!targetSong) return;

      if (targetSong.audio?.sourceType === 'local' && (!audio || audio.sourceType !== 'local')) {
        void deleteAudioFileFromDb(songId);
        if (isNativeMacApp()) {
          void fetch(`/api/local-audio/file/${encodeURIComponent(songId)}`, {
            method: 'DELETE',
          }).catch(() => {});
        }
      }

      const existingSync = targetSong.audio?.syncMap;
      const nextMeta = { ...targetSong.meta };
      if (autoMeta?.title && (!nextMeta.title.trim() || nextMeta.title === 'Nova Música')) {
        nextMeta.title = autoMeta.title;
      }
      if (autoMeta?.artist && !nextMeta.composer.trim()) {
        nextMeta.composer = autoMeta.artist;
      }
      const updatedSong: SongDocument = {
        ...targetSong,
        meta: nextMeta,
        audio: audio ? { ...audio, syncMap: audio.syncMap ?? existingSync } : undefined,
        updatedAt: Date.now(),
      };

      set({
        songs: state.songs.map((s) => (s.id === songId ? updatedSong : s)),
      });
      lastEditedSong = { id: updatedSong.id, songRef: updatedSong };
      void saveSongToDb(updatedSong);
    },

    updateAudioRuntime: (patch) => {
      const curr = get().audioRuntime;
      let changed = false;
      for (const k of Object.keys(patch) as Array<keyof AudioRuntimeState>) {
        if (curr[k] !== patch[k]) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
      set({ audioRuntime: { ...curr, ...patch } });
    },

    setSyncMode: (mode) => {
      const prevMode = get().syncMode;
      let trimmedCount = 0;

      if (mode === 'active') {
        const current = get().getActiveSong();
        const needed = computeNeededAdditionalMeasures(
          current.measures,
          current.meta.timeSignature,
          current.audio?.syncMap,
        );
        if (needed > 0) {
          commitSongChange(
            (draft) => {
              ensureMeasuresForSyncMap(draft);
            },
            { pushUndo: false, clearGhost: false },
          );
        }
      } else if (mode === 'off' && prevMode === 'active') {
        const current = get().getActiveSong();
        if (songHasSyncPoints(current) && hasTrailingEmptyMeasures(current.measures)) {
          commitSongChange(
            (draft) => {
              trimmedCount = trimTrailingEmptyMeasures(draft);
            },
            { pushUndo: false, clearGhost: false },
          );
        }
      }

      const afterState = get();
      const afterSong = afterState.getActiveSong();
      const maxMeasureIdx = Math.max(0, afterSong.measures.length - 1);
      const clampedMeasureIdx = Math.min(afterState.cursor.measureIndex, maxMeasureIdx);
      const maxSlotIdx = Math.max(0, (afterSong.measures[clampedMeasureIdx]?.slots.length ?? 1) - 1);
      const clampedSlotIdx = Math.min(afterState.cursor.slotIndex, maxSlotIdx);

      set({
        syncMode: mode,
        editorMode: mode === 'recording' ? 'sync-tap' : 'chord',
        pickingAnchor: mode === 'recording' ? false : afterState.pickingAnchor,
        activeSyncPosition: mode === 'active' ? afterState.activeSyncPosition : null,
        syncCheckpoints: [],
        syncGhostEstimatedTotal: null,
        ...(trimmedCount > 0
          ? {
              cursor: { measureIndex: clampedMeasureIdx, slotIndex: clampedSlotIdx },
              selection: null,
            }
          : {}),
      });
      if (mode === 'active') {
        get().syncFollowTime(get().audioRuntime.currentTimeMs, true);
      }
    },

    setSyncTapMode: (mode) => {
      set({ syncTapMode: mode });
      commitSongChange(
        (draft) => {
          if (!draft.audio) return;
          if (!draft.audio.syncMap) {
            draft.audio.syncMap = createEmptySyncMap(mode);
          } else {
            draft.audio.syncMap.mode = mode;
          }
          ensureMeasuresForSyncMap(draft);
        },
        { pushUndo: false },
      );
    },

    setPickingAnchor: (picking) => {
      if (picking && get().syncMode === 'recording') {
        set({
          pickingAnchor: true,
          syncMode: 'off',
          editorMode: 'chord',
          syncCheckpoints: [],
          syncGhostEstimatedTotal: null,
          activeSyncPosition: null,
        });
        return;
      }
      set({ pickingAnchor: picking });
    },

    recordSyncTapNow: (timeMs) => {
      const tapMode = get().syncTapMode;
      commitSongChange(
        (draft) => {
          if (!draft.audio) {
            draft.audio = { sourceType: 'local', url: '' };
          }
          const map = draft.audio.syncMap ?? createEmptySyncMap(tapMode);
          draft.audio.syncMap = recordBeatTap(map, timeMs);
          ensureMeasuresForSyncMap(draft);
        },
        { pushUndo: false, clearGhost: false },
      );
    },

    recordSyncMeasureClick: (clickedMeasureIndex, rawTimeMs) => {
      const state = get();
      if (state.syncMode !== 'recording') return;
      const song = state.getActiveSong();
      const safeMeasureIdx = Math.max(0, Math.round(clickedMeasureIndex));
      const prevCheckpoints = state.syncCheckpoints;
      const prevLastUnrolled =
        prevCheckpoints.length > 0
          ? prevCheckpoints[prevCheckpoints.length - 1].unrolledIndex
          : -1;

      const unrolled = unrollForm(song.measures);
      let clickedUnrolledIndex: number;
      if (safeMeasureIdx >= song.measures.length) {
        clickedUnrolledIndex = unrolled.length + (safeMeasureIdx - song.measures.length);
      } else {
        const afterPrev = unrolled.findIndex(
          (u, idx) => idx > prevLastUnrolled && u.measureIndex === safeMeasureIdx,
        );
        if (afterPrev !== -1) {
          clickedUnrolledIndex = afterPrev;
        } else {
          const firstMatch = unrolled.findIndex((u) => u.measureIndex === safeMeasureIdx);
          clickedUnrolledIndex = firstMatch !== -1 ? firstMatch : safeMeasureIdx;
        }
      }

      const existingMap = song.audio?.syncMap;
      const latencyOffsetMs = existingMap?.latencyOffsetMs ?? 35;
      const res = interpolateBarCheckpoint(
        prevCheckpoints.map((cp) => ({
          unrolledIndex: cp.unrolledIndex,
          timeMs: cp.timeMs,
        })),
        clickedUnrolledIndex,
        rawTimeMs,
        latencyOffsetMs,
      );

      if (!res.ok) {
        get().showToast('Avance o áudio antes de marcar o próximo compasso.');
        return;
      }

      const prevRealMeasureCount = song.measures.length;
      const prevTimestampsMs = [...(existingMap?.timestampsMs ?? [])];
      const prevAnchorUnrolledIndex = existingMap?.anchorUnrolledIndex ?? 0;
      const prevMode = existingMap?.mode ?? state.syncTapMode;

      commitSongChange(
        (draft) => {
          if (!draft.audio) {
            draft.audio = { sourceType: 'local', url: '' };
          }
          // Materialize all ghost measures up through clickedMeasureIndex into real measures
          if (safeMeasureIdx >= draft.measures.length) {
            const toAdd = safeMeasureIdx - draft.measures.length + 1;
            const last = draft.measures[draft.measures.length - 1];
            if (last && last.rightBarline === 'double') {
              last.rightBarline = 'single';
            }
            const activeTs = getEffectiveTimeSignature(
              draft.measures,
              draft.meta.timeSignature,
              Math.max(0, draft.measures.length - 1),
            );
            for (let i = 0; i < toAdd; i++) {
              draft.measures.push(
                createEmptyMeasure(activeTs, {
                  leftBarline: 'single',
                  rightBarline: i === toAdd - 1 ? 'double' : 'single',
                }),
              );
            }
          }
          draft.audio.syncMap = res.nextMap;
          ensureMeasuresForSyncMap(draft);
        },
        { pushUndo: true, clearGhost: false },
      );

      // Update checkpoint stack cleanly (truncating any later checkpoints on punch-in)
      const keptMetaCheckpoints = res.wasPunchIn
        ? prevCheckpoints.filter((cp) => cp.unrolledIndex < clickedUnrolledIndex)
        : prevCheckpoints;
      const latestCp = res.nextCheckpoints[res.nextCheckpoints.length - 1];
      const nextCheckpoints: SyncMeasureCheckpoint[] = [
        ...keptMetaCheckpoints,
        {
          unrolledIndex: latestCp.unrolledIndex,
          measureIndex: safeMeasureIdx,
          timeMs: latestCp.timeMs,
          prevRealMeasureCount,
          prevTimestampsMs,
          prevAnchorUnrolledIndex,
          prevMode,
        },
      ];

      // After the first 2 checkpoints, estimate total song measures from audio duration!
      const updatedSong = get().getActiveSong();
      let nextEstimatedTotal = get().syncGhostEstimatedTotal;
      if (nextCheckpoints.length >= 2) {
        const fullPageCap = computeFullPageMeasureCapacity(updatedSong);
        const minTotal = Math.max(fullPageCap, updatedSong.measures.length);
        nextEstimatedTotal = estimateTotalMeasuresFromFirstTwoCheckpoints(
          nextCheckpoints[0],
          nextCheckpoints[1],
          get().audioRuntime.durationMs,
          minTotal,
        );
      } else {
        nextEstimatedTotal = null;
      }

      set({
        syncTapMode: 'per-bar',
        syncCheckpoints: nextCheckpoints,
        syncGhostEstimatedTotal: nextEstimatedTotal,
        cursor: { measureIndex: safeMeasureIdx, slotIndex: 0 },
      });

      const bpm = estimateBpm(res.nextMap, updatedSong.meta.timeSignature.beats);
      if (nextCheckpoints.length === 1) {
        get().showToast(
          `Compasso ${safeMeasureIdx + 1} marcado! Clique em outro compasso para preencher o intervalo.`,
        );
      } else {
        const estPart =
          nextCheckpoints.length === 2 && nextEstimatedTotal
            ? ` · ~${nextEstimatedTotal} comp. estimados`
            : '';
        get().showToast(
          `Compasso ${safeMeasureIdx + 1} marcado (+${res.addedBarsCount} comp.${
            bpm ? ` · ~${bpm} BPM` : ''
          }${estPart})`,
        );
      }
    },

    autoCompleteSyncPoints: () => {
      const state = get();
      const song = state.getActiveSong();
      const res = autoCompleteSyncMap(
        song.audio?.syncMap,
        state.audioRuntime.durationMs,
        song.meta.timeSignature.beats,
      );
      if (!res.ok) {
        if (res.reason === 'insufficient-points') {
          get().showToast('Marque pelo menos 2 pontos de sincronia antes de completar automaticamente.');
        } else if (res.reason === 'missing-duration') {
          get().showToast('Carregue o áudio primeiro para detectar a duração total da música.');
        } else if (res.reason === 'invalid-tempo') {
          get().showToast('Os pontos marcados estão muito próximos para calcular o andamento.');
        } else {
          get().showToast('Os pontos de sincronia já alcançam o final do áudio.');
        }
        return;
      }

      let addedMeasures = 0;
      commitSongChange(
        (draft) => {
          if (!draft.audio) {
            draft.audio = { sourceType: 'local', url: '' };
          }
          draft.audio.syncMap = res.nextMap;
          addedMeasures = ensureMeasuresForSyncMap(draft);
        },
        { pushUndo: true, clearGhost: false },
      );

      get().showToast(
        `+${res.addedCount} ponto${res.addedCount > 1 ? 's' : ''} completado${
          res.addedCount > 1 ? 's' : ''
        }${res.estimatedBpm ? ` (~${res.estimatedBpm} BPM)` : ''}${
          addedMeasures > 0 ? ` · +${addedMeasures} compassos` : ''
        }`,
      );
    },

    undoSyncTap: () => {
      const state = get();
      if (state.syncCheckpoints.length > 0) {
        const popped = state.syncCheckpoints[state.syncCheckpoints.length - 1];
        const remainingCps = state.syncCheckpoints.slice(0, -1);
        commitSongChange(
          (draft) => {
            if (draft.audio?.syncMap) {
              draft.audio.syncMap = {
                ...draft.audio.syncMap,
                mode: popped.prevMode,
                anchorUnrolledIndex: popped.prevAnchorUnrolledIndex,
                timestampsMs: [...popped.prevTimestampsMs],
              };
            }
            // Revert trailing empty measures that were materialized only by the undone click
            if (draft.measures.length > popped.prevRealMeasureCount) {
              const trailing = draft.measures.slice(popped.prevRealMeasureCount);
              const allEmpty = trailing.every(
                (m) =>
                  !m.section &&
                  !m.repeatSymbol &&
                  m.annotations.length === 0 &&
                  m.slots.every((s) => !s.rawText.trim()),
              );
              if (allEmpty) {
                draft.measures = draft.measures.slice(0, popped.prevRealMeasureCount);
                const last = draft.measures[draft.measures.length - 1];
                if (last && last.rightBarline === 'single') {
                  last.rightBarline = 'double';
                }
              }
            }
          },
          { pushUndo: false, clearGhost: false },
        );
        set({
          syncCheckpoints: remainingCps,
          syncGhostEstimatedTotal: remainingCps.length >= 2 ? state.syncGhostEstimatedTotal : null,
        });
        return;
      }

      commitSongChange(
        (draft) => {
          if (draft.audio?.syncMap) {
            draft.audio.syncMap = undoLastBeatTap(draft.audio.syncMap);
          }
        },
        { pushUndo: false, clearGhost: false },
      );
    },

    punchInSyncFrom: (timeMs) => {
      commitSongChange(
        (draft) => {
          if (draft.audio?.syncMap) {
            draft.audio.syncMap = preparePunchInSync(draft.audio.syncMap, timeMs);
          }
        },
        { pushUndo: false, clearGhost: false },
      );
    },

    clearSyncMap: () => {
      commitSongChange(
        (draft) => {
          if (draft.audio) {
            draft.audio.syncMap = createEmptySyncMap(get().syncTapMode);
          }
        },
        { pushUndo: false },
      );
      set({
        syncMode: 'off',
        activeSyncPosition: null,
        syncCheckpoints: [],
        syncGhostEstimatedTotal: null,
      });
      get().showToast('Marcações de sincronia limpas');
    },

    anchorSyncToMeasure: (measureIndex, beatNumber = 1) => {
      let addedCount = 0;
      commitSongChange(
        (draft) => {
          if (!draft.audio) draft.audio = { sourceType: 'local', url: '' };
          const map = draft.audio.syncMap ?? createEmptySyncMap(get().syncTapMode);
          const unrolledIdx = unrollForm(draft.measures).findIndex(
            (u) => u.measureIndex === measureIndex,
          );
          map.anchorUnrolledIndex = unrolledIdx >= 0 ? unrolledIdx : measureIndex;
          map.anchorBeat = beatNumber;
          draft.audio.syncMap = map;
          addedCount = ensureMeasuresForSyncMap(draft);
        },
        { pushUndo: false },
      );
      set({ pickingAnchor: false, syncMode: 'active', editorMode: 'chord' });
      get().syncFollowTime(get().audioRuntime.currentTimeMs, true);
      get().showToast(
        addedCount > 0
          ? `Sincronia ancorada no Compasso ${measureIndex + 1} (+${addedCount} compassos adicionados)!`
          : `Sincronia ancorada no Compasso ${measureIndex + 1}, Tempo ${beatNumber}!`,
      );
    },

    anchorSyncToUnrolledIndex: (unrolledIndex, beatNumber = 1) => {
      let addedCount = 0;
      commitSongChange(
        (draft) => {
          if (!draft.audio) draft.audio = { sourceType: 'local', url: '' };
          const map = draft.audio.syncMap ?? createEmptySyncMap(get().syncTapMode);
          map.anchorUnrolledIndex = Math.max(0, unrolledIndex);
          map.anchorBeat = beatNumber;
          draft.audio.syncMap = map;
          addedCount = ensureMeasuresForSyncMap(draft);
        },
        { pushUndo: false },
      );
      set({ pickingAnchor: false, syncMode: 'active', editorMode: 'chord' });
      get().syncFollowTime(get().audioRuntime.currentTimeMs, true);
      get().showToast(
        addedCount > 0
          ? `Sincronia ancorada no Compasso real ${unrolledIndex + 1} (+${addedCount} compassos adicionados)!`
          : `Sincronia ancorada no Compasso real ${unrolledIndex + 1}, Tempo ${beatNumber}!`,
      );
    },

    syncFollowTime: (timeMs, force = false) => {
      const state = get();
      if (state.syncMode !== 'active') return;
      const song = state.getActiveSong();
      const pos = getActiveSyncPosition(
        song.measures,
        song.meta.timeSignature,
        song.audio?.syncMap,
        timeMs,
      );
      const prev = state.activeSyncPosition;
      const positionChanged =
        pos?.measureIndex !== prev?.measureIndex ||
        pos?.slotIndex !== prev?.slotIndex ||
        pos?.tapIndex !== prev?.tapIndex;
      const subBeatChanged =
        !positionChanged &&
        pos !== null &&
        getActiveSubBeatSignature(song.measures, song.meta.timeSignature, pos) !==
          getActiveSubBeatSignature(song.measures, song.meta.timeSignature, prev);
      const cursorDrifted =
        pos !== null &&
        (force || state.audioRuntime.isPlaying) &&
        (state.cursor.measureIndex !== pos.measureIndex ||
          state.cursor.slotIndex !== pos.slotIndex);

      if (force || positionChanged || subBeatChanged || cursorDrifted) {
        if (pos) {
          // While playing (or forced on play/sync-enable), follow the green playhead with the cursor;
          // while paused, only update activeSyncPosition so manual beat clicks are never overridden!
          if ((force || state.audioRuntime.isPlaying) && (force || positionChanged || cursorDrifted)) {
            set({
              activeSyncPosition: pos,
              cursor: { measureIndex: pos.measureIndex, slotIndex: pos.slotIndex },
              selection: null,
            });
          } else {
            set({ activeSyncPosition: pos });
          }
        } else if (prev !== null) {
          set({ activeSyncPosition: null });
        }
      }
    },
  };
});
