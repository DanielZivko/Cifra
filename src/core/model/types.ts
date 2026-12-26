export type ChordStyle = 'ireal' | 'mpb' | 'literal';

export type LeftBarline = 'single' | 'double' | 'repeat-start' | 'invisible';
export type RightBarline = 'single' | 'double' | 'final' | 'repeat-end' | 'invisible';

export type NavMarker =
  | 'segno'
  | 'coda'
  | 'to-coda'
  | 'ds'
  | 'dc'
  | 'ds-al-coda'
  | 'dc-al-coda'
  | 'ds-al-fine'
  | 'dc-al-fine'
  | 'fine'
  | 'end';

export interface TimeSignature {
  beats: number;
  beatType: number;
}

export interface TextAnnotation {
  id: string;
  beat?: number;
  text: string;
  position: 'above' | 'below';
  /** Optional relative font scale for imported charts (e.g. iReal Pro *64/*68 text sizing) */
  fontScale?: number;
}

export type RhythmDuration = 'whole' | 'half' | 'quarter' | 'eighth' | 'sixteenth';

export interface RhythmEvent {
  id: string;
  duration: RhythmDuration;
  isRest?: boolean;
  dotted?: boolean;
  tieToNext?: boolean;
}

export interface RhythmAnnotation {
  id: string;
  position: 'above' | 'below';
  /** Optional 0-based start offset in quarter-note beats inside the measure (default 0 = beat 1) */
  startBeatOffset?: number;
  events: RhythmEvent[];
}

export type ClefType = 'treble' | 'bass';
export type KeySignatureMode = 'auto' | 'none' | 'custom';
export type StaffOctaveShift = 0 | 1 | -1;
export type StaffArticulation = 'staccato' | 'accent';
export type PitchStep = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';

export interface StaffPitch {
  step: PitchStep;
  /** -1 = flat, 0 = natural, 1 = sharp */
  alter: -1 | 0 | 1;
  /** Scientific pitch octave (C4 = middle C) */
  octave: number;
  /** Optional courtesy / forced accidental display */
  forceAccidental?: boolean;
}

export interface StaffEvent {
  id: string;
  duration: RhythmDuration;
  dotted?: boolean;
  /** Triplet marker (3 notes in the time of 2) */
  tuplet?: 3;
  isRest?: boolean;
  /** 1 pitch for melody, or 2+ pitches stacked on the same stem for intervals/chords */
  pitches: StaffPitch[];
  /** Tie to matching pitch(es) in the next sounding event (including across barlines) */
  tieToNext?: boolean;
  articulations?: StaffArticulation[];
}

export interface OssiaMeasure {
  clef: ClefType;
  /** 'auto' inherits song key (follows transpose), 'custom' uses customKey, 'none' shows accidentals only */
  keySignatureMode: KeySignatureMode;
  /** Used when keySignatureMode === 'custom' (e.g. 'F', 'Bb', 'D', 'Am') */
  customKey?: string;
  /** Optional 8va (+1) or 8vb (-1) display bracket */
  octaveShift?: StaffOctaveShift;
  /** Optional 0-based start offset in quarter-note beats inside the measure; auto-pads leading rests */
  startBeatOffset?: number;
  events: StaffEvent[];
}

export interface BeatSlot {
  id: string;
  /** 1-based beat position inside the measure (e.g. 1, 1.5, 2, 3, 4) */
  beat: number;
  /** Free-form user text — accepts literally any characters without blocking */
  rawText: string;
  /** Optional iReal Pro alternate / secondary chord rendered directly above this beat slot */
  secondaryChord?: string;
  fermata?: boolean;
  /** Diamond / ring-out / sustained hit cue */
  diamond?: boolean;
  /** Rhythmic break / hit arrows from the 4x8 palette (1, 2, or 3 arrows) */
  breakHit?: 1 | 2 | 3;
  small?: boolean;
}

export interface Measure {
  id: string;
  section?: string;
  leftBarline?: LeftBarline;
  rightBarline?: RightBarline;
  repeatCount?: number;
  volta?: 1 | 2 | 3 | 4 | 5 | 6;
  /** Optional grouped volta numbers (e.g. [1, 2, 3] rendered as "1. 2. 3.") */
  voltas?: Array<1 | 2 | 3 | 4 | 5 | 6>;
  /** Optional custom volta bracket label (e.g. '' for iReal N0 or '1.-3.' for grouped endings) */
  voltaLabel?: string;
  navMarkers?: NavMarker[];
  /** Optional jump repeat count for D.S. / D.C. markers (2x, 3x, 4x, etc.; default 1x when omitted) */
  navRepeatCount?: number;
  /** Optional vertical placement for D.S. / D.C. jump labels (default 'above') */
  navJumpPosition?: 'above' | 'below';
  repeatSymbol?: 'one-bar' | 'two-bar';
  /** Optional mid-song time signature change starting at this measure */
  timeSignature?: TimeSignature;
  /** Optional custom horizontal width multiplier for this specific measure (default 1.0) */
  widthScale?: number;
  /** Optional extra vertical spacing above the system row containing this measure (↓=1, ↓↓=2, ↓↓↓=3) */
  spaceAbove?: 1 | 2 | 3;
  /** Optional explicit line break after this measure */
  lineBreakAfter?: boolean;
  /** Optional explicit page break after this measure (also ends the current system row) */
  pageBreakAfter?: boolean;
  slots: BeatSlot[];
  annotations: TextAnnotation[];
  /** Optional tablature-style rhythmic notation (stems + beams, no noteheads) above or below the measure */
  rhythmAnnotations?: RhythmAnnotation[];
  /** Optional occasional musical staff (ossia) rendered directly above the measure */
  ossia?: OssiaMeasure;
}

export interface BeatSyncMap {
  mode: 'per-beat' | 'per-bar';
  /** Index into the unrolled playback sequence of measures */
  anchorUnrolledIndex: number;
  /** 1-based beat index inside the anchor measure */
  anchorBeat: number;
  /** Compensation for human tap reaction latency in ms */
  latencyOffsetMs: number;
  /** Sorted timestamps in milliseconds corresponding to each recorded tap */
  timestampsMs: number[];
}

export interface AudioLinkConfig {
  sourceType: 'youtube' | 'spotify' | 'local';
  url: string;
  videoId?: string;
  spotifyId?: string;
  spotifyTitle?: string;
  spotifyArtist?: string;
  resolvedYoutubeId?: string;
  localFileName?: string;
  /** Unique ID for the persisted local audio file linked to this song */
  localAudioId?: string;
  /** Optional Google Drive file ID for opt-in synced audio (local audio or cached YouTube MP3) */
  driveAudioFileId?: string;
  /** Stable filename of the synced audio file inside Google Drive (Cifra/Audio) */
  driveAudioFileName?: string;
  /** MIME type of the Drive-synced audio file (e.g. 'audio/mpeg') */
  driveAudioMimeType?: string;
  /** Byte size of the Drive-synced audio file */
  driveAudioSizeBytes?: number;
  syncMap?: BeatSyncMap;
}

export interface SongMeta {
  title: string;
  composer: string;
  arranger: string;
  /** Optional version label when multiple independent versions share the same song title (e.g. "Versão 1", "Ao Vivo") */
  version?: string;
  genre: string;
  /** Optional explicit written key label (e.g. 'C', 'Am', 'Bb'); auto-detected when omitted */
  key?: string;
  /** Optional song tempo in beats per minute (BPM) */
  bpm?: number;
  timeSignature: TimeSignature;
  barsPerSystem: number;
  /** Global horizontal measure width multiplier (default 1.0, range 0.55..1.8) */
  measureWidthScale?: number;
  chordStyle: ChordStyle;
  autoCapitalize: boolean;
  breakOnSection: boolean;
}

export interface SongDocument {
  id: string;
  setlistId: string;
  order: number;
  meta: SongMeta;
  measures: Measure[];
  audio?: AudioLinkConfig;
  /** Pattern suggestion keys/IDs explicitly dismissed by the user for this song */
  dismissedSuggestionIds?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface SetlistEntry {
  songId: string;
  /** Optional key override within this playlist only (never alters the original written chart) */
  targetKey?: string;
}

export interface Setlist {
  id: string;
  name: string;
  order: number;
  collapsed?: boolean;
  /** Pin this setlist to the top of the Setlists list */
  pinned?: boolean;
  /** Archive old gig setlists into a collapsible section at the bottom */
  archived?: boolean;
  /** Ordered song memberships and per-playlist key overrides */
  entries?: SetlistEntry[];
  /** Epoch ms of last structural change (name, order, entries, targetKey, pinned, archived) */
  updatedAt?: number;
}

export interface CursorPosition {
  measureIndex: number;
  slotIndex: number;
}

export interface SelectionRange {
  startMeasure: number;
  endMeasure: number;
}
