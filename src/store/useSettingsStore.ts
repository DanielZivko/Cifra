import { create } from 'zustand';
import type { FormHighlightGroup } from '../core/render/sceneTypes';

export type FormHighlightColor = 'yellow' | 'orange' | 'green' | 'blue';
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

export function clampSidebarWidth(raw: number): number {
  if (!Number.isFinite(raw)) return SIDEBAR_DEFAULT_WIDTH;
  const maxByViewport =
    typeof window !== 'undefined' && window.innerWidth >= 768
      ? Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.floor(window.innerWidth * 0.45)))
      : SIDEBAR_MAX_WIDTH;
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(maxByViewport, Math.round(raw)));
}

export interface UserSettingsData {
  /** Opt-in: sync local audio files and cached YouTube MP3s to Google Drive (default: false) */
  syncAudioWithDrive: boolean;
  /** Opt-in: auto-download Drive-backed MP3s when opening a chart instead of waiting for Play (default: false) */
  autoDownloadDriveAudio: boolean;
  /** Visualization Mode highlighter color for form symbols (null = off) */
  formHighlightColor: FormHighlightColor | null;
  /** Toggleable form-symbol groups for Visualization Mode highlighter */
  formHighlightGroups: FormHighlightGroupFlags;
  /** Resizable desktop left sidebar width in px (persisted across Editor & Visualization modes) */
  sidebarWidth: number;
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
  syncAudioWithDrive: false,
  autoDownloadDriveAudio: false,
  formHighlightColor: null,
  formHighlightGroups: { ...DEFAULT_FORM_HIGHLIGHT_GROUPS },
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  allSongsFilterArtist: '',
  allSongsFilterGenre: '',
  allSongsFilterKey: '',
  allSongsFilterAudio: '',
  allSongsFilterOrphan: false,
  allSongsFilterMultiVersion: false,
  allSongsSortBy: 'alpha',
  allSongsSortDir: 'asc',
};

function loadPersistedSettings(): UserSettingsData {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_USER_SETTINGS };
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_USER_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<UserSettingsData>;
    const validColors: Array<FormHighlightColor | null> = ['yellow', 'orange', 'green', 'blue', null];
    const validSorts: AllSongsSortBy[] = ['alpha', 'bpm', 'lastViewed', 'lastEdited'];
    const validAudioFilters: AllSongsAudioFilter[] = ['', 'has-audio', 'synced', 'no-audio'];
    const parsedGroups = parsed.formHighlightGroups;
    return {
      syncAudioWithDrive: Boolean(parsed.syncAudioWithDrive),
      autoDownloadDriveAudio: Boolean(parsed.autoDownloadDriveAudio),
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
      sidebarWidth:
        typeof parsed.sidebarWidth === 'number'
          ? clampSidebarWidth(parsed.sidebarWidth)
          : SIDEBAR_DEFAULT_WIDTH,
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

  setSettingsModalOpen: (open: boolean) => void;
  setSyncAudioWithDrive: (enabled: boolean) => void;
  setAutoDownloadDriveAudio: (enabled: boolean) => void;
  setFormHighlightColor: (color: FormHighlightColor | null) => void;
  toggleFormHighlightGroup: (group: FormHighlightGroup) => void;
  setSidebarWidth: (width: number) => void;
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
    syncAudioWithDrive: s.syncAudioWithDrive,
    autoDownloadDriveAudio: s.autoDownloadDriveAudio,
    formHighlightColor: s.formHighlightColor,
    formHighlightGroups: s.formHighlightGroups,
    sidebarWidth: s.sidebarWidth,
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

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  ...initialSettings,
  settingsModalOpen: false,
  lastViewedBySongId: loadLastViewedMap(),

  setSettingsModalOpen: (open) => set({ settingsModalOpen: open }),

  setSyncAudioWithDrive: (enabled) => {
    set({ syncAudioWithDrive: enabled });
    persistSettings(extractData(get()));
  },

  setAutoDownloadDriveAudio: (enabled) => {
    set({ autoDownloadDriveAudio: enabled });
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

  setSidebarWidth: (width) => {
    const clamped = clampSidebarWidth(width);
    if (clamped === get().sidebarWidth) return;
    set({ sidebarWidth: clamped });
    persistSettings(extractData(get()));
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
    set({
      ...DEFAULT_USER_SETTINGS,
      formHighlightGroups: { ...DEFAULT_FORM_HIGHLIGHT_GROUPS },
      settingsModalOpen: false,
      lastViewedBySongId: {},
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
