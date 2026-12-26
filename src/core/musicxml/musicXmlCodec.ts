import type {
  AudioLinkConfig,
  BeatSlot,
  ChordStyle,
  Measure,
  NavMarker,
  SongDocument,
  TextAnnotation,
  TimeSignature,
} from '../model/types';
import { createSlotsForTimeSignature, genId } from '../model/defaults';
import { getEffectiveSongBpm } from '../sync/beatSyncEngine';
import { parseChord } from '../chord/chordEngine';

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function accidentalToAlter(acc?: '#' | 'b' | ''): number {
  if (acc === '#') return 1;
  if (acc === 'b') return -1;
  return 0;
}

function alterToAccidental(alter: number): '#' | 'b' | '' {
  if (alter > 0) return '#';
  if (alter < 0) return 'b';
  return '';
}

function inferMusicXmlKind(quality: string): string {
  const q = quality.trim();
  if (!q) return 'major';
  if (/^(?:m|min|-)$/.test(q)) return 'minor';
  if (/^(?:m7|min7|-7)$/.test(q)) return 'minor-seventh';
  if (/^(?:m6|min6|-6)$/.test(q)) return 'minor-sixth';
  if (/^(?:m9|min9|-9)$/.test(q)) return 'minor-ninth';
  if (/^(?:maj7|Δ7|7M|\^7|M7)$/.test(q)) return 'major-seventh';
  if (/^(?:maj9|Δ9|7M\(9\))$/.test(q)) return 'major-ninth';
  if (/^6$/.test(q)) return 'major-sixth';
  if (/^7$/.test(q)) return 'dominant';
  if (/^9$/.test(q)) return 'dominant-ninth';
  if (/^13$/.test(q)) return 'dominant-13th';
  if (/^(?:7sus|7sus4|sus4|sus)$/.test(q)) return 'suspended-fourth';
  if (/^sus2$/.test(q)) return 'suspended-second';
  if (/^(?:ø|ø7|m7b5|m7\(b5\)|-7b5|-7\(b5\)|h7?)$/i.test(q)) return 'half-diminished';
  if (/^(?:dim7|°7|o7)$/i.test(q)) return 'diminished-seventh';
  if (/^(?:dim|°|o)$/i.test(q)) return 'diminished';
  if (/^(?:aug|\+)$/i.test(q)) return 'augmented';
  if (/^(?:aug7|\+7|7\+)$/i.test(q)) return 'augmented-seventh';
  return 'other';
}

function kindToSuffix(kind: string, kindText?: string | null): string {
  if (kindText !== undefined && kindText !== null && kindText.trim() !== '') {
    return kindText;
  }
  switch (kind) {
    case 'major':
      return '';
    case 'minor':
      return '-';
    case 'minor-seventh':
      return '-7';
    case 'minor-sixth':
      return '-6';
    case 'minor-ninth':
      return '-9';
    case 'major-seventh':
      return 'Δ7';
    case 'major-ninth':
      return 'Δ9';
    case 'major-sixth':
      return '6';
    case 'dominant':
      return '7';
    case 'dominant-ninth':
      return '9';
    case 'dominant-13th':
      return '13';
    case 'suspended-fourth':
      return '7sus';
    case 'suspended-second':
      return 'sus2';
    case 'half-diminished':
      return 'ø';
    case 'diminished-seventh':
      return '°7';
    case 'diminished':
      return '°';
    case 'augmented':
      return '+';
    case 'augmented-seventh':
      return '+7';
    case 'none':
      return 'N.C.';
    default:
      return '';
  }
}

/**
 * Exports a SongDocument into standards-compliant MusicXML 4.0 (.musicxml)
 * compatible with MuseScore, Dorico, Finale, and Sibelius, while losslessly
 * preserving free-form chords, audio links, and BeatSyncMap inside <miscellaneous>.
 */
export function exportToMusicXml(song: SongDocument): string {
  const { meta, measures, audio } = song;
  const divisions = 24; // cleanly divides halves, thirds, quarters
  const beats = meta.timeSignature.beats;
  const beatType = meta.timeSignature.beatType;

  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
  );
  lines.push('<score-partwise version="4.0">');

  // Work & Identification
  lines.push('  <work>');
  lines.push(`    <work-title>${escXml(meta.title || 'Sem Título')}</work-title>`);
  lines.push('  </work>');
  lines.push('  <identification>');
  if (meta.composer) {
    lines.push(`    <creator type="composer">${escXml(meta.composer)}</creator>`);
  }
  if (meta.arranger) {
    lines.push(`    <creator type="arranger">${escXml(meta.arranger)}</creator>`);
  }
  lines.push('    <encoding>');
  lines.push('      <software>Cifra</software>');
  lines.push(`      <encoding-date>${new Date(song.updatedAt).toISOString().slice(0, 10)}</encoding-date>`);
  lines.push('    </encoding>');
  lines.push('    <miscellaneous>');
  lines.push(`      <miscellaneous-field name="genre">${escXml(meta.genre)}</miscellaneous-field>`);
  const effectiveBpm = getEffectiveSongBpm(song).bpm;
  if (effectiveBpm && effectiveBpm > 0) {
    lines.push(`      <miscellaneous-field name="cifra-bpm">${effectiveBpm}</miscellaneous-field>`);
  }
  lines.push(`      <miscellaneous-field name="cifra-bars-per-system">${meta.barsPerSystem}</miscellaneous-field>`);
  if (meta.measureWidthScale && meta.measureWidthScale !== 1) {
    lines.push(`      <miscellaneous-field name="cifra-measure-width-scale">${meta.measureWidthScale}</miscellaneous-field>`);
  }
  lines.push(`      <miscellaneous-field name="cifra-chord-style">${escXml(meta.chordStyle)}</miscellaneous-field>`);
  lines.push(`      <miscellaneous-field name="cifra-break-on-section">${meta.breakOnSection ? '1' : '0'}</miscellaneous-field>`);
  if (audio) {
    lines.push(`      <miscellaneous-field name="cifra-audio-json">${escXml(JSON.stringify(audio))}</miscellaneous-field>`);
  }
  // Store exact raw measure slot fidelity map for 100% lossless round-trip of arbitrary strings & widths
  const rawOverlay = measures.map((m) => ({
    lineBreakAfter: m.lineBreakAfter,
    pageBreakAfter: m.pageBreakAfter,
    widthScale: m.widthScale || undefined,
    spaceAbove: m.spaceAbove || undefined,
    slots: m.slots.map((s) => ({
      beat: s.beat,
      rawText: s.rawText,
      fermata: s.fermata || undefined,
      diamond: s.diamond || undefined,
      breakHit: s.breakHit || undefined,
      small: s.small || undefined,
    })),
  }));
  lines.push(`      <miscellaneous-field name="cifra-raw-slots-json">${escXml(JSON.stringify(rawOverlay))}</miscellaneous-field>`);
  lines.push('    </miscellaneous>');
  lines.push('  </identification>');

  // Part list
  lines.push('  <part-list>');
  lines.push('    <score-part id="P1">');
  lines.push('      <part-name>Chords</part-name>');
  lines.push('    </score-part>');
  lines.push('  </part-list>');

  lines.push('  <part id="P1">');

  let prevVolta: number | undefined;
  let activeTs: TimeSignature = { beats, beatType };

  measures.forEach((m, idx) => {
    const num = idx + 1;
    const hasMidSongTs = idx > 0 && m.timeSignature !== undefined;
    if (m.timeSignature) {
      activeTs = { ...m.timeSignature };
    }
    const curMeasureDuration = Math.round(activeTs.beats * (4 / activeTs.beatType) * divisions);
    lines.push(`    <measure number="${num}">`);

    // Left barline / Repeat start / Volta start
    const needsLeftBarline =
      m.leftBarline === 'repeat-start' ||
      m.leftBarline === 'double' ||
      m.volta !== undefined;
    if (needsLeftBarline) {
      lines.push('      <barline location="left">');
      if (m.leftBarline === 'repeat-start') {
        lines.push('        <bar-style>heavy-light</bar-style>');
        lines.push('        <repeat direction="forward"/>');
      } else if (m.leftBarline === 'double') {
        lines.push('        <bar-style>light-light</bar-style>');
      }
      if (m.volta !== undefined) {
        lines.push(`        <ending number="${m.volta}" type="start">${m.volta}.</ending>`);
        prevVolta = m.volta;
      }
      lines.push('      </barline>');
    }

    // Attributes on Measure 1, mid-song time signature changes, or measure-style for % / //
    if (idx === 0 || hasMidSongTs || m.repeatSymbol) {
      lines.push('      <attributes>');
      if (idx === 0) {
        lines.push(`        <divisions>${divisions}</divisions>`);
        lines.push('        <key><fifths>0</fifths></key>');
        lines.push('        <time>');
        lines.push(`          <beats>${activeTs.beats}</beats>`);
        lines.push(`          <beat-type>${activeTs.beatType}</beat-type>`);
        lines.push('        </time>');
        lines.push('        <clef><sign>G</sign><line>2</line></clef>');
      } else if (hasMidSongTs && m.timeSignature) {
        lines.push('        <time>');
        lines.push(`          <beats>${m.timeSignature.beats}</beats>`);
        lines.push(`          <beat-type>${m.timeSignature.beatType}</beat-type>`);
        lines.push('        </time>');
      }
      if (m.repeatSymbol === 'one-bar') {
        lines.push('        <measure-style><measure-repeat type="start">1</measure-repeat></measure-style>');
      } else if (m.repeatSymbol === 'two-bar') {
        lines.push('        <measure-style><measure-repeat type="start">2</measure-repeat></measure-style>');
      }
      lines.push('      </attributes>');
    }

    // Standard MusicXML tempo element on measure 1
    if (idx === 0 && effectiveBpm && effectiveBpm > 0) {
      lines.push(`      <sound tempo="${effectiveBpm}"/>`);
    }

    // Rehearsal section badge ([A], [B], [In], ...)
    if (m.section) {
      lines.push('      <direction placement="above">');
      lines.push('        <direction-type>');
      lines.push(`          <rehearsal>${escXml(m.section)}</rehearsal>`);
      lines.push('        </direction-type>');
      lines.push('      </direction>');
    }

    // Navigation markers (Segno, Coda, To Coda, D.S., D.C., Fine, END)
    if (m.navMarkers && m.navMarkers.length > 0) {
      for (const marker of m.navMarkers) {
        lines.push('      <direction placement="above">');
        lines.push('        <direction-type>');
        if (marker === 'segno') {
          lines.push('          <segno/>');
        } else if (marker === 'coda') {
          lines.push('          <coda/>');
        } else {
          const textMap: Record<string, string> = {
            'to-coda': 'To Coda',
            'ds-al-coda': 'D.S. al Coda',
            'dc-al-coda': 'D.C. al Coda',
            'ds-al-fine': 'D.S. al Fine',
            'dc-al-fine': 'D.C. al Fine',
            fine: 'Fine',
            end: 'END',
          };
          lines.push(`          <words>${escXml(textMap[marker] ?? marker)}</words>`);
        }
        lines.push('        </direction-type>');
        lines.push('      </direction>');
      }
    }

    // Free text annotations (Ctrl+T)
    for (const ann of m.annotations) {
      lines.push(`      <direction placement="${ann.position}">`);
      lines.push('        <direction-type>');
      lines.push(`          <words>${escXml(ann.text)}</words>`);
      lines.push('        </direction-type>');
      lines.push('      </direction>');
    }

    // Chords / Harmony across beat slots
    if (!m.repeatSymbol) {
      for (const slot of m.slots) {
        const raw = slot.rawText.trim();
        if (!raw) continue;
        const offsetDivs = Math.round((slot.beat - 1) * (4 / activeTs.beatType) * divisions);
        const parsed = parseChord(raw);

        if (parsed.isNoChord) {
          lines.push('      <harmony>');
          lines.push('        <root><root-step>C</root-step></root>');
          lines.push('        <kind text="N.C.">none</kind>');
          if (offsetDivs > 0) lines.push(`        <offset>${offsetDivs}</offset>`);
          lines.push('      </harmony>');
        } else if (parsed.isChord && parsed.isEmptyRoot && parsed.bassRoot) {
          // w/G -> slash-only harmony
          lines.push('      <harmony>');
          lines.push(`        <root><root-step>${parsed.bassRoot}</root-step></root>`);
          lines.push(`        <kind text="/${escXml(parsed.bassRoot + (parsed.bassAccidental ?? ''))}">other</kind>`);
          lines.push('        <bass>');
          lines.push(`          <bass-step>${parsed.bassRoot}</bass-step>`);
          const bAlt = accidentalToAlter(parsed.bassAccidental);
          if (bAlt !== 0) lines.push(`          <bass-alter>${bAlt}</bass-alter>`);
          lines.push('        </bass>');
          if (offsetDivs > 0) lines.push(`        <offset>${offsetDivs}</offset>`);
          lines.push('      </harmony>');
        } else if (parsed.isChord && !parsed.isEmptyRoot && parsed.root) {
          lines.push('      <harmony>');
          lines.push('        <root>');
          lines.push(`          <root-step>${parsed.root}</root-step>`);
          const rAlt = accidentalToAlter(parsed.accidental);
          if (rAlt !== 0) lines.push(`          <root-alter>${rAlt}</root-alter>`);
          lines.push('        </root>');
          const kind = inferMusicXmlKind(parsed.quality ?? '');
          const kindText = parsed.quality ? ` text="${escXml(parsed.quality)}"` : '';
          lines.push(`        <kind${kindText}>${kind}</kind>`);
          if (parsed.bassRoot) {
            lines.push('        <bass>');
            lines.push(`          <bass-step>${parsed.bassRoot}</bass-step>`);
            const bAlt = accidentalToAlter(parsed.bassAccidental);
            if (bAlt !== 0) lines.push(`          <bass-alter>${bAlt}</bass-alter>`);
            lines.push('        </bass>');
          }
          if (offsetDivs > 0) lines.push(`        <offset>${offsetDivs}</offset>`);
          lines.push('      </harmony>');
        } else if (!parsed.isEmptyRoot) {
          // Arbitrary free-form text inside chord slot
          lines.push('      <direction placement="above">');
          lines.push('        <direction-type>');
          lines.push(`          <words>${escXml(raw)}</words>`);
          lines.push('        </direction-type>');
          if (offsetDivs > 0) lines.push(`        <offset>${offsetDivs}</offset>`);
          lines.push('      </direction>');
        }
      }
    }

    // Standard slash/rest filler note so MuseScore/Dorico compute measure duration properly
    lines.push('      <note>');
    lines.push('        <rest measure="yes"/>');
    lines.push(`        <duration>${curMeasureDuration}</duration>`);
    lines.push('        <voice>1</voice>');
    lines.push('      </note>');

    // Right barline / Repeat end / Volta stop
    const closesVolta =
      prevVolta !== undefined &&
      (m.rightBarline === 'repeat-end' ||
        idx === measures.length - 1 ||
        measures[idx + 1]?.volta !== undefined ||
        measures[idx + 1]?.section !== undefined);

    const needsRightBarline =
      m.rightBarline === 'repeat-end' ||
      m.rightBarline === 'double' ||
      m.rightBarline === 'final' ||
      closesVolta;

    if (needsRightBarline) {
      lines.push('      <barline location="right">');
      if (m.rightBarline === 'repeat-end') {
        lines.push('        <bar-style>light-heavy</bar-style>');
        if (closesVolta && prevVolta !== undefined) {
          lines.push(`        <ending number="${prevVolta}" type="stop"/>`);
          prevVolta = undefined;
        }
        const timesAttr = m.repeatCount && m.repeatCount > 2 ? ` times="${m.repeatCount}"` : '';
        lines.push(`        <repeat direction="backward"${timesAttr}/>`);
      } else {
        if (m.rightBarline === 'final') {
          lines.push('        <bar-style>light-heavy</bar-style>');
        } else if (m.rightBarline === 'double') {
          lines.push('        <bar-style>light-light</bar-style>');
        }
        if (closesVolta && prevVolta !== undefined) {
          lines.push(`        <ending number="${prevVolta}" type="discontinue"/>`);
          prevVolta = undefined;
        }
      }
      lines.push('      </barline>');
    }

    lines.push('    </measure>');
  });

  lines.push('  </part>');
  lines.push('</score-partwise>');
  return lines.join('\n');
}

/**
 * Imports a MusicXML (.musicxml / .xml) file (from Cifra, MuseScore, Dorico, Finale, iReal)
 * into a native SongDocument.
 */
export function importFromMusicXml(
  xmlText: string,
  setlistId: string,
  order = 0,
): SongDocument {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    throw new Error('Arquivo MusicXML inválido.');
  }

  const getText = (parent: ParentNode, selector: string): string =>
    parent.querySelector(selector)?.textContent?.trim() ?? '';

  const title =
    getText(doc, 'work > work-title') ||
    getText(doc, 'movement-title') ||
    'Música Importada';

  let composer = '';
  let arranger = '';
  doc.querySelectorAll('identification > creator').forEach((el) => {
    const type = el.getAttribute('type');
    if (type === 'composer') composer = el.textContent?.trim() ?? '';
    if (type === 'arranger') arranger = el.textContent?.trim() ?? '';
  });

  const miscMap = new Map<string, string>();
  doc.querySelectorAll('identification > miscellaneous > miscellaneous-field').forEach((el) => {
    const name = el.getAttribute('name');
    if (name) miscMap.set(name, el.textContent?.trim() ?? '');
  });

  const genre = miscMap.get('genre') ?? '';
  const bpmFromMisc = Number(miscMap.get('cifra-bpm'));
  const soundTempoAttr = Number(doc.querySelector('sound[tempo]')?.getAttribute('tempo') ?? '');
  const bpm =
    Number.isFinite(bpmFromMisc) && bpmFromMisc > 0
      ? Math.round(bpmFromMisc)
      : Number.isFinite(soundTempoAttr) && soundTempoAttr > 0
        ? Math.round(soundTempoAttr)
        : undefined;
  const chordStyle = (miscMap.get('cifra-chord-style') as ChordStyle | undefined) ?? 'ireal';
  const breakOnSection = miscMap.get('cifra-break-on-section') !== '0';

  let audio: AudioLinkConfig | undefined;
  const audioJson = miscMap.get('cifra-audio-json');
  if (audioJson) {
    try {
      audio = JSON.parse(audioJson) as AudioLinkConfig;
    } catch {
      audio = undefined;
    }
  }

  let rawOverlay: Array<{
    lineBreakAfter?: boolean;
    pageBreakAfter?: boolean;
    widthScale?: number;
    spaceAbove?: 1 | 2 | 3;
    slots: Array<{
      beat: number;
      rawText: string;
      fermata?: boolean;
      diamond?: boolean;
      breakHit?: 1 | 2 | 3;
      small?: boolean;
    }>;
  }> | null = null;
  const rawOverlayJson = miscMap.get('cifra-raw-slots-json');
  if (rawOverlayJson) {
    try {
      rawOverlay = JSON.parse(rawOverlayJson);
    } catch {
      rawOverlay = null;
    }
  }

  const firstPart = doc.querySelector('part');
  const measureEls = firstPart ? Array.from(firstPart.querySelectorAll(':scope > measure')) : [];

  let divisions = 24;
  let ts: TimeSignature = { beats: 4, beatType: 4 };
  const firstAttr = measureEls[0]?.querySelector('attributes');
  if (firstAttr) {
    const divStr = getText(firstAttr, 'divisions');
    if (divStr && Number(divStr) > 0) divisions = Number(divStr);
    const bStr = getText(firstAttr, 'time > beats');
    const btStr = getText(firstAttr, 'time > beat-type');
    if (bStr && btStr) {
      ts = { beats: Math.max(1, Number(bStr)), beatType: Math.max(1, Number(btStr)) };
    }
  }

  const barsPerSystem =
    Number(miscMap.get('cifra-bars-per-system')) || (ts.beats === 2 && ts.beatType === 4 ? 8 : 4);
  const measureWidthScaleRaw = Number(miscMap.get('cifra-measure-width-scale'));
  const measureWidthScale =
    Number.isFinite(measureWidthScaleRaw) && measureWidthScaleRaw > 0
      ? measureWidthScaleRaw
      : undefined;

  let runningTs: TimeSignature = { ...ts };

  const measures: Measure[] = measureEls.map((mEl, mIdx) => {
    let midSongTimeSig: TimeSignature | undefined;
    if (mIdx > 0) {
      const timeEl = mEl.querySelector('attributes > time');
      if (timeEl) {
        const mb = Number(getText(timeEl, 'beats'));
        const mbt = Number(getText(timeEl, 'beat-type'));
        if (mb > 0 && mbt > 0) {
          midSongTimeSig = { beats: mb, beatType: mbt };
          runningTs = { ...midSongTimeSig };
        }
      }
    }

    const slots: BeatSlot[] = createSlotsForTimeSignature(runningTs);
    const annotations: TextAnnotation[] = [];
    const navMarkers: NavMarker[] = [];

    let section: string | undefined;
    let leftBarline: Measure['leftBarline'] = mIdx === 0 ? 'double' : 'single';
    let rightBarline: Measure['rightBarline'] = 'single';
    let repeatCount: number | undefined;
    let volta: Measure['volta'];
    let repeatSymbol: Measure['repeatSymbol'];

    // Measure repeat (% or //)
    const mRep = mEl.querySelector('attributes > measure-style > measure-repeat');
    if (mRep && mRep.getAttribute('type') === 'start') {
      const span = Number(mRep.textContent?.trim() || '1');
      repeatSymbol = span >= 2 ? 'two-bar' : 'one-bar';
    }

    // Barlines & repeats & endings
    mEl.querySelectorAll(':scope > barline').forEach((bl) => {
      const loc = bl.getAttribute('location') ?? 'right';
      const style = getText(bl, 'bar-style');
      const rep = bl.querySelector('repeat');
      const ending = bl.querySelector('ending');

      if (loc === 'left') {
        if (rep?.getAttribute('direction') === 'forward') {
          leftBarline = 'repeat-start';
        } else if (style === 'light-light') {
          leftBarline = 'double';
        }
        if (ending?.getAttribute('type') === 'start') {
          const num = Number(ending.getAttribute('number'));
          if (num >= 1 && num <= 4) volta = num as 1 | 2 | 3 | 4;
        }
      } else {
        if (rep?.getAttribute('direction') === 'backward') {
          rightBarline = 'repeat-end';
          const times = Number(rep.getAttribute('times'));
          if (times > 2) repeatCount = times;
        } else if (style === 'light-heavy') {
          rightBarline = 'final';
        } else if (style === 'light-light') {
          rightBarline = 'double';
        }
      }
    });

    // Directions: rehearsal, segno, coda, nav text, free annotations
    const NAV_WORDS: Record<string, NavMarker> = {
      'to coda': 'to-coda',
      'd.s. al coda': 'ds-al-coda',
      'd.c. al coda': 'dc-al-coda',
      'd.s. al fine': 'ds-al-fine',
      'd.c. al fine': 'dc-al-fine',
      fine: 'fine',
      end: 'end',
    };

    mEl.querySelectorAll(':scope > direction').forEach((dir) => {
      const reh = dir.querySelector('direction-type > rehearsal');
      if (reh?.textContent?.trim()) {
        section = reh.textContent.trim();
        return;
      }
      if (dir.querySelector('direction-type > segno')) {
        navMarkers.push('segno');
        return;
      }
      if (dir.querySelector('direction-type > coda')) {
        navMarkers.push('coda');
        return;
      }
      const words = dir.querySelector('direction-type > words')?.textContent?.trim();
      if (words) {
        const nav = NAV_WORDS[words.toLowerCase()];
        if (nav) {
          navMarkers.push(nav);
        } else {
          const placement = dir.getAttribute('placement') === 'below' ? 'below' : 'above';
          annotations.push({ id: genId('ann'), text: words, position: placement });
        }
      }
    });

    // Restore lossless Cifra raw slots if present, otherwise reconstruct from <harmony>
    const overlay = rawOverlay?.[mIdx];
    if (overlay) {
      const restoredSlots: BeatSlot[] = overlay.slots.map((s) => ({
        id: genId('slot'),
        beat: s.beat,
        rawText: s.rawText,
        fermata: s.fermata,
        diamond: s.diamond,
        breakHit: s.breakHit,
        small: s.small,
      }));
      return {
        id: genId('m'),
        section,
        leftBarline,
        rightBarline,
        repeatCount,
        volta,
        navMarkers: navMarkers.length > 0 ? navMarkers : undefined,
        repeatSymbol,
        timeSignature: midSongTimeSig,
        lineBreakAfter: overlay.lineBreakAfter,
        pageBreakAfter: overlay.pageBreakAfter,
        widthScale: overlay.widthScale,
        spaceAbove: overlay.spaceAbove,
        slots: restoredSlots.length > 0 ? restoredSlots : slots,
        annotations,
      };
    }

    // Standard MusicXML <harmony> parsing (for files created in MuseScore, Dorico, Finale, etc.)
    const harmonies = Array.from(mEl.querySelectorAll(':scope > harmony'));
    harmonies.forEach((hEl, hIdx) => {
      const rootStep = getText(hEl, 'root > root-step');
      const rootAlter = Number(getText(hEl, 'root > root-alter') || '0');
      const kindEl = hEl.querySelector('kind');
      const kind = kindEl?.textContent?.trim() ?? 'major';
      const kindText = kindEl?.getAttribute('text');
      const bassStep = getText(hEl, 'bass > bass-step');
      const bassAlter = Number(getText(hEl, 'bass > bass-alter') || '0');
      const offsetStr = getText(hEl, 'offset');

      let chordStr = '';
      if (kind === 'none' || kindText === 'N.C.') {
        chordStr = 'N.C.';
      } else if (rootStep) {
        const suffix = kindToSuffix(kind, kindText);
        chordStr = `${rootStep}${alterToAccidental(rootAlter)}${suffix}`;
        if (bassStep) {
          chordStr += `/${bassStep}${alterToAccidental(bassAlter)}`;
        }
      }

      if (!chordStr) return;

      let beatIdx = hIdx;
      if (offsetStr) {
        const beatFloat = (Number(offsetStr) / divisions) * (runningTs.beatType / 4);
        beatIdx = Math.max(0, Math.min(slots.length - 1, Math.round(beatFloat)));
      }
      const targetSlot = slots[Math.min(beatIdx, slots.length - 1)];
      if (targetSlot) {
        targetSlot.rawText = chordStr;
      }
    });

    return {
      id: genId('m'),
      section,
      leftBarline,
      rightBarline,
      repeatCount,
      volta,
      navMarkers: navMarkers.length > 0 ? navMarkers : undefined,
      repeatSymbol,
      timeSignature: midSongTimeSig,
      slots,
      annotations,
    };
  });

  const now = Date.now();
  return {
    id: genId('song'),
    setlistId,
    order,
    meta: {
      title,
      composer,
      arranger,
      genre,
      bpm,
      timeSignature: ts,
      barsPerSystem,
      measureWidthScale,
      chordStyle,
      autoCapitalize: true,
      breakOnSection,
    },
    measures:
      measures.length > 0
        ? measures
        : [
            {
              id: genId('m'),
              leftBarline: 'double',
              rightBarline: 'double',
              slots: createSlotsForTimeSignature(ts),
              annotations: [],
            },
          ],
    audio,
    createdAt: now,
    updatedAt: now,
  };
}
