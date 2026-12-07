import type { Measure, NavMarker } from '../model/types';

export type NavJumpMarker =
  | 'ds'
  | 'dc'
  | 'ds-al-coda'
  | 'dc-al-coda'
  | 'ds-al-fine'
  | 'dc-al-fine';

export const NAV_JUMP_MARKERS: NavJumpMarker[] = [
  'ds',
  'dc',
  'ds-al-coda',
  'dc-al-coda',
  'ds-al-fine',
  'dc-al-fine',
];

export interface ParsedNavJumpText {
  leading: string;
  boldPrefix: string;
  trailing: string;
  marker: NavJumpMarker;
  repeatCount: number;
}

export interface ParsedRepeatCountText {
  leading: string;
  boldPrefix: string;
  trailing: string;
  repeatCount: number;
}

const NAV_JUMP_RE =
  /^(\s*)(D\.?\s*[SC]\.?(?:\s+al\s+(?:Coda|Fine))?(?:\s*\(?\s*([2-9]|[1-9]\d)\s*x\s*\)?)?(?:\s+al\s+(?:Coda|Fine))?)(?=$|\s|[,;:\-\(\.])([\s\S]*)$/i;

const REPEAT_COUNT_RE =
  /^(\s*)(\(?\s*([2-9]|[1-9]\d)\s*x\s*\)?)(?=$|\s|[,;:\-\(\.])([\s\S]*)$/i;

/**
 * Recognizes musical jump directives at the start of an editable text annotation:
 * e.g. "D.C. al Coda", "D.C Al Coda (sem bateria)", "D.S. 2x", "D.S. al Fine (3x) - só voz".
 */
export function parseNavJumpText(text: string): ParsedNavJumpText | null {
  const m = text.match(NAV_JUMP_RE);
  if (!m) return null;

  const leading = m[1] ?? '';
  const boldPrefix = m[2] ?? '';
  const countStr = m[3];
  const trailing = m[4] ?? '';

  const lower = boldPrefix.toLowerCase();
  const isDc = /^d\.?\s*c/.test(lower);
  const hasCoda = /al\s+coda/.test(lower);
  const hasFine = /al\s+fine/.test(lower);

  let marker: NavJumpMarker;
  if (isDc) {
    marker = hasCoda ? 'dc-al-coda' : hasFine ? 'dc-al-fine' : 'dc';
  } else {
    marker = hasCoda ? 'ds-al-coda' : hasFine ? 'ds-al-fine' : 'ds';
  }

  const repeatCount = countStr ? Math.max(2, parseInt(countStr, 10) || 2) : 1;

  return {
    leading,
    boldPrefix,
    trailing,
    marker,
    repeatCount,
  };
}

/**
 * Recognizes repeat counts like "2x", "3x", "4x", "5x", "(3x)" at the start of an editable text annotation.
 */
export function parseRepeatCountText(text: string): ParsedRepeatCountText | null {
  const m = text.match(REPEAT_COUNT_RE);
  if (!m) return null;

  const leading = m[1] ?? '';
  const boldPrefix = m[2] ?? '';
  const countNum = parseInt(m[3] ?? '2', 10);
  const trailing = m[4] ?? '';

  if (!Number.isFinite(countNum) || countNum < 2) return null;

  return {
    leading,
    boldPrefix,
    trailing,
    repeatCount: countNum,
  };
}

export function formatNavJumpText(marker: NavJumpMarker, repeatCount = 1): string {
  const rep = repeatCount > 1 ? ` (${repeatCount}x)` : '';
  switch (marker) {
    case 'ds':
      return `D.S.${rep}`;
    case 'dc':
      return `D.C.${rep}`;
    case 'ds-al-coda':
      return `D.S. al Coda${rep}`;
    case 'dc-al-coda':
      return `D.C. al Coda${rep}`;
    case 'ds-al-fine':
      return `D.S. al Fine${rep}`;
    case 'dc-al-fine':
      return `D.C. al Fine${rep}`;
  }
}

/**
 * Synchronizes a measure's functional `navMarkers` / `navRepeatCount` / `repeatCount`
 * from its editable text annotations whenever the user edits or deletes text on the sheet.
 */
export function syncMeasureFormFromAnnotations(
  m: Measure,
  options: { hadJumpAnnotation?: boolean; hadRepeatAnnotation?: boolean } = {},
): void {
  let foundJump: ParsedNavJumpText | null = null;
  let foundRepeat: ParsedRepeatCountText | null = null;

  for (const ann of m.annotations) {
    if (!foundJump) {
      const parsed = parseNavJumpText(ann.text);
      if (parsed) foundJump = parsed;
    }
    if (m.rightBarline === 'repeat-end' && !foundRepeat) {
      const parsedRep = parseRepeatCountText(ann.text);
      if (parsedRep) foundRepeat = parsedRep;
    }
  }

  if (foundJump) {
    const withoutJumps = (m.navMarkers ?? []).filter(
      (x) => !NAV_JUMP_MARKERS.includes(x as NavJumpMarker),
    );
    m.navMarkers = [...withoutJumps, foundJump.marker as NavMarker];
    m.navRepeatCount = foundJump.repeatCount > 1 ? foundJump.repeatCount : undefined;
  } else if (options.hadJumpAnnotation) {
    const withoutJumps = (m.navMarkers ?? []).filter(
      (x) => !NAV_JUMP_MARKERS.includes(x as NavJumpMarker),
    );
    m.navMarkers = withoutJumps.length > 0 ? withoutJumps : undefined;
    m.navRepeatCount = undefined;
  }

  if (m.rightBarline === 'repeat-end') {
    if (foundRepeat) {
      m.repeatCount = foundRepeat.repeatCount;
    } else if (options.hadRepeatAnnotation) {
      m.repeatCount = undefined;
    }
  }
}
