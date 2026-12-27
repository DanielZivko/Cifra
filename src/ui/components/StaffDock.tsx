import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Delete,
  Layers,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  KeySignatureMode,
  PitchStep,
  RhythmDuration,
  StaffPitch,
} from '../../core/model/types';
import { resolveStaffSelection, useCifraStore } from '../../store/useCifraStore';
import { getEffectiveTimeSignature } from '../../core/model/defaults';
import { getSongWrittenKey } from '../../core/chord/chordEngine';
import { measureCapacityInQuarterBeats } from '../../core/render/rhythmRenderer';
import {
  formatPitchLabel,
  isSamePitch,
  resolveOssiaKeySignature,
  staffEventQuarterBeats,
} from '../../core/staff/staffEngine';

const CUSTOM_KEY_CHOICES = [
  'C', 'G', 'D', 'A', 'E', 'B', 'F#',
  'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb',
  'Am', 'Em', 'Bm', 'F#m', 'C#m',
  'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm',
];

const WHITE_STEPS: readonly PitchStep[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

interface BlackKeySpec {
  posInOctave: number;
  sharpStep: PitchStep;
  flatStep: PitchStep;
}

const BLACK_KEYS_IN_OCTAVE: readonly BlackKeySpec[] = [
  { posInOctave: 1, sharpStep: 'C', flatStep: 'D' },
  { posInOctave: 2, sharpStep: 'D', flatStep: 'E' },
  { posInOctave: 4, sharpStep: 'F', flatStep: 'G' },
  { posInOctave: 5, sharpStep: 'G', flatStep: 'A' },
  { posInOctave: 6, sharpStep: 'A', flatStep: 'B' },
];

function formatBeatNum(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
}

/** Crisp musical note figure SVG icon for each rhythmic duration */
const DurationIcon: React.FC<{ duration: RhythmDuration }> = ({ duration }) => {
  switch (duration) {
    case 'whole':
      return (
        <svg viewBox="0 0 22 22" className="h-[17px] w-[17px]" fill="none" stroke="currentColor">
          <ellipse cx="11" cy="12" rx="5.2" ry="3.4" strokeWidth="1.9" />
        </svg>
      );
    case 'half':
      return (
        <svg viewBox="0 0 22 22" className="h-[17px] w-[17px]" fill="none" stroke="currentColor" strokeLinecap="round">
          <ellipse cx="8.8" cy="15.5" rx="3.9" ry="2.6" strokeWidth="1.75" transform="rotate(-18 8.8 15.5)" />
          <line x1="12.3" y1="14.7" x2="12.3" y2="3.8" strokeWidth="1.65" />
        </svg>
      );
    case 'quarter':
      return (
        <svg viewBox="0 0 22 22" className="h-[17px] w-[17px]" fill="none" stroke="currentColor" strokeLinecap="round">
          <ellipse cx="8.8" cy="15.5" rx="3.9" ry="2.6" fill="currentColor" stroke="none" transform="rotate(-18 8.8 15.5)" />
          <line x1="12.2" y1="14.7" x2="12.2" y2="3.8" strokeWidth="1.65" />
        </svg>
      );
    case 'eighth':
      return (
        <svg viewBox="0 0 22 22" className="h-[17px] w-[17px]" fill="none" stroke="currentColor" strokeLinecap="round">
          <ellipse cx="8.2" cy="15.8" rx="3.7" ry="2.5" fill="currentColor" stroke="none" transform="rotate(-18 8.2 15.8)" />
          <line x1="11.5" y1="15" x2="11.5" y2="3.6" strokeWidth="1.65" />
          <path d="M 11.5 3.8 C 15.8 5.2 16.8 8.4 14.5 11.2" strokeWidth="1.75" />
        </svg>
      );
    case 'sixteenth':
      return (
        <svg viewBox="0 0 22 22" className="h-[17px] w-[17px]" fill="none" stroke="currentColor" strokeLinecap="round">
          <ellipse cx="8.0" cy="16.0" rx="3.6" ry="2.4" fill="currentColor" stroke="none" transform="rotate(-18 8.0 16.0)" />
          <line x1="11.2" y1="15.2" x2="11.2" y2="3.2" strokeWidth="1.65" />
          <path d="M 11.2 3.4 C 15.5 4.7 16.5 7.5 14.4 9.8" strokeWidth="1.65" />
          <path d="M 11.2 7.2 C 15.5 8.5 16.5 11.2 14.4 13.4" strokeWidth="1.65" />
        </svg>
      );
  }
};

const TrebleClefIcon: React.FC = () => (
  <svg viewBox="0 0 18 22" className="h-[16px] w-[14px]" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M 10.2 14.2 C 7.2 14.2 6.8 11.4 9.6 10.6 C 12.2 10.0 12.8 13.2 10.6 15.0 C 7.6 17.0 4.6 14.0 5.6 10.4 C 6.6 7.0 11.4 4.8 10.4 2.2 C 9.4 0.8 8.0 2.6 8.6 5.2 L 9.8 17.6 C 10.0 19.4 7.8 19.8 7.2 18.6" />
    <circle cx="7.4" cy="18.3" r="1.05" fill="currentColor" stroke="none" />
  </svg>
);

const BassClefIcon: React.FC = () => (
  <svg viewBox="0 0 18 22" className="h-[16px] w-[14px]" fill="none" stroke="currentColor" strokeLinecap="round">
    <circle cx="5.2" cy="8.2" r="1.7" fill="currentColor" stroke="none" />
    <path d="M 5.0 8.0 C 5.2 4.2 11.4 4.0 11.4 8.8 C 11.4 13.6 7.4 16.4 3.8 17.6" strokeWidth="1.75" />
    <circle cx="14.2" cy="6.8" r="1.15" fill="currentColor" stroke="none" />
    <circle cx="14.2" cy="11.2" r="1.15" fill="currentColor" stroke="none" />
  </svg>
);

const PianoToggleIcon: React.FC = () => (
  <svg viewBox="0 0 22 18" className="h-[15px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.35">
    <rect x="1.5" y="2" width="19" height="14" rx="2" />
    <line x1="6.25" y1="2" x2="6.25" y2="16" strokeWidth="1" opacity="0.7" />
    <line x1="11" y1="2" x2="11" y2="16" strokeWidth="1" opacity="0.7" />
    <line x1="15.75" y1="2" x2="15.75" y2="16" strokeWidth="1" opacity="0.7" />
    <rect x="4.8" y="2" width="2.8" height="8" fill="currentColor" stroke="none" />
    <rect x="9.6" y="2" width="2.8" height="8" fill="currentColor" stroke="none" />
    <rect x="14.4" y="2" width="2.8" height="8" fill="currentColor" stroke="none" />
  </svg>
);

const DURATION_ITEMS: Array<{ id: RhythmDuration; keyHint: string; title: string }> = [
  { id: 'whole', keyHint: '1', title: 'Semibreve (tecla 1)' },
  { id: 'half', keyHint: '2', title: 'Mínima (tecla 2)' },
  { id: 'quarter', keyHint: '3', title: 'Semínima (tecla 3)' },
  { id: 'eighth', keyHint: '4', title: 'Colcheia (tecla 4)' },
  { id: 'sixteenth', keyHint: '5', title: 'Semicolcheia (tecla 5)' },
];

export const StaffDock: React.FC = () => {
  const staffEdit = useCifraStore((s) => s.staffEdit);
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);

  const closeStaffEdit = useCifraStore((s) => s.closeStaffEdit);
  const stepStaffCursor = useCifraStore((s) => s.stepStaffCursor);
  const selectAllStaffPassage = useCifraStore((s) => s.selectAllStaffPassage);
  const setStaffDuration = useCifraStore((s) => s.setStaffDuration);
  const toggleStaffDotted = useCifraStore((s) => s.toggleStaffDotted);
  const toggleStaffTriplet = useCifraStore((s) => s.toggleStaffTriplet);
  const toggleStaffChordStackMode = useCifraStore((s) => s.toggleStaffChordStackMode);
  const toggleStaffMuted = useCifraStore((s) => s.toggleStaffMuted);
  const toggleStaffVirtualPiano = useCifraStore((s) => s.toggleStaffVirtualPiano);
  const shiftStaffPianoOctave = useCifraStore((s) => s.shiftStaffPianoOctave);
  const inputStaffNote = useCifraStore((s) => s.inputStaffNote);
  const inputStaffRest = useCifraStore((s) => s.inputStaffRest);
  const setSelectedStaffAccidental = useCifraStore((s) => s.setSelectedStaffAccidental);
  const toggleSelectedStaffTie = useCifraStore((s) => s.toggleSelectedStaffTie);
  const toggleSelectedStaffArticulation = useCifraStore((s) => s.toggleSelectedStaffArticulation);
  const backspaceStaffEvent = useCifraStore((s) => s.backspaceStaffEvent);
  const setStaffClef = useCifraStore((s) => s.setStaffClef);
  const setStaffKeySignatureMode = useCifraStore((s) => s.setStaffKeySignatureMode);
  const setStaffOctaveShift = useCifraStore((s) => s.setStaffOctaveShift);
  const transposeActiveOssiaOctave = useCifraStore((s) => s.transposeActiveOssiaOctave);
  const setStaffStartOffset = useCifraStore((s) => s.setStaffStartOffset);
  const deleteOssiaMeasure = useCifraStore((s) => s.deleteOssiaMeasure);

  const [isNarrowPhone, setIsNarrowPhone] = useState<boolean>(
    () => typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth < 640,
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      setIsNarrowPhone(window.innerWidth > 0 && window.innerWidth < 640);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  if (!staffEdit) return null;

  const song = songs.find((s) => s.id === activeSongId) ?? songs[0];
  if (!song) return null;
  const measure = song.measures[staffEdit.measureIndex];
  if (!measure) return null;

  const ossia = measure.ossia ?? {
    clef: 'treble' as const,
    keySignatureMode: 'auto' as const,
    events: [],
  };

  const resolvedSel = resolveStaffSelection(song, staffEdit);
  const hasExplicitSel = resolvedSel.events.length > 0;
  const isMultiMeasureSel = resolvedSel.kind === 'measures';

  const ts = getEffectiveTimeSignature(song.measures, song.meta.timeSignature, staffEdit.measureIndex);
  const capQ = measureCapacityInQuarterBeats(ts);
  const startOffsetQ = Math.max(0, ossia.startBeatOffset ?? 0);
  const usedQ =
    startOffsetQ +
    ossia.events.reduce((acc, ev) => acc + staffEventQuarterBeats(ev, capQ), 0);
  const beatUnitQ = 4 / (ts.beatType || 4);
  const startBeatDisplay = 1 + startOffsetQ / beatUnitQ;
  const stepQ = 0.5;

  const songKeyLabel = getSongWrittenKey(song).label;
  const keySig = resolveOssiaKeySignature(ossia, songKeyLabel);

  const selectedEv =
    staffEdit.selectedEventIndex !== null
      ? ossia.events[staffEdit.selectedEventIndex] ?? null
      : ossia.events.length > 0
        ? ossia.events[ossia.events.length - 1]
        : null;

  const activePitches: StaffPitch[] =
    staffEdit.selectedEventIndex !== null && !staffEdit.selection && selectedEv && !selectedEv.isRest
      ? selectedEv.pitches
      : [];

  const selectionSummary = isMultiMeasureSel
    ? `${resolvedSel.measureIndices.length} comp.`
    : resolvedSel.events.length > 1
      ? `${resolvedSel.events.length} notas`
      : null;

  const octaveActionScopeLabel = isMultiMeasureSel
    ? `${resolvedSel.measureIndices.length} compasso(s) selecionado(s)`
    : resolvedSel.events.length === 1
      ? 'nota selecionada'
      : resolvedSel.events.length > 1
        ? `${resolvedSel.events.length} notas selecionadas`
        : 'trecho da pauta';

  const hasSoundingTarget = hasExplicitSel
    ? resolvedSel.events.some(({ measureIndex, eventIndex }) => {
        const ev = song.measures[measureIndex]?.ossia?.events[eventIndex];
        return Boolean(ev && !ev.isRest && ev.pitches.length > 0);
      })
    : Boolean(selectedEv && !selectedEv.isRest && selectedEv.pitches.length > 0);

  // Render 1 roomy touch-playable octave (7 white keys) on narrow smartphones (< 640px),
  // and 2 full octaves (14 white keys) on tablets and desktop viewports!
  const octaves = isNarrowPhone
    ? [staffEdit.pianoBaseOctave]
    : [staffEdit.pianoBaseOctave, staffEdit.pianoBaseOctave + 1];
  const totalWhiteKeys = octaves.length * 7;

  const pillCls =
    'rounded-md px-1.5 py-1 text-[11px] font-medium transition select-none whitespace-nowrap';
  const iconBtnCls =
    'relative flex h-7 min-w-[28px] items-center justify-center rounded-lg px-1.5 transition select-none active:scale-95';

  return (
    <section
      data-testid="staff-dock"
      aria-label="Editor de Pauta Ocasional"
      className="z-30 flex flex-col gap-1.5 rounded-2xl bg-[#252525]/98 px-3 py-2 text-neutral-100 shadow-2xl ring-1 ring-amber-400/35 backdrop-blur"
    >
      {/* Row 1: Left controls scroll smoothly on narrow phones; essential right actions stay pinned & always 1-tap reachable */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-1 flex-nowrap overflow-x-auto md:flex-wrap md:overflow-visible [@media(max-height:520px)]:flex-nowrap [@media(max-height:520px)]:overflow-x-auto items-center gap-1.5">
          <button
            type="button"
            data-testid="staff-select-all-btn"
            title="Selecionar todo o trecho contíguo da pauta (Ctrl/Cmd+A)"
            onClick={selectAllStaffPassage}
            className="rounded-md bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/30 transition"
          >
            C.{staffEdit.measureIndex + 1}
          </button>
          <span className="rounded-md bg-[#333333] px-1.5 py-0.5 font-mono text-[10.5px] text-neutral-300">
            {formatBeatNum(usedQ)}/{formatBeatNum(capQ)}t
          </span>

          {selectionSummary ? (
            <span
              data-testid="staff-selection-badge"
              className="rounded-md bg-amber-500/25 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-200 ring-1 ring-amber-400/40"
            >
              {selectionSummary} sel.
            </span>
          ) : activePitches.length > 0 ? (
            <span
              data-testid="staff-selected-pitches"
              className="rounded-md bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-amber-200"
            >
              {activePitches.map(formatPitchLabel).join(' · ')}
            </span>
          ) : null}

          {/* Clef icon toggle */}
          <div className="flex items-center rounded-lg bg-[#1d1d1d] p-0.5 ring-1 ring-white/10">
            <button
              type="button"
              data-testid="staff-clef-treble"
              aria-label="Clave de Sol"
              title="Clave de Sol"
              onClick={() => setStaffClef('treble')}
              className={`flex h-6 w-7 items-center justify-center rounded-md transition ${
                ossia.clef === 'treble'
                  ? 'bg-amber-500 text-neutral-950'
                  : 'text-neutral-300 hover:bg-white/10'
              }`}
            >
              <TrebleClefIcon />
            </button>
            <button
              type="button"
              data-testid="staff-clef-bass"
              aria-label="Clave de Fá"
              title="Clave de Fá"
              onClick={() => setStaffClef('bass')}
              className={`flex h-6 w-7 items-center justify-center rounded-md transition ${
                ossia.clef === 'bass'
                  ? 'bg-amber-500 text-neutral-950'
                  : 'text-neutral-300 hover:bg-white/10'
              }`}
            >
              <BassClefIcon />
            </button>
          </div>

          {/* Key signature mode */}
          <div className="flex items-center gap-0.5 rounded-lg bg-[#1d1d1d] p-0.5 ring-1 ring-white/10">
            {(
              [
                { id: 'auto' as KeySignatureMode, label: songKeyLabel, title: `Herdar armadura do tom da música (${songKeyLabel})` },
                { id: 'none' as KeySignatureMode, label: '♮', title: 'Sem armadura (apenas acidentes ocorrentes)' },
                { id: 'custom' as KeySignatureMode, label: '♯♭', title: 'Armadura personalizada para este trecho' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`staff-keysig-${opt.id}`}
                title={opt.title}
                onClick={() =>
                  setStaffKeySignatureMode(
                    opt.id,
                    opt.id === 'custom' ? ossia.customKey ?? songKeyLabel : undefined,
                  )
                }
                className={`${pillCls} ${
                  ossia.keySignatureMode === opt.id
                    ? 'bg-amber-500 text-neutral-950 font-semibold'
                    : 'text-neutral-300 hover:bg-white/10'
                }`}
              >
                {opt.label}
              </button>
            ))}
            {ossia.keySignatureMode === 'custom' && (
              <select
                aria-label="Armadura personalizada"
                data-testid="staff-keysig-custom-select"
                value={ossia.customKey ?? songKeyLabel}
                onChange={(e) => setStaffKeySignatureMode('custom', e.target.value)}
                className="rounded bg-[#323232] px-1.5 py-0.5 text-[11px] font-semibold text-amber-200 outline-none"
              >
                {CUSTOM_KEY_CHOICES.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* 8va / 8vb + Quick ±8ª (respects active selection!) */}
          <div className="flex items-center gap-0.5 rounded-lg bg-[#1d1d1d] p-0.5 ring-1 ring-white/10">
            <button
              type="button"
              data-testid="staff-oct-8vb"
              title="Marcação 8vb (soa 1 oitava abaixo)"
              onClick={() => setStaffOctaveShift(ossia.octaveShift === -1 ? 0 : -1)}
              className={`${pillCls} ${
                ossia.octaveShift === -1
                  ? 'bg-amber-500 text-neutral-950 font-semibold'
                  : 'text-neutral-300 hover:bg-white/10'
              }`}
            >
              8vb
            </button>
            <button
              type="button"
              data-testid="staff-oct-8va"
              title="Marcação 8va (soa 1 oitava acima)"
              onClick={() => setStaffOctaveShift(ossia.octaveShift === 1 ? 0 : 1)}
              className={`${pillCls} ${
                ossia.octaveShift === 1
                  ? 'bg-amber-500 text-neutral-950 font-semibold'
                  : 'text-neutral-300 hover:bg-white/10'
              }`}
            >
              8va
            </button>
            <span className="mx-0.5 h-4 w-px bg-white/10" />
            <button
              type="button"
              data-testid="staff-transpose-oct-down"
              title={`Descer 1 oitava (${octaveActionScopeLabel}) · Shift+↓`}
              onClick={() => transposeActiveOssiaOctave(-1)}
              className={`${pillCls} text-neutral-200 hover:bg-amber-500 hover:text-neutral-950`}
            >
              −8ª
            </button>
            <button
              type="button"
              data-testid="staff-transpose-oct-up"
              title={`Subir 1 oitava (${octaveActionScopeLabel}) · Shift+↑`}
              onClick={() => transposeActiveOssiaOctave(1)}
              className={`${pillCls} text-neutral-200 hover:bg-amber-500 hover:text-neutral-950`}
            >
              +8ª
            </button>
          </div>

          {/* Start beat offset stepper */}
          <div
            title="Tempo inicial no compasso (preenche pausas automáticas antes)"
            className="flex items-center gap-0.5 rounded-lg bg-[#1d1d1d] px-1 py-0.5 ring-1 ring-white/10"
          >
            <button
              type="button"
              data-testid="staff-start-prev"
              aria-label="Recuar tempo inicial"
              disabled={startOffsetQ <= 1e-4}
              onClick={() => setStaffStartOffset(startOffsetQ - stepQ)}
              className="flex h-5 w-5 items-center justify-center rounded bg-[#323232] text-xs font-bold text-neutral-200 hover:bg-amber-500 hover:text-neutral-950 disabled:opacity-35"
            >
              −
            </button>
            <span className="min-w-[26px] text-center font-mono text-[10.5px] font-semibold text-amber-300">
              T.{formatBeatNum(startBeatDisplay)}
            </span>
            <button
              type="button"
              data-testid="staff-start-next"
              aria-label="Avançar tempo inicial"
              disabled={startOffsetQ >= Math.max(0, capQ - 0.25) - 1e-4}
              onClick={() => setStaffStartOffset(startOffsetQ + stepQ)}
              className="flex h-5 w-5 items-center justify-center rounded bg-[#323232] text-xs font-bold text-neutral-200 hover:bg-amber-500 hover:text-neutral-950 disabled:opacity-35"
            >
              +
            </button>
          </div>
        </div>

        {/* Right icon actions: Piano toggle, Mute, Backspace, Delete, Close — always pinned visible */}
        <div className="flex shrink-0 items-center gap-1 border-l border-white/10 pl-1.5 md:border-l-0 md:pl-0">
          <button
            type="button"
            data-testid="staff-piano-toggle-btn"
            aria-label={staffEdit.showVirtualPiano ? 'Ocultar piano virtual' : 'Mostrar piano virtual'}
            aria-pressed={staffEdit.showVirtualPiano}
            title={staffEdit.showVirtualPiano ? 'Ocultar piano virtual' : 'Mostrar piano virtual'}
            onClick={toggleStaffVirtualPiano}
            className={`${iconBtnCls} ${
              staffEdit.showVirtualPiano
                ? 'bg-amber-500 text-neutral-950 ring-1 ring-amber-300'
                : 'bg-[#343434] text-neutral-200 hover:bg-white/15'
            }`}
          >
            <PianoToggleIcon />
          </button>
          <button
            type="button"
            data-testid="staff-mute-btn"
            aria-label={staffEdit.muted ? 'Ativar som' : 'Silenciar som'}
            title={staffEdit.muted ? 'Ativar som ao inserir notas' : 'Silenciar preview sonoro'}
            onClick={toggleStaffMuted}
            className={`${iconBtnCls} ${
              staffEdit.muted
                ? 'bg-[#333333] text-neutral-400 hover:bg-white/15'
                : 'bg-amber-500/20 text-amber-300 hover:bg-amber-500/30'
            }`}
          >
            {staffEdit.muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            data-testid="staff-backspace-btn"
            aria-label="Apagar nota selecionada"
            title={hasExplicitSel ? 'Apagar notas selecionadas (Backspace)' : 'Apagar última nota (Backspace)'}
            onClick={backspaceStaffEvent}
            className={`${iconBtnCls} bg-[#343434] text-neutral-200 hover:bg-white/15`}
          >
            <Delete className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="staff-delete-bar-btn"
            aria-label="Excluir pauta ou seleção"
            title={
              isMultiMeasureSel
                ? `Excluir pauta de ${resolvedSel.measureIndices.length} compasso(s) selecionado(s)`
                : resolvedSel.events.length > 0
                  ? 'Excluir notas selecionadas (Delete)'
                  : 'Excluir pauta deste compasso (Shift+Del)'
            }
            onClick={() => deleteOssiaMeasure()}
            className={`${iconBtnCls} bg-[#343434] text-rose-300 hover:bg-rose-500/20`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="staff-close-btn"
            aria-label="Fechar Modo Pauta"
            title="Fechar Modo Pauta (Esc)"
            onClick={closeStaffEdit}
            className={`${iconBtnCls} bg-[#383838] text-neutral-200 hover:bg-white/20`}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Row 2: Durations & modifiers scroll smoothly on narrow phones; Chord-Stack & < > steppers stay pinned visible */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-1 flex-nowrap overflow-x-auto md:flex-wrap md:overflow-visible [@media(max-height:520px)]:flex-nowrap [@media(max-height:520px)]:overflow-x-auto items-center gap-1">
          {/* 5 Rhythmic Figures (icon-only + subtle corner key-hint 1..5) */}
          {DURATION_ITEMS.map((item) => {
            const active = staffEdit.activeDuration === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`staff-dur-${item.id}`}
                aria-label={item.title}
                title={item.title}
                onClick={() => setStaffDuration(item.id)}
                className={`${iconBtnCls} w-8 ${
                  active
                    ? 'bg-amber-500 text-neutral-950 shadow-sm'
                    : 'bg-[#343434] text-neutral-100 hover:bg-white/15'
                }`}
              >
                <DurationIcon duration={item.id} />
                <span className="pointer-events-none absolute right-0.5 top-0 font-mono text-[8px] leading-none opacity-60">
                  {item.keyHint}
                </span>
              </button>
            );
          })}

          <span className="mx-0.5 h-5 w-px bg-white/10" />

          {/* Dot (.) */}
          <button
            type="button"
            data-testid="staff-dot-btn"
            aria-label="Ponto de aumento"
            title="Ponto de aumento (.)"
            onClick={toggleStaffDotted}
            className={`${iconBtnCls} w-7 ${
              staffEdit.activeDotted
                ? 'bg-amber-500 text-neutral-950'
                : 'bg-[#343434] text-neutral-100 hover:bg-white/15'
            }`}
          >
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor">
              <ellipse cx="7.2" cy="11.2" rx="3.2" ry="2.2" transform="rotate(-18 7.2 11.2)" />
              <circle cx="14.2" cy="11.2" r="1.8" />
            </svg>
          </button>

          {/* Triplet (3 bracket) */}
          <button
            type="button"
            data-testid="staff-triplet-btn"
            aria-label="Tercina"
            title="Tercina — 3 notas no tempo de 2 (Ctrl+3)"
            onClick={toggleStaffTriplet}
            className={`${iconBtnCls} w-8 ${
              staffEdit.activeTriplet
                ? 'bg-amber-500 text-neutral-950'
                : 'bg-[#343434] text-neutral-100 hover:bg-white/15'
            }`}
          >
            <svg viewBox="0 0 24 18" className="h-4 w-5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
              <path d="M 2.5 11.5 L 2.5 7.5 L 7.5 7.5" />
              <path d="M 16.5 7.5 L 21.5 7.5 L 21.5 11.5" />
              <text x="12" y="11" textAnchor="middle" fill="currentColor" stroke="none" fontSize="9.5" fontWeight="700" fontFamily="system-ui, sans-serif">
                3
              </text>
            </svg>
          </button>

          {/* Rest (quarter rest glyph) */}
          <button
            type="button"
            data-testid="staff-rest-btn"
            aria-label="Pausa"
            title={hasExplicitSel ? 'Transformar seleção em pausa (0 ou R)' : 'Inserir pausa (0 ou R)'}
            onClick={inputStaffRest}
            className={`${iconBtnCls} w-7 bg-[#343434] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950`}
          >
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M 8.5 3.2 L 12 7.2 L 8.2 10.4 L 11.8 13.8 Q 8.2 13.2 8.5 15.6 Q 8.8 17.2 10.8 17.5" />
            </svg>
          </button>

          {/* Tie (arc) */}
          <button
            type="button"
            data-testid="staff-tie-btn"
            aria-label="Ligadura"
            title="Ligadura de prolongamento (T)"
            disabled={!hasSoundingTarget}
            onClick={toggleSelectedStaffTie}
            className={`${iconBtnCls} w-7 ${
              selectedEv?.tieToNext
                ? 'bg-amber-500 text-neutral-950'
                : 'bg-[#343434] text-neutral-100 hover:bg-white/15'
            } disabled:opacity-35`}
          >
            <svg viewBox="0 0 22 18" className="h-4 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M 3.5 12 Q 11 4.5 18.5 12" />
            </svg>
          </button>

          {/* Staccato (notehead + dot below) */}
          <button
            type="button"
            data-testid="staff-staccato-btn"
            aria-label="Staccato"
            title="Staccato (S)"
            disabled={!hasSoundingTarget}
            onClick={() => toggleSelectedStaffArticulation('staccato')}
            className={`${iconBtnCls} w-7 ${
              selectedEv?.articulations?.includes('staccato')
                ? 'bg-amber-500 text-neutral-950'
                : 'bg-[#343434] text-neutral-100 hover:bg-white/15'
            } disabled:opacity-35`}
          >
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor">
              <ellipse cx="10" cy="8.2" rx="3.4" ry="2.3" transform="rotate(-18 10 8.2)" />
              <circle cx="10" cy="14.6" r="1.65" />
            </svg>
          </button>

          {/* Accent (>) */}
          <button
            type="button"
            data-testid="staff-accent-btn"
            aria-label="Acento"
            title="Acento (>)"
            disabled={!hasSoundingTarget}
            onClick={() => toggleSelectedStaffArticulation('accent')}
            className={`${iconBtnCls} w-7 ${
              selectedEv?.articulations?.includes('accent')
                ? 'bg-amber-500 text-neutral-950'
                : 'bg-[#343434] text-neutral-100 hover:bg-white/15'
            } disabled:opacity-35`}
          >
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M 5 6.2 L 15 10 L 5 13.8" />
            </svg>
          </button>

          <span className="mx-0.5 h-5 w-px bg-white/10" />

          {/* Accidentals: ♭ ♮ ♯ */}
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              data-testid="staff-acc-flat"
              aria-label="Bemol"
              title="Bemol (−)"
              disabled={!hasSoundingTarget}
              onClick={() => setSelectedStaffAccidental(-1)}
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#343434] text-sm font-bold text-neutral-100 hover:bg-amber-500 hover:text-neutral-950 disabled:opacity-35"
            >
              ♭
            </button>
            <button
              type="button"
              data-testid="staff-acc-natural"
              aria-label="Bequadro"
              title="Bequadro (= ou N)"
              disabled={!hasSoundingTarget}
              onClick={() => setSelectedStaffAccidental(0)}
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#343434] text-sm font-bold text-neutral-100 hover:bg-amber-500 hover:text-neutral-950 disabled:opacity-35"
            >
              ♮
            </button>
            <button
              type="button"
              data-testid="staff-acc-sharp"
              aria-label="Sustenido"
              title="Sustenido (# ou +)"
              disabled={!hasSoundingTarget}
              onClick={() => setSelectedStaffAccidental(1)}
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#343434] text-sm font-bold text-neutral-100 hover:bg-amber-500 hover:text-neutral-950 disabled:opacity-35"
            >
              ♯
            </button>
          </div>
        </div>

        {/* Chord Stack icon toggle + Cursor Navigation — always pinned visible */}
        <div className="flex shrink-0 items-center gap-1.5 border-l border-white/10 pl-1.5 md:border-l-0 md:pl-0">
          <button
            type="button"
            data-testid="staff-chord-stack-btn"
            aria-label="Modo Acorde (empilhar notas)"
            aria-pressed={staffEdit.chordStackMode}
            title="Modo Acorde: empilha notas na mesma haste (ou segure Shift + nota)"
            onClick={toggleStaffChordStackMode}
            className={`${iconBtnCls} w-8 ${
              staffEdit.chordStackMode
                ? 'bg-amber-500 text-neutral-950 shadow-sm ring-1 ring-amber-300'
                : 'bg-[#343434] text-neutral-200 hover:bg-white/15'
            }`}
          >
            <Layers className="h-4 w-4" />
          </button>

          <div className="flex items-center gap-0.5 rounded-lg bg-[#1d1d1d] p-0.5 ring-1 ring-white/10">
            <button
              type="button"
              data-testid="staff-step-prev"
              aria-label="Evento anterior"
              title="Evento anterior (← · Shift+← para estender seleção)"
              onClick={(e) => stepStaffCursor(-1, e.shiftKey)}
              className="flex h-6 w-6 items-center justify-center rounded text-neutral-300 hover:bg-white/10"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="staff-step-next"
              aria-label="Próximo evento"
              title="Próximo evento (→ · Shift+→ para estender seleção)"
              onClick={(e) => stepStaffCursor(1, e.shiftKey)}
              className="flex h-6 w-6 items-center justify-center rounded text-neutral-300 hover:bg-white/10"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Row 3: Collapsible 2-Octave Virtual Piano (hidden by default!) */}
      {staffEdit.showVirtualPiano && (
        <div className="flex items-stretch gap-1.5 pt-0.5">
          <button
            type="button"
            data-testid="staff-piano-oct-down"
            title="Descer oitava do piano virtual"
            disabled={staffEdit.pianoBaseOctave <= 1}
            onClick={() => shiftStaffPianoOctave(-1)}
            className="flex w-9 shrink-0 flex-col items-center justify-center rounded-lg bg-[#303030] text-[10px] font-semibold text-neutral-300 hover:bg-white/15 disabled:opacity-35"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>C{staffEdit.pianoBaseOctave}</span>
          </button>

          <div
            data-testid="staff-virtual-piano"
            data-octaves={octaves.length}
            className={`relative flex ${isNarrowPhone ? 'h-[84px]' : 'h-[62px] [@media(max-height:520px)]:h-[52px]'} flex-1 select-none overflow-hidden rounded-lg bg-[#171717] p-[2px] ring-1 ring-white/15`}
          >
            {/* 14 White Keys */}
            {octaves.flatMap((oct) =>
              WHITE_STEPS.map((step) => {
                const pitch: StaffPitch = { step, alter: 0, octave: oct };
                const isSelectedKey = activePitches.some((p) => isSamePitch(p, pitch));
                return (
                  <button
                    key={`${step}${oct}`}
                    type="button"
                    data-testid={`piano-key-${step}${oct}`}
                    onClick={(e) => inputStaffNote(pitch, e.shiftKey)}
                    className={`relative flex flex-1 flex-col items-center justify-end rounded-b-[4px] border-r border-neutral-300 pb-1 text-[9.5px] font-semibold transition active:scale-[0.98] ${
                      isSelectedKey
                        ? 'bg-amber-300 text-neutral-950'
                        : 'bg-[#f6f6f6] text-neutral-500 hover:bg-amber-100'
                    }`}
                  >
                    <span>{step === 'C' ? `C${oct}` : step}</span>
                  </button>
                );
              }),
            )}

            {/* 10 Black Keys */}
            {octaves.flatMap((oct, octIdx) =>
              BLACK_KEYS_IN_OCTAVE.map((bk) => {
                const preferFlat = keySig.preferFlat;
                const pitch: StaffPitch = preferFlat
                  ? { step: bk.flatStep, alter: -1, octave: oct }
                  : { step: bk.sharpStep, alter: 1, octave: oct };
                const isSelectedKey = activePitches.some(
                  (p) =>
                    isSamePitch(p, { step: bk.sharpStep, alter: 1, octave: oct }) ||
                    isSamePitch(p, { step: bk.flatStep, alter: -1, octave: oct }),
                );
                const whiteOffset = octIdx * 7 + bk.posInOctave;
                const leftPct = (whiteOffset / totalWhiteKeys) * 100;
                const widthPct = (0.64 / totalWhiteKeys) * 100;
                const label = preferFlat ? `${bk.flatStep}♭` : `${bk.sharpStep}♯`;
                return (
                  <button
                    key={`${bk.sharpStep}#${oct}`}
                    type="button"
                    data-testid={`piano-key-${bk.sharpStep}s${oct}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      inputStaffNote(pitch, e.shiftKey);
                    }}
                    style={{
                      left: `calc(${leftPct.toFixed(3)}% - ${(widthPct / 2).toFixed(3)}%)`,
                      width: `${widthPct.toFixed(3)}%`,
                    }}
                    className={`absolute top-[2px] z-10 flex h-[58%] items-end justify-center rounded-b-[4px] pb-1 text-[8px] font-semibold shadow-md transition active:scale-[0.97] ${
                      isSelectedKey
                        ? 'bg-amber-500 text-neutral-950 ring-1 ring-amber-200'
                        : 'bg-[#1c1c1c] text-neutral-400 hover:bg-[#333333] hover:text-amber-200'
                    }`}
                  >
                    <span className={isNarrowPhone ? 'inline' : 'hidden sm:inline'}>{label}</span>
                  </button>
                );
              }),
            )}
          </div>

          <button
            type="button"
            data-testid="staff-piano-oct-up"
            title="Subir oitava do piano virtual"
            disabled={staffEdit.pianoBaseOctave >= (isNarrowPhone ? 6 : 5)}
            onClick={() => shiftStaffPianoOctave(1)}
            className="flex w-9 shrink-0 flex-col items-center justify-center rounded-lg bg-[#303030] text-[10px] font-semibold text-neutral-300 hover:bg-white/15 disabled:opacity-35"
          >
            <ChevronRight className="h-3.5 w-3.5" />
            <span>B{octaves[octaves.length - 1]}</span>
          </button>
        </div>
      )}
    </section>
  );
};
