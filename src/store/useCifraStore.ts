import { create } from 'zustand';
import { useSettingsStore } from './useSettingsStore';
import type {
  AudioLinkConfig,
  BeatSlot,
  ChordStyle,
  CursorPosition,
  LeftBarline,
  Measure,
  NavMarker,
  RhythmDuration,
  RightBarline,
  SelectionRange,
  Setlist,
  SongDocument,
  SongMeta,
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
  toggleEnharmonicChord,
  transposeChord,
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
  effectiveEventQuarterBeats,
  measureCapacityInQuarterBeats,
  slotToStartBeatOffset,
  startBeatOffsetToSlotIndex,
} from '../core/render/rhythmRenderer';
import {
  analyzePatterns,
  applyPatternSuggestion,
  autoCompactMeasures,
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
import { layoutSongScene } from '../core/render/layoutEngine';
import {
  computeNeededAdditionalMeasures,
  createEmptySyncMap,
  getActiveSyncPosition,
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
} from './db';
import { isNativeMacApp } from '../platform/tauriBridge';

export type EditorMode = 'chord' | 'text' | 'sync-tap' | 'metadata';
export type SyncStateMode = 'off' | 'recording' | 'active';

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

export interface RhythmEditState {
  measureIndex: number;
  rhythmId: string | null;
  position: 'above' | 'below';
  /** 0-based start offset in quarter-note beats inside the measure */
  startBeatOffset: number;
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

export interface AudioRuntimeState {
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
  stageTransposeSemitones: number;
  stagePreferFlat: boolean;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  commandPaletteOpen: boolean;
  patternModalOpen: boolean;
  inlineTextEdit: InlineTextEditState | null;
  secondaryChordEdit: SecondaryChordEditState | null;
  rhythmEdit: RhythmEditState | null;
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
  toastMessage: string | null;

  // Lifecycle
  initLibrary: () => Promise<void>;
  applySyncedLibrary: (setlists: Setlist[], songs: SongDocument[]) => void;
  getActiveSong: () => SongDocument;

  // Library actions
  selectSong: (songId: string, setlistId?: string | null) => void;
  setActiveSetlistId: (setlistId: string | null) => void;
  addSong: (setlistId?: string | null, title?: string, genre?: string) => void;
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
  addSongToSetlist: (setlistId: string, songId: string) => void;
  removeSongFromSetlist: (setlistId: string, songId: string) => void;
  reorderSongInSetlist: (setlistId: string, fromIndex: number, toIndex: number) => void;
  switchSetlistEntryVersion: (setlistId: string, currentSongId: string, targetSongId: string) => void;
  addSetlist: (name?: string) => void;
  renameSetlist: (setlistId: string, name: string) => void;
  toggleSetlistCollapse: (setlistId: string) => void;
  deleteSetlist: (setlistId: string) => void;
  setPlaylistEntryKey: (setlistId: string, songId: string, targetKey: string | undefined) => void;

  // UI toggles
  setEditorMode: (mode: EditorMode) => void;
  toggleFocusMode: () => void;
  toggleLinearView: () => void;
  setSheetZoom: (zoom: number) => void;
  adjustSheetZoom: (delta: number) => void;
  setStageTranspose: (semitones: number, preferFlat?: boolean) => void;
  stepActiveSongInSetlist: (delta: -1 | 1) => void;
  toggleSidebar: () => void;
  toggleInspector: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setPatternModalOpen: (open: boolean) => void;
  startInlineTextEdit: (measureIndex?: number, annotationId?: string) => void;
  updateInlineTextEdit: (patch: Partial<Pick<InlineTextEditState, 'text' | 'position'>>) => void;
  commitInlineTextEdit: () => void;
  cancelInlineTextEdit: () => void;
  startSecondaryChordEdit: (measureIndex?: number, slotIndex?: number) => void;
  updateSecondaryChordEdit: (text: string) => void;
  commitSecondaryChordEdit: (advanceToNextSlot?: boolean) => void;
  cancelSecondaryChordEdit: () => void;
  setSlotSecondaryChord: (measureIndex: number, slotIndex: number, text: string) => void;
  startRhythmEdit: (measureIndex?: number, rhythmId?: string, slotIndex?: number) => void;
  retargetRhythmEdit: (measureIndex: number, slotIndex?: number) => void;
  stepRhythmCell: (delta: -1 | 1) => void;
  setRhythmStartOffset: (offsetQ: number) => void;
  closeRhythmEdit: () => void;
  appendRhythmFigure: (duration: RhythmDuration) => void;
  toggleLastRhythmDot: () => void;
  toggleLastRhythmTie: () => void;
  toggleLastRhythmRest: () => void;
  backspaceRhythmEvent: () => void;
  setRhythmPosition: (position: 'above' | 'below') => void;
  deleteRhythmAnnotation: (measureIndex?: number, rhythmId?: string) => void;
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
  const commitSongChange = (
    updater: (draft: SongDocument) => void,
    options: { pushUndo?: boolean; clearGhost?: boolean; keepRhythmEdit?: boolean } = {},
  ) => {
    const { pushUndo = true, clearGhost = true, keepRhythmEdit = false } = options;
    const state = get();
    const current = state.songs.find((s) => s.id === state.activeSongId) ?? state.songs[0];
    if (!current) return;

    const prevSnapshot = pushUndo ? cloneSong(current) : null;
    const nextSong = cloneSong(current);
    updater(nextSong);
    nextSong.updatedAt = Date.now();

    const nextSongs = state.songs.map((s) => (s.id === nextSong.id ? nextSong : s));
    const suggestions = analyzePatterns(nextSong.measures).filter(
      (s) => !state.dismissedSuggestionIds.includes(s.id),
    );

    set({
      songs: nextSongs,
      liveSuggestions: suggestions,
      ghostSectionPaste: clearGhost ? null : state.ghostSectionPaste,
      rhythmEdit: keepRhythmEdit ? state.rhythmEdit : null,
      undoStack: prevSnapshot ? [...state.undoStack.slice(-79), prevSnapshot] : state.undoStack,
      redoStack: prevSnapshot ? [] : state.redoStack,
    });

    void saveSongToDb(nextSong);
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
    stageTransposeSemitones: 0,
    stagePreferFlat: false,
    sidebarOpen: true,
    inspectorOpen: true,
    commandPaletteOpen: false,
    patternModalOpen: false,
    inlineTextEdit: null,
    secondaryChordEdit: null,
    rhythmEdit: null,
    selectedNavJumpMeasure: null,
    ghostSectionPaste: null,
    pendingImportConflicts: null,

    liveSuggestions: analyzePatterns(initialDemo.songs[0].measures),
    dismissedSuggestionIds: [],

    undoStack: [],
    redoStack: [],

    audioRuntime: {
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
    toastMessage: null,

    initLibrary: async () => {
      try {
        const { setlists, songs } = await loadOrSeedLibrary();
        const normalizedSetlists = normalizeLibrarySetlists(setlists, songs);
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
          liveSuggestions: restoredSong ? analyzePatterns(restoredSong.measures) : [],
        });
      } catch {
        set({ initialized: true });
      }
    },

    applySyncedLibrary: (incomingSetlists, incomingSongs) => {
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
        liveSuggestions: analyzePatterns(nextActiveSong.measures),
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
      set({
        activeSongId: songId,
        activeSetlistId: nextSetlistId,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        ghostSectionPaste: null,
        inlineTextEdit: null,
        stageTransposeSemitones: stageOverride.semitones,
        stagePreferFlat: stageOverride.preferFlat,
        undoStack: [],
        redoStack: [],
        dismissedSuggestionIds: [],
        liveSuggestions: analyzePatterns(target.measures),
        syncMode: 'off',
        pickingAnchor: false,
        activeSyncPosition: null,
      });
    },

    addSong: (setlistId, title = 'Nova Música', genre = 'Samba') => {
      const state = get();
      const targetSetlistId =
        setlistId === undefined ? state.activeSetlistId : setlistId;
      const fallbackSlId = targetSetlistId ?? state.setlists[0]?.id ?? 'setlist_1';
      const song = createNewSong(fallbackSlId, state.songs.length, title, genre);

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

      set({
        songs: [...state.songs, song],
        setlists: nextSetlists,
        activeSongId: song.id,
        activeSetlistId: targetSetlistId ?? null,
        cursor: { measureIndex: 0, slotIndex: 0 },
        selection: null,
        ghostSectionPaste: null,
        inlineTextEdit: null,
        stageTransposeSemitones: 0,
        stagePreferFlat: false,
        undoStack: [],
        redoStack: [],
        liveSuggestions: [],
      });
      void saveSongToDb(song);
      if (updatedSl) void saveSetlistToDb(updatedSl);
      saveLastActiveSongId(song.id);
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
        liveSuggestions: analyzePatterns(normalized.measures),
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
          liveSuggestions: analyzePatterns(firstSong.measures),
        });

        void saveSetlistToDb(updatedTargetSetlist);
        for (const s of songsToAdd) void saveSongToDb(s);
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
        liveSuggestions: analyzePatterns(firstSong.measures),
      });

      for (const sl of newSetlists) void saveSetlistToDb(sl);
      for (const s of newSongs) void saveSongToDb(s);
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
        liveSuggestions: analyzePatterns(activeSong.measures),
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
        liveSuggestions: analyzePatterns(activeObj.measures),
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
              cursor: { measureIndex: 0, slotIndex: 0 },
              selection: null,
              liveSuggestions: analyzePatterns(targetSong.measures),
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

    addSetlist: (name) => {
      const state = get();
      const sl: Setlist = {
        id: genId('setlist'),
        name: name?.trim() || `Setlist ${state.setlists.length + 1}`,
        order: state.setlists.length,
        collapsed: false,
        updatedAt: Date.now(),
        entries: [],
      };
      set({ setlists: [...state.setlists, sl] });
      void saveSetlistToDb(sl);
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
    toggleFocusMode: () =>
      set((s) => {
        const entering = !s.focusMode;
        const activeSong = s.songs.find((song) => song.id === s.activeSongId) ?? s.songs[0];
        const stageOverride =
          entering && activeSong
            ? resolvePlaylistStageTranspose(activeSong, s.setlists, s.activeSetlistId)
            : { semitones: 0, preferFlat: false };
        return {
          focusMode: entering,
          inlineTextEdit: null,
          ghostSectionPaste: null,
          selection: null,
          stageTransposeSemitones: stageOverride.semitones,
          stagePreferFlat: stageOverride.preferFlat,
        };
      }),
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
      const pool = currentSl
        ? getSetlistEntries(currentSl, state.songs).map((e) => e.song)
        : state.songs;
      const effectivePool = pool.length > 0 ? pool : state.songs;
      const idx = effectivePool.findIndex((s) => s.id === active.id);
      if (idx === -1 || effectivePool.length <= 1) return;
      const nextIdx = (idx + delta + effectivePool.length) % effectivePool.length;
      state.selectSong(effectivePool[nextIdx].id, currentSl ? currentSl.id : null);
    },
    toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
    toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
    setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
    setPatternModalOpen: (open) => set({ patternModalOpen: open }),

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

    startRhythmEdit: (measureIndex, rhythmId, slotIndex) => {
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
            },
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
        },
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
        },
      });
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
        },
      });
    },

    closeRhythmEdit: () => set({ rhythmEdit: null }),

    appendRhythmFigure: (duration) => {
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
      const activeEdit = state.rhythmEdit ?? {
        measureIndex: state.cursor.measureIndex,
        rhythmId: null,
        position: 'above' as const,
        startBeatOffset: fallbackOffset,
      };
      let targetMeasureIdx = activeEdit.measureIndex;
      let resolvedId = activeEdit.rhythmId;
      let resolvedOffset = Math.max(0, activeEdit.startBeatOffset ?? 0);
      let resolvedSlotIdx = state.cursor.slotIndex;
      const pos = activeEdit.position;

      commitSongChange((draft) => {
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

        const ts = getEffectiveTimeSignature(draft.measures, draft.meta.timeSignature, targetMeasureIdx);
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
      }, { keepRhythmEdit: true });

      set({
        cursor: { measureIndex: targetMeasureIdx, slotIndex: resolvedSlotIdx },
        selection: null,
        rhythmEdit: {
          measureIndex: targetMeasureIdx,
          rhythmId: resolvedId,
          position: pos,
          startBeatOffset: resolvedOffset,
        },
      });
    },

    toggleLastRhythmDot: () => {
      const edit = get().rhythmEdit;
      if (!edit || !edit.rhythmId) return;
      commitSongChange((draft) => {
        const m = draft.measures[edit.measureIndex];
        const target = m?.rhythmAnnotations?.find((r) => r.id === edit.rhythmId);
        if (!target || target.events.length === 0) return;
        const last = target.events[target.events.length - 1];
        last.dotted = !last.dotted;
      }, { keepRhythmEdit: true });
    },

    toggleLastRhythmTie: () => {
      const edit = get().rhythmEdit;
      if (!edit || !edit.rhythmId) return;
      commitSongChange((draft) => {
        const m = draft.measures[edit.measureIndex];
        const target = m?.rhythmAnnotations?.find((r) => r.id === edit.rhythmId);
        if (!target || target.events.length === 0) return;
        const last = target.events[target.events.length - 1];
        if (last.isRest) return;
        last.tieToNext = !last.tieToNext;
      }, { keepRhythmEdit: true });
    },

    toggleLastRhythmRest: () => {
      const edit = get().rhythmEdit;
      if (!edit || !edit.rhythmId) return;
      commitSongChange((draft) => {
        const m = draft.measures[edit.measureIndex];
        const target = m?.rhythmAnnotations?.find((r) => r.id === edit.rhythmId);
        if (!target || target.events.length === 0) return;
        const last = target.events[target.events.length - 1];
        last.isRest = !last.isRest;
        if (last.isRest) {
          last.tieToNext = false;
        }
      }, { keepRhythmEdit: true });
    },

    backspaceRhythmEvent: () => {
      const edit = get().rhythmEdit;
      if (!edit) return;
      if (!edit.rhythmId) {
        // Step back into previous measure's rhythm if available
        if (edit.measureIndex > 0) {
          get().retargetRhythmEdit(edit.measureIndex - 1);
        }
        return;
      }
      let emptied = false;
      commitSongChange((draft) => {
        const m = draft.measures[edit.measureIndex];
        if (!m?.rhythmAnnotations) return;
        const target = m.rhythmAnnotations.find((r) => r.id === edit.rhythmId);
        if (!target) return;
        target.events.pop();
        if (target.events.length === 0) {
          m.rhythmAnnotations = m.rhythmAnnotations.filter((r) => r.id !== edit.rhythmId);
          emptied = true;
        }
      }, { keepRhythmEdit: true });
      if (emptied) {
        set({
          rhythmEdit: {
            measureIndex: edit.measureIndex,
            rhythmId: null,
            position: edit.position,
            startBeatOffset: edit.startBeatOffset,
          },
        });
      }
    },

    setRhythmPosition: (position) => {
      const edit = get().rhythmEdit;
      if (!edit) return;
      if (edit.rhythmId) {
        commitSongChange((draft) => {
          const m = draft.measures[edit.measureIndex];
          const target = m?.rhythmAnnotations?.find((r) => r.id === edit.rhythmId);
          if (target) {
            target.position = position;
          }
        }, { keepRhythmEdit: true });
      }
      set({ rhythmEdit: { ...edit, position } });
    },

    deleteRhythmAnnotation: (measureIndex, rhythmId) => {
      const edit = get().rhythmEdit;
      const mIdx = measureIndex ?? edit?.measureIndex;
      const targetId = rhythmId ?? edit?.rhythmId;
      if (mIdx === undefined || !targetId) return;
      commitSongChange((draft) => {
        const m = draft.measures[mIdx];
        if (!m?.rhythmAnnotations) return;
        m.rhythmAnnotations = m.rhythmAnnotations.filter((r) => r.id !== targetId);
      }, { keepRhythmEdit: true });
      if (edit && edit.measureIndex === mIdx && edit.rhythmId === targetId) {
        set({
          rhythmEdit: {
            measureIndex: mIdx,
            rhythmId: null,
            position: edit.position,
            startBeatOffset: edit.startBeatOffset,
          },
        });
      }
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
        });
      } else {
        set({
          cursor: { measureIndex: mIdx, slotIndex: sIdx },
          selection: null,
          ghostSectionPaste: null,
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
      } else if (dir === 'down') {
        const step = song.meta.barsPerSystem || 4;
        const target = Math.min(song.measures.length - 1, measureIndex + step);
        state.setCursor({ measureIndex: target, slotIndex: 0 }, extendSelection);
      } else if (dir === 'up') {
        const step = song.meta.barsPerSystem || 4;
        const target = Math.max(0, measureIndex - step);
        state.setCursor({ measureIndex: target, slotIndex: 0 }, extendSelection);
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

        // Transfer explicit lineBreakAfter (both manual break `true` and suppressed section break `false`)
        // from the selected measure to the newly added measure right after it so line boundaries stay intact.
        if (anchorMeasure && anchorMeasure.lineBreakAfter !== undefined) {
          newMeasure.lineBreakAfter = anchorMeasure.lineBreakAfter;
          delete anchorMeasure.lineBreakAfter;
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
          for (const m of draft.measures) {
            m.slots.forEach((s) => {
              if (s.rawText.trim()) {
                s.rawText = transposeChord(s.rawText, semitones, preferFlat);
              }
              if (s.secondaryChord?.trim()) {
                s.secondaryChord = transposeChord(s.secondaryChord, semitones, preferFlat);
              }
            });
          }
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
        for (let i = start; i <= end; i++) {
          const m = draft.measures[i];
          if (!m) continue;
          m.slots.forEach((s) => {
            if (s.rawText.trim()) {
              s.rawText = transposeChord(s.rawText, semitones, preferFlat);
            }
            if (s.secondaryChord?.trim()) {
              s.secondaryChord = transposeChord(s.secondaryChord, semitones, preferFlat);
            }
          });
        }
        if (!sel && draft.meta.key) {
          const parsed = parseKeyLabel(draft.meta.key);
          const nextIdx = (((parsed.semitone + semitones) % 12) + 12) % 12;
          const table = parsed.isMinor ? MINOR_KEY_OPTIONS : KEY_OPTIONS;
          draft.meta.key = (table[nextIdx] ?? table[0]).label;
        }
      });
      get().showToast(`Transposto ${semitones > 0 ? `+${semitones}` : semitones} semitom(s)`);
    },

    toggleEnharmonic: () => {
      const sel = get().selection;
      commitSongChange((draft) => {
        const start = sel ? sel.startMeasure : 0;
        const end = sel ? sel.endMeasure : draft.measures.length - 1;
        for (let i = start; i <= end; i++) {
          const m = draft.measures[i];
          if (!m) continue;
          m.slots.forEach((s) => {
            if (s.rawText.trim()) {
              s.rawText = toggleEnharmonicChord(s.rawText);
            }
            if (s.secondaryChord?.trim()) {
              s.secondaryChord = toggleEnharmonicChord(s.secondaryChord);
            }
          });
        }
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
      set((s) => ({
        dismissedSuggestionIds: [...s.dismissedSuggestionIds, id],
        liveSuggestions: s.liveSuggestions.filter((x) => x.id !== id),
      }));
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
      const previous = { ...state.undoStack[state.undoStack.length - 1], updatedAt: Date.now() };
      const current = state.getActiveSong();
      const nextSongs = state.songs.map((s) => (s.id === previous.id ? previous : s));
      set({
        songs: nextSongs,
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [cloneSong(current), ...state.redoStack.slice(0, 79)],
        liveSuggestions: analyzePatterns(previous.measures),
        ghostSectionPaste: null,
      });
      void saveSongToDb(previous);
    },

    redo: () => {
      const state = get();
      if (state.redoStack.length === 0) return;
      const nextSnap = { ...state.redoStack[0], updatedAt: Date.now() };
      const current = state.getActiveSong();
      const nextSongs = state.songs.map((s) => (s.id === nextSnap.id ? nextSnap : s));
      set({
        songs: nextSongs,
        redoStack: state.redoStack.slice(1),
        undoStack: [...state.undoStack, cloneSong(current)],
        liveSuggestions: analyzePatterns(nextSnap.measures),
        ghostSectionPaste: null,
      });
      void saveSongToDb(nextSnap);
    },

    setAudioConfig: (audio, autoMeta, targetSongId) => {
      const state = get();
      const songId = targetSongId ?? state.getActiveSong().id;
      const targetSong = state.songs.find((s) => s.id === songId);
      if (!targetSong) return;

      if (!audio || audio.sourceType !== 'local') {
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
      if (mode === 'active') {
        commitSongChange(
          (draft) => {
            ensureMeasuresForSyncMap(draft);
          },
          { pushUndo: false, clearGhost: false },
        );
      }
      set({
        syncMode: mode,
        editorMode: mode === 'recording' ? 'sync-tap' : 'chord',
        activeSyncPosition: mode === 'active' ? get().activeSyncPosition : null,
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

    setPickingAnchor: (picking) => set({ pickingAnchor: picking }),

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

    undoSyncTap: () => {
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
      set({ syncMode: 'off', activeSyncPosition: null });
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
      const cursorDrifted =
        pos !== null &&
        (force || state.audioRuntime.isPlaying) &&
        (state.cursor.measureIndex !== pos.measureIndex ||
          state.cursor.slotIndex !== pos.slotIndex);

      if (force || positionChanged || cursorDrifted) {
        if (pos) {
          // While playing (or forced on play/sync-enable), follow the green playhead with the cursor;
          // while paused, only update activeSyncPosition so manual beat clicks are never overridden!
          if (force || state.audioRuntime.isPlaying) {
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
