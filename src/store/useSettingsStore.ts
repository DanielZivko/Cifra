import { create } from 'zustand';
import type { FormHighlightGroup } from '../core/render/sceneTypes';

export type FormHighlightColor = 'yellow' | 'orange' | 'green' | 'blue';
export type StagePageLayout = 'all' | 'single' | 'line';
export type StageLineScrollMode = 'bpm' | 'adaptive';
export type StagePaperTheme = 'white' | 'warm' | 'dark';
export type { FormHighlightGroup };

export interface FormHighlightGroupFlags {
  repeats: boolean;
  nav: boolean;
  voltasAndCounts: boolean;
}

export const DEFAULT_FORM_HIGHLIGHT_GROUPS: FormHighlightGroupFlags = {
  repeats: true,
  nav: true,
  voltasAndCounts: true,
};

export type AllSongsSortBy = 'alpha' | 'bpm' | 'lastViewed' | 'lastEdited';
export type AllSongsAudioFilter = '' | 'has-audio' | 'synced' | 'no-audio';
export type SortDirection = 'asc' | 'desc';

export const SIDEBAR_DEFAULT_WIDTH = 240;
export const SIDEBAR_MIN_WIDTH = 190;
export const SIDEBAR_MAX_WIDTH = 480;

export const LOCAL_AUDIO_LIMIT_MIN_MB = 20;
export const LOCAL_AUDIO_LIMIT_MAX_MB = 2048; // 2 GB
export const DEFAULT_LOCAL_AUDIO_LIMIT_MB = 500;
export const LOCAL_AUDIO_LIMIT_STOPS_MB = [
  20, 30, 40, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1024, 1280, 1536, 1792, 2048,
] as const;

export function clampLocalAudioLimitMb(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_LOCAL_AUDIO_LIMIT_MB;
  return Math.max(LOCAL_AUDIO_LIMIT_MIN_MB, Math.min(LOCAL_AUDIO_LIMIT_MAX_MB, Math.round(raw)));
}

export function localAudioLimitMbToStopIndex(mb: number): number {
  const clamped = clampLocalAudioLimitMb(mb);
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < LOCAL_AUDIO_LIMIT_STOPS_MB.length; i += 1) {
    const dist = Math.abs(LOCAL_AUDIO_LIMIT_STOPS_MB[i] - clamped);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function formatAudioLimitMb(mb: number): string {
  const clamped = clampLocalAudioLimitMb(mb);
  if (clamped < 1024) return `${clamped} MB`;
  const gb = clamped / 1024;
  return `${Number.isInteger(gb) ? gb : gb.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')} GB`;
}

export function clampSidebarWidth(raw: number): number {
  if (!Number.isFinite(raw)) return SIDEBAR_DEFAULT_WIDTH;
  const maxByViewport =
    typeof window !== 'undefined' && window.innerWidth >= 768
      ? Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.floor(window.innerWidth * 0.45)))
      : SIDEBAR_MAX_WIDTH;
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(maxByViewport, Math.round(raw)));
}

export interface UserSettingsData {
  /** Master audio playback volume (0..1, persisted across Editor & Visualization modes) */
  audioVolume: number;
  /** Opt-in: sync local audio files and cached YouTube MP3s to Google Drive (default: false) */
  syncAudioWithDrive: boolean;
  /** Opt-in: auto-download Drive-backed MP3s when opening a chart instead of waiting for Play (default: false) */
  autoDownloadDriveAudio: boolean;
  /** Maximum local device storage reserved for audio files in MB (20 MB .. 2048 MB = 2 GB, default 500 MB) */
  localAudioLimitMb: number;
  /** Visualization Mode highlighter color for form symbols (null = off) */
  formHighlightColor: FormHighlightColor | null;
  /** Toggleable form-symbol groups for Visualization Mode highlighter */
  formHighlightGroups: FormHighlightGroupFlags;
  /** Visualization Mode page layout: all pages side-by-side (default), single page, or continuous horizontal line */
  stagePageLayout: StagePageLayout;
  /** In "Em linha" mode: true = unfold repeats/voltas/D.S. linearly; false = keep symbols & jump back smoothly */
  stageLineExpandRepeats: boolean;
  /** In "Em linha" mode: 'bpm' (fixed BPM) or 'adaptive' (calibrates from last 4 user drags) */
  stageLineScrollMode: StageLineScrollMode;
  /** In "Em linha" mode: strip zoom multiplier (0.6..2.2, default 1.0) */
  stageLineZoom: number;
  /** In "Em linha" mode: show visual count-in before starting auto-scroll */
  stageLineCountIn: boolean;
  /** In "Em linha" mode: number of bars for visual count-in (1..4, default 1) */
  stageLineCountInBars: 1 | 2 | 3 | 4;
  /** In "Em linha" mode: show discreet upward guide arrow below chart at ~25% */
  stageLineShowGuide: boolean;
  /** Visual-only paper theme in Visualization / Stage Mode ('white' | 'warm' | 'dark') — never affects PDF export */
  stagePaperTheme: StagePaperTheme;
  /** Resizable desktop left sidebar width in px (persisted across Editor & Visualization modes) */
  sidebarWidth: number;
  /** Remembered active Sidebar tab ('setlists' | 'all') across close/reopen & sessions */
  sidebarTab: 'setlists' | 'all';
  /** Remembered expanded state of Archived setlists section */
  sidebarArchivedOpen: boolean;
  /** Remembered expanded state of Extra filters panel in "Todas as músicas" */
  sidebarExtraFiltersOpen: boolean;
  /** Remembered "Só na setlist ativa" filter toggle in Setlists tab */
  sidebarSearchActiveSetlistOnly: boolean;
  /** Remembered scroll position (px) of the Setlists list */
  sidebarSetlistsScrollTop: number;
  /** Remembered scroll position (px) of the "Todas as músicas" list */
  sidebarAllSongsScrollTop: number;
  /** "Todas as músicas" filter by artist/composer ('' = all, '__none__' = sem artista) */
  allSongsFilterArtist: string;
  /** "Todas as músicas" filter by genre/style ('' = all, '__none__' = sem estilo) */
  allSongsFilterGenre: string;
  /** "Todas as músicas" filter by written key label ('' = all) */
  allSongsFilterKey: string;
  /** "Todas as músicas" filter by audio / beat-sync availability */
  allSongsFilterAudio: AllSongsAudioFilter;
  /** "Todas as músicas" filter to show only songs not belonging to any setlist */
  allSongsFilterOrphan: boolean;
  /** "Todas as músicas" filter to show only songs with multiple versions */
  allSongsFilterMultiVersion: boolean;
  /** "Todas as músicas" sort criterion */
  allSongsSortBy: AllSongsSortBy;
  /** "Todas as músicas" sort direction */
  allSongsSortDir: SortDirection;
}

const SETTINGS_STORAGE_KEY = 'cifra_user_settings_v1';
const LAST_VIEWED_STORAGE_KEY = 'cifra_song_last_viewed_v1';

export const DEFAULT_USER_SETTINGS: UserSettingsData = {
  audioVolume: 1.0,
  syncAudioWithDrive: false,
  autoDownloadDriveAudio: false,
  localAudioLimitMb: DEFAULT_LOCAL_AUDIO_LIMIT_MB,
  formHighlightColor: null,
  formHighlightGroups: { ...DEFAULT_FORM_HIGHLIGHT_GROUPS },
  stagePageLayout: 'all',
  stageLineExpandRepeats: false,
  stageLineScrollMode: 'bpm',
  stageLineZoom: 1.0,
  stageLineCountIn: false,
  stageLineCountInBars: 1,
  stageLineShowGuide: true,
  stagePaperTheme: 'white',
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  sidebarTab: 'setlists',
  sidebarArchivedOpen: false,
  sidebarExtraFiltersOpen: false,
  sidebarSearchActiveSetlistOnly: false,
  sidebarSetlistsScrollTop: 0,
  sidebarAllSongsScrollTop: 0,
  allSongsFilterArtist: '',
  allSongsFilterGenre: '',
  allSongsFilterKey: '',
  allSongsFilterAudio: '',
  allSongsFilterOrphan: false,
  allSongsFilterMultiVersion: false,
  allSongsSortBy: 'alpha',
  allSongsSortDir: 'asc',
};

/**
 * Smart default Visualization Mode page layout:
 * - On narrow portrait smartphones (< 640px), defaults to 'single' (1 readable page at a time).
 * - On tablets and desktop (>= 640px), defaults to 'all' (all pages side by side).
 */
export function getDefaultStagePageLayout(viewportWidth?: number): StagePageLayout {
  const w =
    typeof viewportWidth === 'number'
      ? viewportWidth
      : typeof window !== 'undefined'
        ? window.innerWidth
        : 1024;
  return w > 0 && w < 640 ? 'single' : 'all';
}

function loadPersistedSettings(): UserSettingsData {
  const defaultLayout = getDefaultStagePageLayout();
  try {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_USER_SETTINGS, stagePageLayout: defaultLayout };
    }
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_USER_SETTINGS, stagePageLayout: defaultLayout };
    }
    const parsed = JSON.parse(raw) as Partial<UserSettingsData>;
    const validColors: Array<FormHighlightColor | null> = ['yellow', 'orange', 'green', 'blue', null];
    const validSorts: AllSongsSortBy[] = ['alpha', 'bpm', 'lastViewed', 'lastEdited'];
    const validAudioFilters: AllSongsAudioFilter[] = ['', 'has-audio', 'synced', 'no-audio'];
    const parsedGroups = parsed.formHighlightGroups;
    const validLayouts: StagePageLayout[] = ['all', 'single', 'line'];
    const validPaperThemes: StagePaperTheme[] = ['white', 'warm', 'dark'];
    return {
      audioVolume:
        typeof parsed.audioVolume === 'number' && Number.isFinite(parsed.audioVolume)
          ? Math.max(0, Math.min(1, Math.round(parsed.audioVolume * 100) / 100))
          : 1.0,
      syncAudioWithDrive: Boolean(parsed.syncAudioWithDrive),
      autoDownloadDriveAudio: Boolean(parsed.autoDownloadDriveAudio),
      localAudioLimitMb:
        typeof parsed.localAudioLimitMb === 'number'
          ? clampLocalAudioLimitMb(parsed.localAudioLimitMb)
          : DEFAULT_LOCAL_AUDIO_LIMIT_MB,
      formHighlightColor: validColors.includes(parsed.formHighlightColor ?? null)
        ? (parsed.formHighlightColor ?? null)
        : null,
      formHighlightGroups: {
        repeats:
          typeof parsedGroups?.repeats === 'boolean' ? parsedGroups.repeats : true,
        nav: typeof parsedGroups?.nav === 'boolean' ? parsedGroups.nav : true,
        voltasAndCounts:
          typeof parsedGroups?.voltasAndCounts === 'boolean'
            ? parsedGroups.voltasAndCounts
            : true,
      },
      stagePageLayout:
        parsed.stagePageLayout && validLayouts.includes(parsed.stagePageLayout)
          ? parsed.stagePageLayout
          : defaultLayout,
      stageLineExpandRepeats: Boolean(parsed.stageLineExpandRepeats),
      stageLineScrollMode: parsed.stageLineScrollMode === 'adaptive' ? 'adaptive' : 'bpm',
      stageLineZoom:
        typeof parsed.stageLineZoom === 'number' && Number.isFinite(parsed.stageLineZoom)
          ? Math.max(0.6, Math.min(2.2, Math.round(parsed.stageLineZoom * 100) / 100))
          : 1.0,
      stageLineCountIn: Boolean(parsed.stageLineCountIn),
      stageLineCountInBars:
        typeof parsed.stageLineCountInBars === 'number' && Number.isFinite(parsed.stageLineCountInBars)
          ? (Math.max(1, Math.min(4, Math.round(parsed.stageLineCountInBars))) as 1 | 2 | 3 | 4)
          : 1,
      stageLineShowGuide:
        typeof parsed.stageLineShowGuide === 'boolean' ? parsed.stageLineShowGuide : true,
      stagePaperTheme:
        parsed.stagePaperTheme && validPaperThemes.includes(parsed.stagePaperTheme)
          ? parsed.stagePaperTheme
          : 'white',
      sidebarWidth:
        typeof parsed.sidebarWidth === 'number'
          ? clampSidebarWidth(parsed.sidebarWidth)
          : SIDEBAR_DEFAULT_WIDTH,
      sidebarTab: parsed.sidebarTab === 'all' ? 'all' : 'setlists',
      sidebarArchivedOpen: Boolean(parsed.sidebarArchivedOpen),
      sidebarExtraFiltersOpen: Boolean(parsed.sidebarExtraFiltersOpen),
      sidebarSearchActiveSetlistOnly: Boolean(parsed.sidebarSearchActiveSetlistOnly),
      sidebarSetlistsScrollTop:
        typeof parsed.sidebarSetlistsScrollTop === 'number' &&
        Number.isFinite(parsed.sidebarSetlistsScrollTop) &&
        parsed.sidebarSetlistsScrollTop >= 0
          ? Math.round(parsed.sidebarSetlistsScrollTop)
          : 0,
      sidebarAllSongsScrollTop:
        typeof parsed.sidebarAllSongsScrollTop === 'number' &&
        Number.isFinite(parsed.sidebarAllSongsScrollTop) &&
        parsed.sidebarAllSongsScrollTop >= 0
          ? Math.round(parsed.sidebarAllSongsScrollTop)
          : 0,
      allSongsFilterArtist:
        typeof parsed.allSongsFilterArtist === 'string' ? parsed.allSongsFilterArtist : '',
      allSongsFilterGenre:
        typeof parsed.allSongsFilterGenre === 'string' ? parsed.allSongsFilterGenre : '',
      allSongsFilterKey:
        typeof parsed.allSongsFilterKey === 'string' ? parsed.allSongsFilterKey : '',
      allSongsFilterAudio:
        parsed.allSongsFilterAudio && validAudioFilters.includes(parsed.allSongsFilterAudio)
          ? parsed.allSongsFilterAudio
          : '',
      allSongsFilterOrphan: Boolean(parsed.allSongsFilterOrphan),
      allSongsFilterMultiVersion: Boolean(parsed.allSongsFilterMultiVersion),
      allSongsSortBy:
        parsed.allSongsSortBy && validSorts.includes(parsed.allSongsSortBy)
          ? parsed.allSongsSortBy
          : 'alpha',
      allSongsSortDir: parsed.allSongsSortDir === 'desc' ? 'desc' : 'asc',
    };
  } catch {
    return { ...DEFAULT_USER_SETTINGS };
  }
}

function persistSettings(data: UserSettingsData): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

function loadLastViewedMap(): Record<string, number> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(LAST_VIEWED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function persistLastViewedMap(map: Record<string, number>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LAST_VIEWED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

interface SettingsStoreState extends UserSettingsData {
  settingsModalOpen: boolean;
  /** Local-only map of songId -> last viewed epoch ms (never mutates SongDocument or triggers sync) */
  lastViewedBySongId: Record<string, number>;
  /** Session-retained Sidebar queries & progressive pagination limits across unmount/remount */
  sidebarAllQuery: string;
  sidebarSetlistQuery: string;
  sidebarSetlistVisibleCounts: Record<string, number>;
  sidebarAllVisibleGroupCount: number;

  setSettingsModalOpen: (open: boolean) => void;
  setAudioVolume: (volume: number) => void;
  setSyncAudioWithDrive: (enabled: boolean) => void;
  setAutoDownloadDriveAudio: (enabled: boolean) => void;
  setLocalAudioLimitMb: (mb: number) => void;
  setFormHighlightColor: (color: FormHighlightColor | null) => void;
  toggleFormHighlightGroup: (group: FormHighlightGroup) => void;
  setStagePageLayout: (layout: StagePageLayout) => void;
  toggleStagePageLayout: () => void;
  setStageLineExpandRepeats: (expand: boolean) => void;
  setStageLineScrollMode: (mode: StageLineScrollMode) => void;
  setStageLineZoom: (zoom: number) => void;
  adjustStageLineZoom: (delta: number) => void;
  resetStageLineZoom: () => void;
  setStageLineCountIn: (enabled: boolean) => void;
  setStageLineCountInBars: (bars: number) => void;
  setStageLineShowGuide: (show: boolean) => void;
  setStagePaperTheme: (theme: StagePaperTheme) => void;
  setSidebarWidth: (width: number) => void;
  setSidebarTab: (tab: 'setlists' | 'all') => void;
  setSidebarArchivedOpen: (open: boolean) => void;
  setSidebarExtraFiltersOpen: (open: boolean) => void;
  setSidebarSearchActiveSetlistOnly: (only: boolean) => void;
  setSidebarScrollTop: (pane: 'setlists' | 'all', scrollTop: number, persistNow?: boolean) => void;
  setSidebarAllQuery: (query: string) => void;
  setSidebarSetlistQuery: (query: string) => void;
  setSidebarSetlistVisibleCounts: (
    updater:
      | Record<string, number>
      | ((prev: Record<string, number>) => Record<string, number>),
  ) => void;
  setSidebarAllVisibleGroupCount: (updater: number | ((prev: number) => number)) => void;
  setAllSongsFilterArtist: (artist: string) => void;
  setAllSongsFilterGenre: (genre: string) => void;
  setAllSongsFilterKey: (key: string) => void;
  setAllSongsFilterAudio: (audio: AllSongsAudioFilter) => void;
  setAllSongsFilterOrphan: (orphan: boolean) => void;
  setAllSongsFilterMultiVersion: (multiVersion: boolean) => void;
  setAllSongsSortBy: (sortBy: AllSongsSortBy) => void;
  setAllSongsSortDir: (dir: SortDirection) => void;
  toggleAllSongsSortDir: () => void;
  resetAllSongsFilters: () => void;
  recordSongViewed: (songId: string, now?: number) => void;
  resetSettingsForTests: () => void;
}

const initialSettings = loadPersistedSettings();

function extractData(s: SettingsStoreState): UserSettingsData {
  return {
    audioVolume: s.audioVolume,
    syncAudioWithDrive: s.syncAudioWithDrive,
    autoDownloadDriveAudio: s.autoDownloadDriveAudio,
    localAudioLimitMb: s.localAudioLimitMb,
    formHighlightColor: s.formHighlightColor,
    formHighlightGroups: s.formHighlightGroups,
    stagePageLayout: s.stagePageLayout,
    stageLineExpandRepeats: s.stageLineExpandRepeats,
    stageLineScrollMode: s.stageLineScrollMode,
    stageLineZoom: s.stageLineZoom,
    stageLineCountIn: s.stageLineCountIn,
    stageLineCountInBars: s.stageLineCountInBars,
    stageLineShowGuide: s.stageLineShowGuide,
    stagePaperTheme: s.stagePaperTheme,
    sidebarWidth: s.sidebarWidth,
    sidebarTab: s.sidebarTab,
    sidebarArchivedOpen: s.sidebarArchivedOpen,
    sidebarExtraFiltersOpen: s.sidebarExtraFiltersOpen,
    sidebarSearchActiveSetlistOnly: s.sidebarSearchActiveSetlistOnly,
    sidebarSetlistsScrollTop: s.sidebarSetlistsScrollTop,
    sidebarAllSongsScrollTop: s.sidebarAllSongsScrollTop,
    allSongsFilterArtist: s.allSongsFilterArtist,
    allSongsFilterGenre: s.allSongsFilterGenre,
    allSongsFilterKey: s.allSongsFilterKey,
    allSongsFilterAudio: s.allSongsFilterAudio,
    allSongsFilterOrphan: s.allSongsFilterOrphan,
    allSongsFilterMultiVersion: s.allSongsFilterMultiVersion,
    allSongsSortBy: s.allSongsSortBy,
    allSongsSortDir: s.allSongsSortDir,
  };
}

let scrollPersistTimer: ReturnType<typeof setTimeout> | null = null;

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  ...initialSettings,
  settingsModalOpen: false,
  lastViewedBySongId: loadLastViewedMap(),
  sidebarAllQuery: '',
  sidebarSetlistQuery: '',
  sidebarSetlistVisibleCounts: {},
  sidebarAllVisibleGroupCount: 80,

  setSettingsModalOpen: (open) => set({ settingsModalOpen: open }),

  setAudioVolume: (volume) => {
    const clamped = Math.max(0, Math.min(1, Math.round((Number.isFinite(volume) ? volume : 1) * 100) / 100));
    if (clamped === get().audioVolume) return;
    set({ audioVolume: clamped });
    persistSettings(extractData(get()));
  },

  setSyncAudioWithDrive: (enabled) => {
    set({ syncAudioWithDrive: enabled });
    persistSettings(extractData(get()));
  },

  setAutoDownloadDriveAudio: (enabled) => {
    set({ autoDownloadDriveAudio: enabled });
    persistSettings(extractData(get()));
  },

  setLocalAudioLimitMb: (mb) => {
    const clamped = clampLocalAudioLimitMb(mb);
    if (clamped === get().localAudioLimitMb) return;
    set({ localAudioLimitMb: clamped });
    persistSettings(extractData(get()));
  },

  setFormHighlightColor: (color) => {
    set({ formHighlightColor: color });
    persistSettings(extractData(get()));
  },

  toggleFormHighlightGroup: (group) => {
    const prev = get().formHighlightGroups;
    set({
      formHighlightGroups: {
        ...prev,
        [group]: !prev[group],
      },
    });
    persistSettings(extractData(get()));
  },

  setStagePageLayout: (layout) => {
    if (layout === get().stagePageLayout) return;
    set({ stagePageLayout: layout });
    persistSettings(extractData(get()));
  },

  toggleStagePageLayout: () => {
    const next: StagePageLayout = get().stagePageLayout === 'single' ? 'all' : 'single';
    set({ stagePageLayout: next });
    persistSettings(extractData(get()));
  },

  setStageLineExpandRepeats: (expand) => {
    if (expand === get().stageLineExpandRepeats) return;
    set({ stageLineExpandRepeats: expand });
    persistSettings(extractData(get()));
  },

  setStageLineScrollMode: (mode) => {
    if (mode === get().stageLineScrollMode) return;
    set({ stageLineScrollMode: mode });
    persistSettings(extractData(get()));
  },

  setStageLineZoom: (zoom) => {
    const clamped = Math.max(0.6, Math.min(2.2, Math.round(zoom * 100) / 100));
    if (clamped === get().stageLineZoom) return;
    set({ stageLineZoom: clamped });
    persistSettings(extractData(get()));
  },

  adjustStageLineZoom: (delta) => {
    const next = get().stageLineZoom + delta;
    const clamped = Math.max(0.6, Math.min(2.2, Math.round(next * 100) / 100));
    if (clamped === get().stageLineZoom) return;
    set({ stageLineZoom: clamped });
    persistSettings(extractData(get()));
  },

  resetStageLineZoom: () => {
    if (get().stageLineZoom === 1.0) return;
    set({ stageLineZoom: 1.0 });
    persistSettings(extractData(get()));
  },

  setStageLineCountIn: (enabled) => {
    if (enabled === get().stageLineCountIn) return;
    set({ stageLineCountIn: enabled });
    persistSettings(extractData(get()));
  },

  setStageLineCountInBars: (bars) => {
    const clamped = Math.max(1, Math.min(4, Math.round(bars))) as 1 | 2 | 3 | 4;
    if (clamped === get().stageLineCountInBars) return;
    set({ stageLineCountInBars: clamped });
    persistSettings(extractData(get()));
  },

  setStageLineShowGuide: (show) => {
    if (show === get().stageLineShowGuide) return;
    set({ stageLineShowGuide: show });
    persistSettings(extractData(get()));
  },

  setStagePaperTheme: (theme) => {
    if (theme === get().stagePaperTheme) return;
    set({ stagePaperTheme: theme });
    persistSettings(extractData(get()));
  },

  setSidebarWidth: (width) => {
    const clamped = clampSidebarWidth(width);
    if (clamped === get().sidebarWidth) return;
    set({ sidebarWidth: clamped });
    persistSettings(extractData(get()));
  },

  setSidebarTab: (tab) => {
    if (tab === get().sidebarTab) return;
    set({ sidebarTab: tab });
    persistSettings(extractData(get()));
  },

  setSidebarArchivedOpen: (open) => {
    if (open === get().sidebarArchivedOpen) return;
    set({ sidebarArchivedOpen: open });
    persistSettings(extractData(get()));
  },

  setSidebarExtraFiltersOpen: (open) => {
    if (open === get().sidebarExtraFiltersOpen) return;
    set({ sidebarExtraFiltersOpen: open });
    persistSettings(extractData(get()));
  },

  setSidebarSearchActiveSetlistOnly: (only) => {
    if (only === get().sidebarSearchActiveSetlistOnly) return;
    set({ sidebarSearchActiveSetlistOnly: only });
    persistSettings(extractData(get()));
  },

  setSidebarScrollTop: (pane, scrollTop, persistNow = false) => {
    const clamped = Math.max(0, Math.round(Number.isFinite(scrollTop) ? scrollTop : 0));
    const key = pane === 'all' ? 'sidebarAllSongsScrollTop' : 'sidebarSetlistsScrollTop';
    if (get()[key] !== clamped) {
      set({ [key]: clamped } as Partial<SettingsStoreState>);
    }
    if (persistNow) {
      if (scrollPersistTimer !== null) {
        clearTimeout(scrollPersistTimer);
        scrollPersistTimer = null;
      }
      persistSettings(extractData(get()));
    } else {
      if (scrollPersistTimer !== null) clearTimeout(scrollPersistTimer);
      scrollPersistTimer = setTimeout(() => {
        scrollPersistTimer = null;
        persistSettings(extractData(get()));
      }, 200);
    }
  },

  setSidebarAllQuery: (query) => {
    if (query === get().sidebarAllQuery) return;
    set({ sidebarAllQuery: query });
  },

  setSidebarSetlistQuery: (query) => {
    if (query === get().sidebarSetlistQuery) return;
    set({ sidebarSetlistQuery: query });
  },

  setSidebarSetlistVisibleCounts: (updater) => {
    const prev = get().sidebarSetlistVisibleCounts;
    const next = typeof updater === 'function' ? updater(prev) : updater;
    if (next === prev) return;
    set({ sidebarSetlistVisibleCounts: next });
  },

  setSidebarAllVisibleGroupCount: (updater) => {
    const prev = get().sidebarAllVisibleGroupCount;
    const next = typeof updater === 'function' ? updater(prev) : updater;
    if (next === prev) return;
    set({ sidebarAllVisibleGroupCount: next });
  },

  setAllSongsFilterArtist: (artist) => {
    set({ allSongsFilterArtist: artist });
    persistSettings(extractData(get()));
  },

  setAllSongsFilterGenre: (genre) => {
    set({ allSongsFilterGenre: genre });
    persistSettings(extractData(get()));
  },

  setAllSongsFilterKey: (key) => {
    set({ allSongsFilterKey: key });
    persistSettings(extractData(get()));
  },

  setAllSongsFilterAudio: (audio) => {
    set({ allSongsFilterAudio: audio });
    persistSettings(extractData(get()));
  },

  setAllSongsFilterOrphan: (orphan) => {
    set({ allSongsFilterOrphan: orphan });
    persistSettings(extractData(get()));
  },

  setAllSongsFilterMultiVersion: (multiVersion) => {
    set({ allSongsFilterMultiVersion: multiVersion });
    persistSettings(extractData(get()));
  },

  setAllSongsSortBy: (sortBy) => {
    // Default to descending ("most recent first") when switching to date-based sorting,
    // and ascending ("A->Z" / slowest->fastest) for alpha/bpm.
    const defaultDir: SortDirection =
      sortBy === 'lastViewed' || sortBy === 'lastEdited' ? 'desc' : 'asc';
    set({ allSongsSortBy: sortBy, allSongsSortDir: defaultDir });
    persistSettings(extractData(get()));
  },

  setAllSongsSortDir: (dir) => {
    set({ allSongsSortDir: dir });
    persistSettings(extractData(get()));
  },

  toggleAllSongsSortDir: () => {
    const nextDir: SortDirection = get().allSongsSortDir === 'asc' ? 'desc' : 'asc';
    set({ allSongsSortDir: nextDir });
    persistSettings(extractData(get()));
  },

  resetAllSongsFilters: () => {
    set({
      allSongsFilterArtist: '',
      allSongsFilterGenre: '',
      allSongsFilterKey: '',
      allSongsFilterAudio: '',
      allSongsFilterOrphan: false,
      allSongsFilterMultiVersion: false,
    });
    persistSettings(extractData(get()));
  },

  recordSongViewed: (songId, now = Date.now()) => {
    if (!songId) return;
    const next = { ...get().lastViewedBySongId, [songId]: now };
    set({ lastViewedBySongId: next });
    persistLastViewedMap(next);
  },

  resetSettingsForTests: () => {
    if (scrollPersistTimer !== null) {
      clearTimeout(scrollPersistTimer);
      scrollPersistTimer = null;
    }
    set({
      ...DEFAULT_USER_SETTINGS,
      formHighlightGroups: { ...DEFAULT_FORM_HIGHLIGHT_GROUPS },
      settingsModalOpen: false,
      lastViewedBySongId: {},
      sidebarAllQuery: '',
      sidebarSetlistQuery: '',
      sidebarSetlistVisibleCounts: {},
      sidebarAllVisibleGroupCount: 80,
    });
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(SETTINGS_STORAGE_KEY);
        localStorage.removeItem(LAST_VIEWED_STORAGE_KEY);
      }
    } catch {
      // Ignore
    }
  },
}));
