import { genId } from '../model/defaults';
import type { CifraBundleFile } from '../export/cifraBundle';
import type {
  BeatSlot,
  LeftBarline,
  Measure,
  NavMarker,
  RightBarline,
  Setlist,
  SongDocument,
  TextAnnotation,
  TimeSignature,
} from '../model/types';
import { deobfuscateIrealProgression, IREAL_OBFUSCATION_MAGIC } from './irealObfuscate';

export interface ParsedIrealSongRaw {
  title: string;
  composer: string;
  style: string;
  key: string;
  bpm: number;
  repeats: number;
  progression: string;
}

export interface ParsedIrealPayload {
  playlistName?: string;
  songs: ParsedIrealSongRaw[];
}

const IREAL_TIME_SIGNATURES: Record<string, TimeSignature> = {
  '24': { beats: 2, beatType: 4 },
  '34': { beats: 3, beatType: 4 },
  '44': { beats: 4, beatType: 4 },
  '54': { beats: 5, beatType: 4 },
  '64': { beats: 6, beatType: 4 },
  '74': { beats: 7, beatType: 4 },
  '32': { beats: 3, beatType: 2 },
  '22': { beats: 2, beatType: 2 },
  '58': { beats: 5, beatType: 8 },
  '68': { beats: 6, beatType: 8 },
  '78': { beats: 7, beatType: 8 },
  '98': { beats: 9, beatType: 8 },
  '12': { beats: 12, beatType: 8 },
};

const SECTION_MAP: Record<string, string> = {
  i: 'In',
  I: 'In',
  A: 'A',
  B: 'B',
  C: 'C',
  D: 'D',
  E: 'E',
  V: 'V',
};

const CHORD_TOKEN_RE =
  /^(?:W\/[A-G][#b]?|[A-G][#b]?(?:(?:add|sus|alt|maj|min|dim|aug)?[0-9#b+\-^hoΔø]*)*(?:\/[A-G][#b]?)?)/;

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function safeDecodeURIComponent(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Normalizes an iReal Pro chord token into Cifra's canonical chord syntax while preserving
 * exact harmony (e.g. `C#h` -> `C#ø`, `A^7` -> `AΔ7`, `G#o7` -> `G#°7`, `W/D` -> `W/D`).
 */
export function normalizeIrealChord(rawToken: string): string {
  const trimmed = rawToken.trim();
  if (!trimmed) return '';
  if (/^W\/[A-G][#b]?$/.test(trimmed)) return trimmed;

  const slashIdx = trimmed.lastIndexOf('/');
  const hasBass = slashIdx > 0 && /^\/[A-G][#b]?$/.test(trimmed.slice(slashIdx));
  const main = hasBass ? trimmed.slice(0, slashIdx) : trimmed;
  const bass = hasBass ? trimmed.slice(slashIdx) : '';

  const rootMatch = main.match(/^([A-G][#b]?)(.*)$/);
  if (!rootMatch) return trimmed;

  const root = rootMatch[1];
  let qual = rootMatch[2] ?? '';
  // iReal Pro half-diminished `h` / `h7` -> `ø` / `ø7`
  qual = qual.replace(/h7/g, 'ø7').replace(/h/g, 'ø');
  // iReal Pro major-7 triangle `^` -> `Δ`
  qual = qual.replace(/\^/g, 'Δ');
  // iReal Pro diminished `o` -> `°`
  qual = qual.replace(/o/g, '°');

  return `${root}${qual}${bass}`;
}

/**
 * Normalizes an iReal Pro key signature string (e.g. `B-` -> `Bm`, `F#` -> `F#`).
 */
function normalizeIrealKey(rawKey: string): string | undefined {
  const k = rawKey.trim();
  if (!k) return undefined;
  const m = k.match(/^([A-G][#b]?)(-)?$/);
  if (!m) return undefined;
  return m[2] ? `${m[1]}m` : m[1];
}

/**
 * Detects whether a raw text/file looks like an iReal Pro URL or HTML playlist export.
 */
export function isIrealInput(rawText: string): boolean {
  return /irealb(?:ook)?:\/\//i.test(rawText);
}

/**
 * Extracts and parses all songs (and optional playlist name) from an `irealb://`,
 * `irealbook://`, or iReal Pro `.html` export.
 */
export function parseIrealInput(rawText: string): ParsedIrealPayload {
  // Extract irealb:// or irealbook:// URL from HTML href or plain text
  // Note: encodeURIComponent leaves single-quotes (') unescaped (e.g. "Lata D'Água"), so match
  // double-quoted and single-quoted href attributes separately instead of stopping on any quote!
  const hrefDoubleMatch = rawText.match(/href\s*=\s*"(irealb(?:ook)?:\/\/[^"]+)"/i);
  const hrefSingleMatch = rawText.match(/href\s*=\s*'(irealb(?:ook)?:\/\/[^']+)'/i);
  const directMatch = rawText.match(/(irealb(?:ook)?:\/\/[^\s"<>]+)/i);
  const rawUrl = decodeHtmlEntities(
    (hrefDoubleMatch?.[1] ?? hrefSingleMatch?.[1] ?? directMatch?.[1] ?? '').trim(),
  );

  if (!rawUrl) {
    throw new Error('Nenhum link irealb:// ou irealbook:// encontrado no arquivo/texto.');
  }

  const isLegacy = /^irealbook:\/\//i.test(rawUrl);
  const stripped = rawUrl.replace(/^irealb(?:ook)?:\/\//i, '');
  const decoded = safeDecodeURIComponent(stripped);

  const chunks = decoded.split('===');
  const songs: ParsedIrealSongRaw[] = [];
  let playlistName: string | undefined;

  for (let idx = 0; idx < chunks.length; idx++) {
    const chunk = chunks[idx].trim();
    if (!chunk) continue;
    const fields = chunk.split('=');

    // Trailing single-field chunk is the playlist name in iReal Pro URLs
    if (fields.length === 1 && idx === chunks.length - 1 && songs.length > 0) {
      playlistName = chunk;
      continue;
    }

    if (isLegacy || fields.length === 6) {
      const title = (fields[0] ?? '').trim();
      const composer = (fields[1] ?? '').trim();
      const style = (fields[2] ?? '').trim();
      const key = (fields[3] ?? 'C').trim();
      const progRaw = fields[5] ?? '';
      const progression = progRaw.startsWith(IREAL_OBFUSCATION_MAGIC)
        ? deobfuscateIrealProgression(progRaw)
        : progRaw;
      if (title || progression) {
        songs.push({ title: title || 'Sem Título', composer, style, key, bpm: 0, repeats: 0, progression });
      }
    } else if (fields.length >= 7) {
      // Modern 10-field irealb:// format:
      // 0:title = 1:composer = 2:a2 = 3:style = 4:key = 5:actualKey = 6:OBFUSCATED = 7:actualStyle = 8:bpm = 9:repeats
      const title = (fields[0] ?? '').trim();
      const composer = (fields[1] ?? '').trim();
      const style = (fields[3] ?? '').trim();
      const key = (fields[4] ?? 'C').trim();
      const progRaw = fields[6] ?? '';
      const progression = progRaw.startsWith(IREAL_OBFUSCATION_MAGIC)
        ? deobfuscateIrealProgression(progRaw)
        : progRaw;
      const bpm = parseInt(fields[8] ?? '0', 10) || 0;
      const repeats = parseInt(fields[9] ?? '0', 10) || 0;
      songs.push({
        title: title || 'Sem Título',
        composer,
        style,
        key,
        bpm,
        repeats,
        progression,
      });
    }
  }

  // Fallback playlist name from HTML <title> or <h3> if URL didn't carry a trailing name
  if (!playlistName && songs.length > 1) {
    const h3 = rawText.match(/<h3[^>]*>([^<]+)<\/h3>/i)?.[1]?.trim();
    const htmlTitle = rawText.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim();
    const cleaned = decodeHtmlEntities(h3 ?? htmlTitle ?? '')
      .replace(/\s*\(\d+\s*songs?\)\s*$/i, '')
      .trim();
    if (cleaned && !/^iReal Pro/i.test(cleaned)) {
      playlistName = cleaned;
    }
  }

  if (songs.length === 0) {
    throw new Error('Nenhuma cifra válida encontrada no arquivo/link do iReal Pro.');
  }

  return { playlistName, songs };
}

interface RawCellText {
  raw: string;
  attachedToPrev: boolean;
}

interface RawCell {
  kind: 'empty' | 'chord' | 'x' | 'r' | 'n' | 'p';
  text?: string;
  alt?: string;
  small: boolean;
  fermata: boolean;
  left?: '[' | '{' | '|';
  right?: ']' | '}' | 'Z';
  section?: string;
  ts?: TimeSignature;
  volta?: '0' | '1' | '2' | '3' | '4';
  segno: boolean;
  coda: boolean;
  toCoda: boolean;
  end: boolean;
  spaceAbove: number;
  texts: RawCellText[];
}

function createEmptyPending() {
  return {
    left: undefined as '[' | '{' | '|' | undefined,
    section: undefined as string | undefined,
    ts: undefined as TimeSignature | undefined,
    volta: undefined as '0' | '1' | '2' | '3' | '4' | undefined,
    segno: false,
    coda: false,
    fermata: false,
    spaceAbove: 0,
    texts: [] as RawCellText[],
  };
}

/**
 * Tokenizes an iReal Pro progression string into exact 16-cell grid cells.
 * Every chord, space, `x`, `r`, `n`, or `p` consumes exactly 1 cell; barlines,
 * markers, text, time signatures, voltas, and size switches are zero-width metadata.
 */
function tokenizeIrealCells(prog: string): RawCell[] {
  const cells: RawCell[] = [];
  let pending = createEmptyPending();
  let smallMode = false;
  let i = 0;
  const n = prog.length;

  const hasPendingOpen = () =>
    Boolean(
      pending.left ||
        pending.section ||
        pending.volta ||
        pending.segno ||
        pending.coda ||
        pending.ts ||
        pending.spaceAbove > 0,
    );

  while (i < n) {
    const ch = prog[i];

    if (ch === ',') {
      i += 1;
      continue;
    }

    if (ch === 'Y') {
      let yCnt = 0;
      while (i < n && prog[i] === 'Y') {
        yCnt += 1;
        i += 1;
      }
      pending.spaceAbove = Math.min(3, pending.spaceAbove + yCnt);
      continue;
    }

    if (ch === '*' && i + 1 < n) {
      pending.section = SECTION_MAP[prog[i + 1]] ?? prog[i + 1].toUpperCase();
      i += 2;
      continue;
    }

    if (ch === 'T' && i + 2 < n && /\d/.test(prog[i + 1]) && /\d/.test(prog[i + 2])) {
      const code = prog.slice(i + 1, i + 3);
      if (IREAL_TIME_SIGNATURES[code]) {
        pending.ts = { ...IREAL_TIME_SIGNATURES[code] };
      }
      i += 3;
      continue;
    }

    if (ch === 'N' && i + 1 < n && /[0-4]/.test(prog[i + 1])) {
      pending.volta = prog[i + 1] as '0' | '1' | '2' | '3' | '4';
      i += 2;
      continue;
    }

    if (ch === '<') {
      const end = prog.indexOf('>', i + 1);
      if (end !== -1) {
        const raw = prog.slice(i + 1, end);
        const nextChar = prog[end + 1] ?? '';
        // If text sits immediately after a cell and right before a closing barline / end / trailing spaces,
        // attach to the previous cell so directives like `x<D.S. al Fine> ]` or `C#7<3x> }` stay on that bar!
        const attachPrev =
          cells.length > 0 &&
          !hasPendingOpen() &&
          (nextChar === '}' ||
            nextChar === ']' ||
            nextChar === 'Z' ||
            nextChar === ' ' ||
            nextChar === '' ||
            cells[cells.length - 1].right !== undefined);

        if (attachPrev) {
          cells[cells.length - 1].texts.push({ raw, attachedToPrev: true });
        } else {
          pending.texts.push({ raw, attachedToPrev: false });
        }
        i = end + 1;
        continue;
      }
    }

    if (ch === '(') {
      const end = prog.indexOf(')', i + 1);
      if (end !== -1) {
        const alt = prog.slice(i + 1, end).trim();
        if (cells.length > 0 && alt) {
          cells[cells.length - 1].alt = normalizeIrealChord(alt);
        }
        i = end + 1;
        continue;
      }
    }

    if (ch === '[' || ch === '{' || ch === '|') {
      // Prefer stronger barline if consecutive (e.g. `||` or `|{`)
      if (!pending.left || ch === '{' || (ch === '[' && pending.left === '|')) {
        pending.left = ch;
      }
      i += 1;
      continue;
    }

    if (ch === ']' || ch === '}' || ch === 'Z') {
      if (cells.length > 0) {
        cells[cells.length - 1].right = ch;
      }
      i += 1;
      continue;
    }

    if (ch === 'S') {
      pending.segno = true;
      i += 1;
      continue;
    }

    if (ch === 'Q') {
      // Coda at start of a bar/section/barless-row vs To Coda attached to a preceding chord/repeat cell
      const prevCell = cells.length > 0 ? cells[cells.length - 1] : undefined;
      const isStartOfBar =
        hasPendingOpen() ||
        !prevCell ||
        prevCell.kind === 'empty' ||
        (cells.length % 16 === 0 && prevCell.right !== undefined);
      if (isStartOfBar) {
        pending.coda = true;
      } else {
        prevCell.toCoda = true;
      }
      i += 1;
      continue;
    }

    if (ch === 'U') {
      if (cells.length > 0) {
        cells[cells.length - 1].end = true;
      }
      i += 1;
      continue;
    }

    if (ch === 'f') {
      pending.fermata = true;
      i += 1;
      continue;
    }

    if (ch === 's') {
      smallMode = true;
      i += 1;
      continue;
    }

    if (ch === 'l') {
      smallMode = false;
      i += 1;
      continue;
    }

    if (ch === ' ') {
      cells.push({
        kind: 'empty',
        small: smallMode,
        fermata: pending.fermata,
        left: pending.left,
        section: pending.section,
        ts: pending.ts,
        volta: pending.volta,
        segno: pending.segno,
        coda: pending.coda,
        toCoda: false,
        end: false,
        spaceAbove: pending.spaceAbove,
        texts: pending.texts,
      });
      pending = createEmptyPending();
      i += 1;
      continue;
    }

    if (ch === 'x' || ch === 'r' || ch === 'n' || ch === 'p') {
      cells.push({
        kind: ch,
        small: smallMode,
        fermata: pending.fermata,
        left: pending.left,
        section: pending.section,
        ts: pending.ts,
        volta: pending.volta,
        segno: pending.segno,
        coda: pending.coda,
        toCoda: false,
        end: false,
        spaceAbove: pending.spaceAbove,
        texts: pending.texts,
      });
      pending = createEmptyPending();
      i += 1;
      continue;
    }

    const chordMatch = prog.slice(i).match(CHORD_TOKEN_RE);
    if (chordMatch && chordMatch[0]) {
      const tok = chordMatch[0];
      cells.push({
        kind: 'chord',
        text: normalizeIrealChord(tok),
        small: smallMode,
        fermata: pending.fermata,
        left: pending.left,
        section: pending.section,
        ts: pending.ts,
        volta: pending.volta,
        segno: pending.segno,
        coda: pending.coda,
        toCoda: false,
        end: false,
        spaceAbove: pending.spaceAbove,
        texts: pending.texts,
      });
      pending = createEmptyPending();
      i += tok.length;
      continue;
    }

    // Ignore any unrecognized control char cleanly
    i += 1;
  }

  return cells;
}

interface ParsedStaffText {
  text: string;
  position: 'above' | 'below';
  fontScale?: number;
  repeatCount?: number;
  navJump?: 'ds' | 'dc' | 'ds-al-coda' | 'dc-al-coda' | 'ds-al-fine' | 'dc-al-fine' | 'fine';
}

function parseIrealStaffText(raw: string, hasLeadingSymbol: boolean): ParsedStaffText | null {
  let body = raw;
  let position: 'above' | 'below' = 'above';
  let fontScale: number | undefined;

  // iReal Pro *NN height/size prefix (e.g. *34 = below staff, *64/*66 = compact above, *68/*70 = normal above)
  const prefixMatch = body.match(/^\*(\d{2})\s?/);
  if (prefixMatch) {
    const code = parseInt(prefixMatch[1], 10);
    body = body.slice(prefixMatch[0].length);
    if (code < 50) {
      position = 'below';
    }
    if (code <= 64) {
      fontScale = 0.78;
    } else if (code <= 66) {
      fontScale = 0.84;
    } else if (code <= 68) {
      fontScale = 0.88;
    } else {
      fontScale = 0.92;
    }
  } else {
    // Unprefixed iReal staff text (e.g. `<Finalzinho sobe 1/2 tom>`, `<Breque>`, `<fade out>`)
    // uses a compact sans size in iReal Pro rather than Cifra's full 16.5pt default.
    fontScale = 0.82;
  }

  // Strip iReal's manual leading padding spaces used to dodge Segno/Coda glyphs (Cifra auto-clears symbols!)
  if (hasLeadingSymbol) {
    body = body.replace(/^ +/, '');
  } else {
    body = body.replace(/^ {1,2}/, '');
  }
  const trimmed = body.trim();
  if (!trimmed) return null;

  // Recognize pure repeat count `<3x>` / `<4x>`
  const repMatch = trimmed.match(/^(\d+)\s*x$/i);
  if (repMatch) {
    const cnt = parseInt(repMatch[1], 10);
    if (cnt >= 2) {
      return { text: trimmed, position, fontScale, repeatCount: cnt };
    }
  }

  // Recognize exact standard jump directives so they also work with Cifra's FormUnroller & Audio Sync!
  if (/^D\.?\s*S\.?\s+al\s+Coda$/i.test(trimmed)) {
    return { text: trimmed, position, fontScale, navJump: 'ds-al-coda' };
  }
  if (/^D\.?\s*C\.?\s+al\s+Coda$/i.test(trimmed)) {
    return { text: trimmed, position, fontScale, navJump: 'dc-al-coda' };
  }
  if (/^D\.?\s*S\.?\s+al\s+Fine$/i.test(trimmed)) {
    return { text: trimmed, position, fontScale, navJump: 'ds-al-fine' };
  }
  if (/^D\.?\s*C\.?\s+al\s+Fine$/i.test(trimmed)) {
    return { text: trimmed, position, fontScale, navJump: 'dc-al-fine' };
  }
  if (/^Fine$/i.test(trimmed)) {
    return { text: trimmed, position, fontScale, navJump: 'fine' };
  }

  // Preserve internal spacing (important for rhythmic/melodic cues like `T   6T36  7  3`), trim only trailing space
  return { text: body.replace(/ +$/, ''), position, fontScale };
}

function cellHasContent(c: RawCell): boolean {
  return (
    c.kind !== 'empty' ||
    Boolean(c.left || c.right || c.section || c.volta || c.segno || c.coda || c.toCoda || c.end) ||
    c.texts.some((t) => t.raw.replace(/^\*\d{2}/, '').trim().length > 0)
  );
}

interface RawBarSegment {
  cells: RawCell[];
  isSpacer: boolean;
}

/**
 * Splits a 16-cell iReal row into exact visual bar segments (including leading spacer runs
 * for Casa 2 alignment, normal delimited bars, and barless instruction rows).
 */
function splitRowIntoBarSegments(row: RawCell[]): RawBarSegment[] {
  const segments: RawBarSegment[] = [];
  let cur: RawCell[] = [];
  let inBar = false;

  const flushCur = (isSpacer: boolean) => {
    if (cur.length === 0) return;
    segments.push({ cells: cur, isSpacer });
    cur = [];
  };

  for (let i = 0; i < row.length; i++) {
    const cell = row[i];

    // If a bar is currently open and this cell has an opening/dividing barline, start a new bar
    // — EXCEPT when a single `|` is followed exclusively by empty blank cells to the end of the row
    // (in iReal Pro, `|x |    ` uses `|` solely to close the preceding bar before trailing blanks).
    if (cell.left) {
      const isTrailingClosingBarline =
        cell.left === '|' &&
        inBar &&
        cur.length > 0 &&
        cell.kind === 'empty' &&
        !cell.right &&
        !cell.section &&
        !cell.volta &&
        !cell.segno &&
        !cell.coda &&
        !cell.toCoda &&
        !cell.end &&
        cell.texts.every((t) => t.raw.replace(/^\*\d{2}/, '').trim().length === 0) &&
        row.slice(i + 1).every((rc) => !cellHasContent(rc));

      if (isTrailingClosingBarline) {
        flushCur(false);
        inBar = false;
        break;
      }

      if (cur.length > 0) {
        flushCur(!inBar);
      }
      inBar = true;
      cur.push(cell);
      if (cell.right) {
        flushCur(false);
        inBar = false;
      }
      continue;
    }

    // If we are NOT inside an open bar yet, check if this cell has musical content (e.g. after `}` directly into `N2`)
    if (!inBar) {
      if (cell.kind !== 'empty' || cell.volta || cell.section || cell.coda || cell.segno) {
        if (cur.length > 0) {
          flushCur(true);
        }
        inBar = true;
        cur.push(cell);
        if (cell.right) {
          flushCur(false);
          inBar = false;
        }
        continue;
      }
      // Pure leading/trailing blank cell outside any bar
      cur.push(cell);
      continue;
    }

    // Inside an active bar
    cur.push(cell);
    if (cell.right) {
      flushCur(false);
      inBar = false;
    }
  }

  if (cur.length > 0) {
    flushCur(!inBar);
  }

  // Trim trailing pure-empty spacer segments at the right edge of the row
  while (
    segments.length > 0 &&
    segments[segments.length - 1].isSpacer &&
    segments[segments.length - 1].cells.every((c) => !cellHasContent(c))
  ) {
    segments.pop();
  }

  return segments;
}

function mapLeftBarline(ch?: '[' | '{' | '|'): LeftBarline {
  if (ch === '{') return 'repeat-start';
  if (ch === '[') return 'double';
  return 'single';
}

function mapRightBarline(ch?: ']' | '}' | 'Z'): RightBarline {
  if (ch === '}') return 'repeat-end';
  if (ch === ']') return 'double';
  if (ch === 'Z') return 'final';
  return 'single';
}

/**
 * Converts a single parsed iReal Pro song into a faithful Cifra `SongDocument`,
 * preserving the exact 16-cell visual layout (row breaks, bar widths, leading spacers,
 * voltas, repeats, chords, secondary chords, cues, and staff text).
 */
export function convertIrealSongToDocument(
  raw: ParsedIrealSongRaw,
  setlistId: string,
  order: number,
): SongDocument {
  const allCells = tokenizeIrealCells(raw.progression);

  // Split into 16-cell visual rows
  const rawRows: RawCell[][] = [];
  for (let start = 0; start < allCells.length; start += 16) {
    rawRows.push(allCells.slice(start, start + 16));
  }

  // Drop trailing completely empty rows (iReal often pads 1 trailing space or blank trailing lines)
  while (rawRows.length > 0 && rawRows[rawRows.length - 1].every((c) => !cellHasContent(c))) {
    rawRows.pop();
  }

  // Split every row into bar segments and detect dominant cells-per-bar (2 => 8 bars/line, 4 => 4 bars/line)
  const rowSegmentsList = rawRows.map((row) => splitRowIntoBarSegments(row));
  const barLenCounts = new Map<number, number>();
  for (const segs of rowSegmentsList) {
    for (const seg of segs) {
      if (!seg.isSpacer && seg.cells.length > 0) {
        barLenCounts.set(seg.cells.length, (barLenCounts.get(seg.cells.length) ?? 0) + 1);
      }
    }
  }
  let nominalCellsPerBar = 4;
  let bestCount = -1;
  for (const [len, count] of barLenCounts.entries()) {
    if ((len === 2 || len === 4) && count > bestCount) {
      nominalCellsPerBar = len;
      bestCount = count;
    }
  }
  const barsPerSystem = nominalCellsPerBar === 2 ? 8 : 4;

  // Detect song's initial time signature (first Txx token found, default 2/4 for 8/line Samba or 4/4 for 4/line)
  const firstTsCell = allCells.find((c) => c.ts !== undefined);
  const initialTs: TimeSignature = firstTsCell?.ts
    ? { ...firstTsCell.ts }
    : barsPerSystem === 8
      ? { beats: 2, beatType: 4 }
      : { beats: 4, beatType: 4 };

  const measures: Measure[] = [];
  let activeTs: TimeSignature = { ...initialTs };
  let sawFirstRealBar = false;

  for (let rIdx = 0; rIdx < rowSegmentsList.length; rIdx++) {
    const segs = rowSegmentsList[rIdx];
    const rawRow = rawRows[rIdx];
    if (segs.length === 0) continue;

    // Row-level vertical spacing (Y/YY/YYY at the beginning of this row)
    const rawY = Math.min(3, Math.max(0, rawRow[0]?.spaceAbove ?? 0));
    const rowSpaceAbove: 1 | 2 | 3 | undefined =
      rawY === 1 || rawY === 2 || rawY === 3 ? rawY : undefined;
    const rowStartMeasureIdx = measures.length;

    // Special case: barless instruction row (e.g. Verdade R10: `Q : *B (1/2 tom acima)`)
    const isEntireRowBarless = segs.every((s) => s.cells.every((c) => !c.left && !c.right && c.kind === 'empty'));
    if (isEntireRowBarless) {
      const flatCells = segs.flatMap((s) => s.cells);

      // Split into ordered chunks whenever a section badge appears AFTER an earlier coda/segno
      // so `⊕ : [B] (1/2 tom acima)` renders in exact left-to-right order!
      interface BarlessChunk {
        section?: string;
        navMarkers: NavMarker[];
        annotations: TextAnnotation[];
      }
      const chunks: BarlessChunk[] = [];
      let curChunk: BarlessChunk = { navMarkers: [], annotations: [] };

      const pushChunk = () => {
        if (curChunk.section || curChunk.navMarkers.length > 0 || curChunk.annotations.length > 0) {
          chunks.push(curChunk);
        }
        curChunk = { navMarkers: [], annotations: [] };
      };

      for (const c of flatCells) {
        if (c.section && (curChunk.navMarkers.length > 0 || curChunk.annotations.length > 0 || curChunk.section)) {
          pushChunk();
        }
        if (c.coda && !curChunk.navMarkers.includes('coda')) curChunk.navMarkers.push('coda');
        if (c.segno && !curChunk.navMarkers.includes('segno')) curChunk.navMarkers.push('segno');
        if (c.section) curChunk.section = c.section;
        for (const t of c.texts) {
          const parsed = parseIrealStaffText(t.raw, curChunk.navMarkers.length > 0 || Boolean(curChunk.section));
          if (parsed) {
            curChunk.annotations.push({
              id: genId('ann'),
              text: parsed.text,
              position: parsed.position,
              fontScale: parsed.fontScale,
            });
          }
        }
      }
      pushChunk();

      chunks.forEach((ch, chIdx) => {
        const mergedText = ch.annotations.map((a) => a.text).join('  ');
        const isLastChunk = chIdx === chunks.length - 1;
        // Estimate compact width for leading symbol-only chunks (e.g. `⊕ :`) before a section badge
        const chunkWidthScale = !isLastChunk ? 0.65 : 4;
        measures.push({
          id: genId('m'),
          leftBarline: 'invisible',
          rightBarline: 'invisible',
          section: ch.section,
          navMarkers: ch.navMarkers.length > 0 ? ch.navMarkers : undefined,
          spaceAbove: chIdx === 0 ? rowSpaceAbove : undefined,
          lineBreakAfter: isLastChunk ? true : undefined,
          widthScale: chunkWidthScale,
          slots: [{ id: genId('slot'), beat: 1, rawText: '' }],
          annotations: mergedText
            ? [
                {
                  id: genId('ann'),
                  text: mergedText,
                  position: ch.annotations[0]?.position ?? 'above',
                  fontScale: ch.annotations[0]?.fontScale,
                },
              ]
            : [],
        });
      });
      continue;
    }

    for (let sIdx = 0; sIdx < segs.length; sIdx++) {
      const seg = segs[sIdx];

      // Leading invisible spacer run (e.g. 12 blank cells before `|N2` on Casa 2 rows)
      if (seg.isSpacer) {
        let remaining = seg.cells.length;
        // Emit invisible spacer bars matching exact nominal bar widths so N2 aligns vertically under N1!
        while (remaining > 0) {
          const chunk = Math.min(remaining, nominalCellsPerBar);
          const scale = Math.round((chunk / nominalCellsPerBar) * 100) / 100;
          measures.push({
            id: genId('m'),
            leftBarline: 'invisible',
            rightBarline: 'invisible',
            widthScale: Math.abs(scale - 1) > 0.03 ? scale : undefined,
            slots: [{ id: genId('slot'), beat: 1, rawText: '' }],
            annotations: [],
          });
          remaining -= chunk;
        }
        continue;
      }

      const cells = seg.cells;
      const firstCell = cells[0];
      const lastCell = cells[cells.length - 1];

      // Handle time signature change
      const tsCell = cells.find((c) => c.ts !== undefined);
      let midSongTs: TimeSignature | undefined;
      if (tsCell?.ts) {
        if (!sawFirstRealBar) {
          activeTs = { ...tsCell.ts };
        } else if (
          tsCell.ts.beats !== activeTs.beats ||
          tsCell.ts.beatType !== activeTs.beatType
        ) {
          activeTs = { ...tsCell.ts };
          midSongTs = { ...tsCell.ts };
        }
      }
      sawFirstRealBar = true;

      // Determine barlines
      const hasExplicitLeft = Boolean(firstCell.left);
      const hasExplicitRight = Boolean(lastCell.right);
      const leftBarline: LeftBarline = hasExplicitLeft
        ? mapLeftBarline(firstCell.left)
        : 'single';
      const rightBarline: RightBarline = hasExplicitRight
        ? mapRightBarline(lastCell.right)
        : 'single';

      // Section & Volta
      const section = cells.find((c) => c.section)?.section;
      const rawVolta = cells.find((c) => c.volta !== undefined)?.volta;
      let volta: 1 | 2 | 3 | 4 | undefined;
      let voltaLabel: string | undefined;
      if (rawVolta === '0') {
        volta = 1;
        voltaLabel = '';
      } else if (rawVolta === '1' || rawVolta === '2' || rawVolta === '3' || rawVolta === '4') {
        volta = Number(rawVolta) as 1 | 2 | 3 | 4;
      }

      // Navigation symbols
      const navMarkers: NavMarker[] = [];
      let navJumpPosition: 'above' | 'below' | undefined;
      let repeatCount: number | undefined;

      if (cells.some((c) => c.segno)) navMarkers.push('segno');
      if (cells.some((c) => c.coda)) navMarkers.push('coda');
      if (cells.some((c) => c.toCoda)) navMarkers.push('to-coda');
      if (cells.some((c) => c.end)) navMarkers.push('end');

      const hasLeadingSym = navMarkers.includes('segno') || navMarkers.includes('coda');

      // Staff text annotations & text directives (`<3x>`, `<D.S. al Coda>`, `<D.C. al Fine>`, etc.)
      const annotations: TextAnnotation[] = [];
      for (let cIdx = 0; cIdx < cells.length; cIdx++) {
        const cell = cells[cIdx];
        for (const t of cell.texts) {
          const parsed = parseIrealStaffText(t.raw, hasLeadingSym);
          if (!parsed) continue;

          if (parsed.repeatCount && rightBarline === 'repeat-end') {
            repeatCount = parsed.repeatCount;
            continue;
          }

          if (parsed.navJump) {
            if (!navMarkers.includes(parsed.navJump)) {
              navMarkers.push(parsed.navJump);
            }
            if (parsed.position === 'below') {
              navJumpPosition = 'below';
            }
            continue;
          }

          // If N0 custom volta has a short label like "1. 2. 3." right at start, put it inside voltaLabel!
          if (
            rawVolta === '0' &&
            voltaLabel === '' &&
            cIdx === 0 &&
            /^[1-9][\d.,\s-]{0,12}$/.test(parsed.text)
          ) {
            voltaLabel = parsed.text;
            continue;
          }

          annotations.push({
            id: genId('ann'),
            text: parsed.text,
            position: parsed.position,
            fontScale: parsed.fontScale,
          });
        }
      }

      // Check for 1-bar (`x`) or 2-bar (`r`) repeat symbols
      const hasOneBarRepeat = cells.some((c) => c.kind === 'x');
      const hasTwoBarRepeat = cells.some((c) => c.kind === 'r');

      let repeatSymbol: 'one-bar' | 'two-bar' | undefined;
      if (hasTwoBarRepeat) {
        repeatSymbol = 'two-bar';
      } else if (hasOneBarRepeat) {
        repeatSymbol = 'one-bar';
      }

      // Build BeatSlots matching the cell positions cleanly
      const slotCount = Math.max(cells.length, 1);
      const beatsPerBar = Math.max(1, activeTs.beats);
      const slots: BeatSlot[] = [];

      if (repeatSymbol) {
        // Preserve any secondary chord attached to `x` (e.g. `x(W/D)` in Seu Balancê!)
        const altCell = cells.find((c) => c.alt);
        const fermataCell = cells.find((c) => c.fermata);
        for (let b = 0; b < beatsPerBar; b++) {
          slots.push({
            id: genId('slot'),
            beat: b + 1,
            rawText: '',
            secondaryChord: b === 0 ? altCell?.alt : undefined,
            fermata: b === 0 && fermataCell ? true : undefined,
          });
        }
      } else {
        // Map each cell proportionally onto beats [1 .. beatsPerBar + 1)
        const targetCount = Math.max(slotCount, beatsPerBar);
        if (slotCount === beatsPerBar || slotCount > beatsPerBar) {
          for (let ci = 0; ci < slotCount; ci++) {
            const c = cells[ci];
            const beatVal = Number((1 + (ci * beatsPerBar) / slotCount).toFixed(2));
            let rawText = '';
            if (c.kind === 'chord' && c.text) rawText = c.text;
            else if (c.kind === 'n') rawText = 'N.C.';
            else if (c.kind === 'p') rawText = '/';

            slots.push({
              id: genId('slot'),
              beat: beatVal,
              rawText,
              secondaryChord: c.alt,
              fermata: c.fermata || undefined,
              small: c.small && rawText.length > 0 ? true : undefined,
            });
          }
        } else {
          // Fewer cells than beatsPerBar (e.g. 2 cells inside a 4/4 measure -> beats 1 and 3)
          for (let bi = 0; bi < targetCount; bi++) {
            slots.push({ id: genId('slot'), beat: bi + 1, rawText: '' });
          }
          for (let ci = 0; ci < slotCount; ci++) {
            const c = cells[ci];
            const targetIdx = Math.min(
              targetCount - 1,
              Math.round((ci * targetCount) / slotCount),
            );
            let rawText = '';
            if (c.kind === 'chord' && c.text) rawText = c.text;
            else if (c.kind === 'n') rawText = 'N.C.';
            else if (c.kind === 'p') rawText = '/';

            slots[targetIdx] = {
              ...slots[targetIdx],
              rawText,
              secondaryChord: c.alt ?? slots[targetIdx].secondaryChord,
              fermata: c.fermata || slots[targetIdx].fermata || undefined,
              small: (c.small && rawText.length > 0) || slots[targetIdx].small || undefined,
            };
          }
        }
      }

      // Compute widthScale relative to nominalCellsPerBar (only set if non-1.0)
      const widthScaleRaw = Math.round((cells.length / nominalCellsPerBar) * 100) / 100;
      const widthScale = Math.abs(widthScaleRaw - 1.0) > 0.03 ? widthScaleRaw : undefined;

      measures.push({
        id: genId('m'),
        section,
        leftBarline,
        rightBarline,
        repeatCount,
        volta,
        voltaLabel,
        navMarkers: navMarkers.length > 0 ? navMarkers : undefined,
        navJumpPosition,
        repeatSymbol,
        timeSignature: midSongTs,
        widthScale,
        slots,
        annotations,
      });
    }

    // Apply row-level vertical spacing to the first measure of this visual row
    if (rowSpaceAbove !== undefined && measures[rowStartMeasureIdx]) {
      measures[rowStartMeasureIdx].spaceAbove = rowSpaceAbove;
    }

    // Force explicit line break at the end of every iReal 16-cell row so rows NEVER reflow unexpectedly!
    if (measures.length > rowStartMeasureIdx) {
      measures[measures.length - 1].lineBreakAfter = true;
    }
  }

  // Clear redundant trailing lineBreakAfter on the very last measure
  if (measures.length > 0) {
    measures[measures.length - 1].lineBreakAfter = undefined;
  }

  const now = Date.now();
  return {
    id: genId('song'),
    setlistId,
    order,
    meta: {
      title: raw.title || 'Sem Título',
      composer: raw.composer,
      arranger: '',
      genre: raw.style || 'Samba',
      key: normalizeIrealKey(raw.key),
      bpm: raw.bpm > 0 ? raw.bpm : undefined,
      timeSignature: initialTs,
      barsPerSystem,
      chordStyle: 'ireal',
      autoCapitalize: true,
      // Respect iReal Pro's exact 16-cell row breaks instead of auto-breaking again on mid-row sections
      breakOnSection: false,
    },
    measures:
      measures.length > 0
        ? measures
        : [
            {
              id: genId('m'),
              slots: [{ id: genId('slot'), beat: 1, rawText: '' }],
              annotations: [],
            },
          ],
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Parses an iReal Pro `.html` file or `irealb://` / `irealbook://` URL directly into
 * a standard `CifraBundleFile`, ready for `importCifraBundle` (preserving playlists & ordering!).
 */
export function parseIrealToCifraBundle(rawText: string): CifraBundleFile {
  const payload = parseIrealInput(rawText);
  const isPlaylist = Boolean(payload.playlistName) || payload.songs.length > 1;
  const setlistId = genId('setlist');

  const songs: SongDocument[] = payload.songs.map((s, idx) =>
    convertIrealSongToDocument(s, setlistId, idx),
  );

  const setlists: Setlist[] = isPlaylist
    ? [
        {
          id: setlistId,
          name: payload.playlistName || 'Importado do iReal Pro',
          order: 0,
          collapsed: false,
          entries: songs.map((s) => ({ songId: s.id })),
        },
      ]
    : [];

  return {
    format: 'cifra-bundle',
    version: 1,
    exportedAt: new Date().toISOString(),
    kind: isPlaylist ? 'setlist' : 'song',
    setlists,
    songs,
  };
}
