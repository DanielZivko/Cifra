import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Delete,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { RhythmDuration } from '../../core/model/types';
import { resolveRhythmSelection, useCifraStore } from '../../store/useCifraStore';
import { getEffectiveTimeSignature } from '../../core/model/defaults';
import {
  effectiveEventQuarterBeats,
  measureCapacityInQuarterBeats,
} from '../../core/render/rhythmRenderer';

function formatBeatNum(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

const RhythmFigureIcon: React.FC<{ duration: RhythmDuration }> = ({ duration }) => {
  switch (duration) {
    case 'whole':
      return (
        <svg viewBox="0 0 22 20" className="h-[17px] w-[19px]" fill="none" stroke="currentColor" strokeWidth="1.85">
          <ellipse cx="11" cy="10" rx="5.2" ry="3.4" />
        </svg>
      );
    case 'half':
      return (
        <svg viewBox="0 0 22 20" className="h-[17px] w-[19px]" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round">
          <line x1="11" y1="8.2" x2="11" y2="17" />
        </svg>
      );
    case 'quarter':
      return (
        <svg viewBox="0 0 22 20" className="h-[17px] w-[19px]" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round">
          <line x1="11" y1="3" x2="11" y2="17" />
        </svg>
      );
    case 'eighth':
      return (
        <svg viewBox="0 0 22 20" className="h-[17px] w-[19px]" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
          <line x1="9" y1="3.5" x2="9" y2="17" />
          <path d="M 9 3.5 Q 14.5 5 15.5 9.5" />
        </svg>
      );
    case 'sixteenth':
      return (
        <svg viewBox="0 0 22 20" className="h-[17px] w-[19px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <line x1="9" y1="3" x2="9" y2="17" />
          <path d="M 9 3 Q 14.5 4.5 15.5 8.5" />
          <path d="M 9 7.2 Q 14.5 8.7 15.5 12.7" />
        </svg>
      );
  }
};

const RHYTHM_DURATION_ITEMS: Array<{
  id: RhythmDuration;
  shortLabel: string;
  keyHint: string;
  title: string;
}> = [
  { id: 'whole', shortLabel: 'Breve', keyHint: '1', title: 'Breve / Semibreve (tecla 1)' },
  { id: 'half', shortLabel: 'Mín.', keyHint: '2', title: 'Mínima — 2 tempos (tecla 2)' },
  { id: 'quarter', shortLabel: 'Semín.', keyHint: '3', title: 'Semínima — 1 tempo (tecla 3)' },
  { id: 'eighth', shortLabel: 'Colch.', keyHint: '4', title: 'Colcheia — 1/2 tempo (tecla 4)' },
  { id: 'sixteenth', shortLabel: 'Semic.', keyHint: '5', title: 'Semicolcheia — 1/4 tempo (tecla 5)' },
];

function computeIsNarrowPortrait(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window.innerWidth;
  const h = window.innerHeight;
  return w > 0 && w < 640 && (h === 0 || h > 520);
}

export const RhythmDock: React.FC = () => {
  const rhythmEdit = useCifraStore((s) => s.rhythmEdit);
  const songs = useCifraStore((s) => s.songs);
  const activeSongId = useCifraStore((s) => s.activeSongId);

  const closeRhythmEdit = useCifraStore((s) => s.closeRhythmEdit);
  const selectAllRhythmEvents = useCifraStore((s) => s.selectAllRhythmEvents);
  const clearRhythmSelection = useCifraStore((s) => s.clearRhythmSelection);
  const toggleRhythmInsertMode = useCifraStore((s) => s.toggleRhythmInsertMode);
  const stepRhythmCursor = useCifraStore((s) => s.stepRhythmCursor);
  const setRhythmPosition = useCifraStore((s) => s.setRhythmPosition);
  const setRhythmStartOffset = useCifraStore((s) => s.setRhythmStartOffset);
  const inputRhythmFigure = useCifraStore((s) => s.inputRhythmFigure);
  const toggleSelectedRhythmDot = useCifraStore((s) => s.toggleSelectedRhythmDot);
  const toggleSelectedRhythmTie = useCifraStore((s) => s.toggleSelectedRhythmTie);
  const toggleSelectedRhythmRest = useCifraStore((s) => s.toggleSelectedRhythmRest);
  const backspaceRhythmEvent = useCifraStore((s) => s.backspaceRhythmEvent);
  const deleteRhythmAnnotation = useCifraStore((s) => s.deleteRhythmAnnotation);

  const [isNarrowPortrait, setIsNarrowPortrait] = useState<boolean>(computeIsNarrowPortrait);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsNarrowPortrait(computeIsNarrowPortrait());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  if (!rhythmEdit) return null;

  const song = songs.find((s) => s.id === activeSongId) ?? songs[0];
  if (!song) return null;
  const measure = song.measures[rhythmEdit.measureIndex];
  if (!measure) return null;

  const activeRhythmAnn = rhythmEdit.rhythmId
    ? measure.rhythmAnnotations?.find((r) => r.id === rhythmEdit.rhythmId)
    : undefined;
  const events = activeRhythmAnn?.events ?? [];
  const resolvedSel = resolveRhythmSelection(song, rhythmEdit);
  const hasExplicitSel = resolvedSel.events.length > 0;
  const isMultiSel = resolvedSel.events.length > 1;

  const ts = getEffectiveTimeSignature(
    song.measures,
    song.meta.timeSignature,
    rhythmEdit.measureIndex,
  );
  const capQ = measureCapacityInQuarterBeats(ts);
  const startOffsetQ = activeRhythmAnn
    ? Math.max(0, activeRhythmAnn.startBeatOffset ?? 0)
    : Math.max(0, rhythmEdit.startBeatOffset ?? 0);
  const startBeatDisplay = 1 + startOffsetQ * (Math.max(1, ts.beatType || 4) / 4);
  const usedQ = events.reduce(
    (acc, ev) => acc + effectiveEventQuarterBeats(ev.duration, ev.dotted, capQ),
    0,
  );
  const endQ = startOffsetQ + usedQ;
  const stepQ = 0.5 * (4 / Math.max(1, ts.beatType || 4));

  const inspectedEv = hasExplicitSel
    ? (() => {
        const first = resolvedSel.events[0];
        return (
          song.measures[first.measureIndex]?.rhythmAnnotations?.find(
            (r) => r.id === first.rhythmId,
          )?.events[first.eventIndex] ?? null
        );
      })()
    : events.length > 0
      ? events[events.length - 1]
      : null;

  const hasModifierTarget = hasExplicitSel || Boolean(inspectedEv);
  const hasSoundingTarget = hasExplicitSel
    ? resolvedSel.events.some((ref) => {
        const ev = song.measures[ref.measureIndex]?.rhythmAnnotations?.find(
          (r) => r.id === ref.rhythmId,
        )?.events[ref.eventIndex];
        return Boolean(ev && !ev.isRest);
      })
    : Boolean(inspectedEv && !inspectedEv.isRest);

  const selectedDuration =
    hasExplicitSel && !rhythmEdit.insertMode && inspectedEv ? inspectedEv.duration : null;

  const pillCls =
    'rounded-md px-1.5 py-1 text-[11px] font-medium transition select-none whitespace-nowrap cursor-pointer';
  const iconBtnCls =
    'relative flex h-8 min-w-[30px] items-center justify-center rounded-lg px-1.5 transition select-none active:scale-95 cursor-pointer';

  const selectionBadgeText = isMultiSel
    ? `${resolvedSel.events.length} figs sel.`
    : rhythmEdit.insertMode
      ? `Inserir · Fig. ${(rhythmEdit.selectedEventIndex ?? 0) + 1}`
      : `Editando fig. ${(rhythmEdit.selectedEventIndex ?? 0) + 1}/${events.length}`;

  // Dedicated zero-scroll, touch-friendly 3-row layout on narrow portrait smartphones (< 640px)
  // so EVERY control (durations, dot, tie, rest, position, beat offset, insert & steppers) is visible with zero clipping!
  if (isNarrowPortrait) {
    return (
      <section
        data-testid="rhythm-dock"
        aria-label="Editor de Escrita Rítmica"
        className="z-30 flex flex-col gap-1.5 rounded-2xl bg-[#252525]/98 px-2.5 py-2 text-neutral-100 shadow-2xl ring-1 ring-amber-400/35 backdrop-blur"
      >
        {/* Row 1: Compact Context + Right Pinned Actions */}
        <div className="flex items-center justify-between gap-1">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
            <button
              type="button"
              data-testid="rhythm-select-all-btn"
              title="Selecionar todas as figuras deste compasso (Ctrl/Cmd+A)"
              onClick={selectAllRhythmEvents}
              className="rounded-md bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/30 transition cursor-pointer shrink-0"
            >
              C.{rhythmEdit.measureIndex + 1}
            </button>
            <span
              data-testid="rhythm-capacity-badge"
              className="rounded-md bg-[#333333] px-1.5 py-0.5 font-mono text-[10px] text-neutral-300 shrink-0 tabular-nums"
            >
              {formatBeatNum(endQ)}/{formatBeatNum(capQ)}t
            </span>
            {hasExplicitSel ? (
              <>
                <span
                  data-testid="rhythm-selection-badge"
                  className="truncate rounded-md bg-amber-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200 ring-1 ring-amber-400/40"
                >
                  {selectionBadgeText}
                </span>
                <button
                  type="button"
                  data-testid="rhythm-return-append-btn"
                  title="Voltar cursor para o final (Esc)"
                  onClick={clearRhythmSelection}
                  className="shrink-0 rounded-md bg-[#333333] px-1.5 py-0.5 text-[10px] font-medium text-neutral-200 hover:bg-white/15 cursor-pointer"
                >
                  Fim
                </button>
              </>
            ) : (
              <span
                data-testid="rhythm-mode-badge"
                className="truncate text-[10px] text-neutral-400"
              >
                Toque numa fig. p/ editar
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="rhythm-backspace-btn"
              aria-label={hasExplicitSel ? 'Apagar figura selecionada' : 'Apagar última figura'}
              disabled={!hasModifierTarget}
              onClick={backspaceRhythmEvent}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#343434] text-neutral-200 active:scale-95 disabled:opacity-35 cursor-pointer"
            >
              <Delete className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="rhythm-delete-btn"
              aria-label="Excluir escrita rítmica deste compasso"
              disabled={!activeRhythmAnn}
              onClick={() => deleteRhythmAnnotation()}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#343434] text-rose-300 active:scale-95 disabled:opacity-35 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="rhythm-close-btn"
              aria-label="Fechar escrita rítmica"
              onClick={closeRhythmEdit}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#383838] text-neutral-200 active:scale-95 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Row 2: 5 Generous Full-Width Touch Duration Buttons */}
        <div className="grid grid-cols-5 gap-1">
          {RHYTHM_DURATION_ITEMS.map((item) => {
            const isActiveDur = selectedDuration === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`rhythm-btn-${item.id}`}
                aria-label={item.title}
                onClick={(e) => inputRhythmFigure(item.id, { insertBefore: e.shiftKey })}
                className={`relative flex h-9 items-center justify-center rounded-lg transition active:scale-95 cursor-pointer ${
                  isActiveDur
                    ? 'bg-amber-500 text-neutral-950 font-semibold shadow-sm'
                    : 'bg-[#343434] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950'
                }`}
              >
                <RhythmFigureIcon duration={item.id} />
                <span className="pointer-events-none absolute right-1 top-0.5 font-mono text-[8px] leading-none opacity-55">
                  {item.keyHint}
                </span>
              </button>
            );
          })}
        </div>

        {/* Row 3: Modifiers (Dot, Tie, Rest) + Position (↑/↓) + Start Offset + Insert + Event Steppers (< >) */}
        <div className="flex items-center justify-between gap-1">
          {/* Modifiers */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="rhythm-btn-dot"
              aria-label="Ponto de aumento"
              aria-pressed={Boolean(inspectedEv?.dotted)}
              disabled={!hasModifierTarget}
              onClick={toggleSelectedRhythmDot}
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition active:scale-95 disabled:opacity-35 cursor-pointer ${
                inspectedEv?.dotted
                  ? 'bg-amber-500 text-neutral-950'
                  : 'bg-[#343434] text-neutral-100'
              }`}
            >
              <svg viewBox="0 0 18 18" className="h-3.5 w-3.5" fill="currentColor">
                <circle cx="9" cy="9" r="2.8" />
              </svg>
            </button>
            <button
              type="button"
              data-testid="rhythm-btn-tie"
              aria-label="Ligadura"
              aria-pressed={Boolean(inspectedEv?.tieToNext)}
              disabled={!hasSoundingTarget}
              onClick={toggleSelectedRhythmTie}
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition active:scale-95 disabled:opacity-35 cursor-pointer ${
                inspectedEv?.tieToNext
                  ? 'bg-amber-500 text-neutral-950'
                  : 'bg-[#343434] text-neutral-100'
              }`}
            >
              <svg viewBox="0 0 22 18" className="h-4 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                <path d="M 3.5 12 Q 11 4.5 18.5 12" />
              </svg>
            </button>
            <button
              type="button"
              data-testid="rhythm-btn-rest"
              aria-label="Pausa"
              aria-pressed={Boolean(inspectedEv?.isRest)}
              disabled={!hasModifierTarget}
              onClick={toggleSelectedRhythmRest}
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition active:scale-95 disabled:opacity-35 cursor-pointer ${
                inspectedEv?.isRest
                  ? 'bg-amber-500 text-neutral-950'
                  : 'bg-[#343434] text-neutral-100'
              }`}
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <path d="M 8.5 3.2 L 12 7.2 L 8.2 10.4 L 11.8 13.8 Q 8.2 13.2 8.5 15.6 Q 8.8 17.2 10.8 17.5" />
              </svg>
            </button>
          </div>

          {/* Above/Below + Beat Start */}
          <div className="flex items-center gap-1">
            <div className="flex items-center rounded-lg bg-[#1d1d1d] p-0.5 ring-1 ring-white/10">
              <button
                type="button"
                data-testid="rhythm-pos-above"
                aria-label="Posicionar ritmo acima"
                aria-pressed={rhythmEdit.position === 'above'}
                onClick={() => setRhythmPosition('above')}
                className={`flex h-7 w-6 items-center justify-center rounded-md transition cursor-pointer ${
                  rhythmEdit.position === 'above'
                    ? 'bg-amber-500 text-neutral-950'
                    : 'text-neutral-300'
                }`}
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                data-testid="rhythm-pos-below"
                aria-label="Posicionar ritmo abaixo"
                aria-pressed={rhythmEdit.position === 'below'}
                onClick={() => setRhythmPosition('below')}
                className={`flex h-7 w-6 items-center justify-center rounded-md transition cursor-pointer ${
                  rhythmEdit.position === 'below'
                    ? 'bg-amber-500 text-neutral-950'
                    : 'text-neutral-300'
                }`}
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-0.5 rounded-lg bg-[#1d1d1d] px-0.5 py-0.5 ring-1 ring-white/10">
              <button
                type="button"
                data-testid="rhythm-start-prev-btn"
                aria-label="Recuar início do ritmo no compasso"
                disabled={startOffsetQ <= 1e-4}
                onClick={(e) =>
                  setRhythmStartOffset(startOffsetQ - (e.shiftKey ? stepQ / 2 : stepQ))
                }
                className="flex h-7 w-5 items-center justify-center rounded bg-[#323232] text-xs font-bold text-neutral-200 disabled:opacity-35 cursor-pointer"
              >
                −
              </button>
              <span
                data-testid="rhythm-start-beat-label"
                className="min-w-[24px] text-center font-mono text-[10px] font-semibold text-amber-300 tabular-nums"
              >
                T.{formatBeatNum(startBeatDisplay)}
              </span>
              <button
                type="button"
                data-testid="rhythm-start-next-btn"
                aria-label="Avançar início do ritmo no compasso"
                disabled={startOffsetQ >= Math.max(0, capQ - 0.25) - 1e-4}
                onClick={(e) =>
                  setRhythmStartOffset(startOffsetQ + (e.shiftKey ? stepQ / 2 : stepQ))
                }
                className="flex h-7 w-5 items-center justify-center rounded bg-[#323232] text-xs font-bold text-neutral-200 disabled:opacity-35 cursor-pointer"
              >
                +
              </button>
            </div>
          </div>

          {/* Insert Before + Event Steppers */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="rhythm-insert-mode-btn"
              aria-label="Modo Inserir antes da figura selecionada"
              aria-pressed={rhythmEdit.insertMode}
              disabled={rhythmEdit.selectedEventIndex === null}
              onClick={toggleRhythmInsertMode}
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition active:scale-95 disabled:opacity-35 cursor-pointer ${
                rhythmEdit.insertMode
                  ? 'bg-amber-500 text-neutral-950 ring-1 ring-amber-300'
                  : 'bg-[#343434] text-neutral-200'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <div className="flex items-center gap-0.5 rounded-lg bg-[#1d1d1d] p-0.5 ring-1 ring-white/10">
              <button
                type="button"
                data-testid="rhythm-step-prev"
                aria-label="Figura rítmica anterior"
                onClick={(e) => stepRhythmCursor(-1, e.shiftKey)}
                className="flex h-7 w-7 items-center justify-center rounded text-neutral-300 hover:bg-white/10 cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                data-testid="rhythm-step-next"
                aria-label="Próxima figura rítmica"
                onClick={(e) => stepRhythmCursor(1, e.shiftKey)}
                className="flex h-7 w-7 items-center justify-center rounded text-neutral-300 hover:bg-white/10 cursor-pointer"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      data-testid="rhythm-dock"
      aria-label="Editor de Escrita Rítmica"
      className="z-30 flex flex-col gap-1.5 rounded-2xl bg-[#252525]/98 px-2.5 sm:px-3 py-2 text-neutral-100 shadow-2xl ring-1 ring-amber-400/35 backdrop-blur"
    >
      {/* Row 1: Measure / beat context, selection status, position & start offset; right actions stay pinned */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-1 flex-nowrap overflow-x-auto md:flex-wrap md:overflow-visible [@media(max-height:520px)]:flex-nowrap [@media(max-height:520px)]:overflow-x-auto items-center gap-1.5">
          <button
            type="button"
            data-testid="rhythm-select-all-btn"
            title="Selecionar todas as figuras deste compasso (Ctrl/Cmd+A)"
            onClick={selectAllRhythmEvents}
            className="rounded-md bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/30 transition cursor-pointer shrink-0"
          >
            Ritmo · C.{rhythmEdit.measureIndex + 1}
          </button>

          <span
            data-testid="rhythm-capacity-badge"
            className="rounded-md bg-[#333333] px-1.5 py-0.5 font-mono text-[10.5px] text-neutral-300 shrink-0 tabular-nums"
          >
            {formatBeatNum(endQ)}/{formatBeatNum(capQ)}t
          </span>

          {hasExplicitSel ? (
            <div className="flex items-center gap-1 shrink-0">
              <span
                data-testid="rhythm-selection-badge"
                className="rounded-md bg-amber-500/25 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-200 ring-1 ring-amber-400/40 whitespace-nowrap"
              >
                {selectionBadgeText}
              </span>
              <button
                type="button"
                data-testid="rhythm-return-append-btn"
                title="Voltar cursor para o final da frase rítmica (Esc)"
                onClick={clearRhythmSelection}
                className="rounded-md bg-[#333333] px-1.5 py-0.5 text-[10px] font-medium text-neutral-300 hover:bg-white/15 hover:text-white transition cursor-pointer whitespace-nowrap"
              >
                Ir p/ fim
              </button>
            </div>
          ) : (
            <span
              data-testid="rhythm-mode-badge"
              className="hidden sm:inline rounded-md bg-white/6 px-1.5 py-0.5 text-[10px] text-neutral-400 whitespace-nowrap"
            >
              Adicionando ao fim · clique numa figura p/ editar
            </span>
          )}

          {/* Above / Below position toggle */}
          <div className="flex items-center gap-0.5 rounded-lg bg-[#1d1d1d] p-0.5 ring-1 ring-white/10 shrink-0">
            <button
              type="button"
              data-testid="rhythm-pos-above"
              aria-pressed={rhythmEdit.position === 'above'}
              title="Posicionar ritmo acima dos acordes (↑)"
              onClick={() => setRhythmPosition('above')}
              className={`${pillCls} inline-flex items-center gap-0.5 ${
                rhythmEdit.position === 'above'
                  ? 'bg-amber-500 text-neutral-950 font-semibold'
                  : 'text-neutral-300 hover:bg-white/10'
              }`}
            >
              <ArrowUp className="h-3 w-3" />
              <span>Acima</span>
            </button>
            <button
              type="button"
              data-testid="rhythm-pos-below"
              aria-pressed={rhythmEdit.position === 'below'}
              title="Posicionar ritmo abaixo dos acordes (↓)"
              onClick={() => setRhythmPosition('below')}
              className={`${pillCls} inline-flex items-center gap-0.5 ${
                rhythmEdit.position === 'below'
                  ? 'bg-amber-500 text-neutral-950 font-semibold'
                  : 'text-neutral-300 hover:bg-white/10'
              }`}
            >
              <ArrowDown className="h-3 w-3" />
              <span>Abaixo</span>
            </button>
          </div>

          {/* Start beat offset stepper */}
          <div
            title="Tempo inicial no compasso (Shift para ajuste fino de 1/4 de tempo)"
            className="flex items-center gap-0.5 rounded-lg bg-[#1d1d1d] px-1 py-0.5 ring-1 ring-white/10 shrink-0"
          >
            <button
              type="button"
              data-testid="rhythm-start-prev-btn"
              aria-label="Recuar início do ritmo no compasso"
              disabled={startOffsetQ <= 1e-4}
              onClick={(e) =>
                setRhythmStartOffset(startOffsetQ - (e.shiftKey ? stepQ / 2 : stepQ))
              }
              className="flex h-5 w-5 items-center justify-center rounded bg-[#323232] text-xs font-bold text-neutral-200 hover:bg-amber-500 hover:text-neutral-950 disabled:opacity-35 cursor-pointer"
            >
              −
            </button>
            <span
              data-testid="rhythm-start-beat-label"
              className="min-w-[28px] text-center font-mono text-[10.5px] font-semibold text-amber-300 tabular-nums"
            >
              T.{formatBeatNum(startBeatDisplay)}
            </span>
            <button
              type="button"
              data-testid="rhythm-start-next-btn"
              aria-label="Avançar início do ritmo no compasso"
              disabled={startOffsetQ >= Math.max(0, capQ - 0.25) - 1e-4}
              onClick={(e) =>
                setRhythmStartOffset(startOffsetQ + (e.shiftKey ? stepQ / 2 : stepQ))
              }
              className="flex h-5 w-5 items-center justify-center rounded bg-[#323232] text-xs font-bold text-neutral-200 hover:bg-amber-500 hover:text-neutral-950 disabled:opacity-35 cursor-pointer"
            >
              +
            </button>
          </div>
        </div>

        {/* Right pinned actions: Backspace, Delete Bar, Close */}
        <div className="flex shrink-0 items-center gap-1 border-l border-white/10 pl-1.5 md:border-l-0 md:pl-0">
          <button
            type="button"
            data-testid="rhythm-backspace-btn"
            aria-label={hasExplicitSel ? 'Apagar figura selecionada' : 'Apagar última figura'}
            title={
              hasExplicitSel
                ? 'Apagar figura(s) selecionada(s) (Backspace)'
                : 'Apagar última figura (Backspace)'
            }
            disabled={!hasModifierTarget}
            onClick={backspaceRhythmEvent}
            className={`${iconBtnCls} bg-[#343434] text-neutral-200 hover:bg-white/15 disabled:opacity-35`}
          >
            <Delete className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="rhythm-delete-btn"
            aria-label="Excluir escrita rítmica deste compasso"
            title="Excluir toda a escrita rítmica deste compasso (Shift+Del)"
            disabled={!activeRhythmAnn}
            onClick={() => deleteRhythmAnnotation()}
            className={`${iconBtnCls} bg-[#343434] text-rose-300 hover:bg-rose-500/20 disabled:opacity-35`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="rhythm-close-btn"
            aria-label="Fechar escrita rítmica"
            title="Fechar escrita rítmica (Esc)"
            onClick={closeRhythmEdit}
            className={`${iconBtnCls} bg-[#383838] text-neutral-200 hover:bg-white/20`}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Row 2: 5 Rhythmic Figures + Dot/Tie/Rest + Insert Before Toggle + < > Event Steppers */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-1 flex-nowrap overflow-x-auto md:flex-wrap md:overflow-visible [@media(max-height:520px)]:flex-nowrap [@media(max-height:520px)]:overflow-x-auto items-center gap-1">
          {RHYTHM_DURATION_ITEMS.map((item) => {
            const isActiveDur = selectedDuration === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`rhythm-btn-${item.id}`}
                aria-label={item.title}
                title={
                  hasExplicitSel
                    ? rhythmEdit.insertMode
                      ? `Inserir ${item.shortLabel} antes da seleção (${item.keyHint})`
                      : `Trocar figura selecionada para ${item.shortLabel} (${item.keyHint} · Shift+${item.keyHint} insere antes)`
                    : item.title
                }
                onClick={(e) => inputRhythmFigure(item.id, { insertBefore: e.shiftKey })}
                className={`${iconBtnCls} gap-1 px-2 shrink-0 ${
                  isActiveDur
                    ? 'bg-amber-500 text-neutral-950 font-semibold shadow-sm'
                    : 'bg-[#343434] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950'
                }`}
              >
                <RhythmFigureIcon duration={item.id} />
                <span className="hidden sm:inline text-[11px]">{item.shortLabel}</span>
                <span className="pointer-events-none absolute right-0.5 top-0 font-mono text-[8px] leading-none opacity-60">
                  {item.keyHint}
                </span>
              </button>
            );
          })}

          <span className="mx-0.5 h-5 w-px shrink-0 bg-white/10" />

          {/* Dot (.) */}
          <button
            type="button"
            data-testid="rhythm-btn-dot"
            aria-label="Ponto de aumento"
            aria-pressed={Boolean(inspectedEv?.dotted)}
            title="Ponto de aumento na figura selecionada/última (.)"
            disabled={!hasModifierTarget}
            onClick={toggleSelectedRhythmDot}
            className={`${iconBtnCls} gap-1 px-2 shrink-0 ${
              inspectedEv?.dotted
                ? 'bg-amber-500 text-neutral-950 font-semibold'
                : 'bg-[#343434] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950'
            } disabled:opacity-35`}
          >
            <svg viewBox="0 0 18 18" className="h-3.5 w-3.5" fill="currentColor">
              <circle cx="9" cy="9" r="2.8" />
            </svg>
            <span className="hidden sm:inline text-[11px]">Ponto</span>
          </button>

          {/* Tie (T) */}
          <button
            type="button"
            data-testid="rhythm-btn-tie"
            aria-label="Ligadura"
            aria-pressed={Boolean(inspectedEv?.tieToNext)}
            title="Ligadura de prolongamento na figura selecionada/última (T)"
            disabled={!hasSoundingTarget}
            onClick={toggleSelectedRhythmTie}
            className={`${iconBtnCls} gap-1 px-2 shrink-0 ${
              inspectedEv?.tieToNext
                ? 'bg-amber-500 text-neutral-950 font-semibold'
                : 'bg-[#343434] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950'
            } disabled:opacity-35`}
          >
            <svg viewBox="0 0 22 18" className="h-4 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
              <path d="M 3.5 12 Q 11 4.5 18.5 12" />
            </svg>
            <span className="hidden sm:inline text-[11px]">Ligad.</span>
          </button>

          {/* Rest (0 / R) */}
          <button
            type="button"
            data-testid="rhythm-btn-rest"
            aria-label="Pausa"
            aria-pressed={Boolean(inspectedEv?.isRest)}
            title="Alternar pausa na figura selecionada/última (0 ou R)"
            disabled={!hasModifierTarget}
            onClick={toggleSelectedRhythmRest}
            className={`${iconBtnCls} gap-1 px-2 shrink-0 ${
              inspectedEv?.isRest
                ? 'bg-amber-500 text-neutral-950 font-semibold'
                : 'bg-[#343434] text-neutral-100 hover:bg-amber-500 hover:text-neutral-950'
            } disabled:opacity-35`}
          >
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d="M 8.5 3.2 L 12 7.2 L 8.2 10.4 L 11.8 13.8 Q 8.2 13.2 8.5 15.6 Q 8.8 17.2 10.8 17.5" />
            </svg>
            <span className="hidden sm:inline text-[11px]">Pausa</span>
          </button>
        </div>

        {/* Insert-before mode toggle + Figure-by-figure navigation (< >) — always pinned visible */}
        <div className="flex shrink-0 items-center gap-1.5 border-l border-white/10 pl-1.5 md:border-l-0 md:pl-0">
          <button
            type="button"
            data-testid="rhythm-insert-mode-btn"
            aria-label="Modo Inserir antes da figura selecionada"
            aria-pressed={rhythmEdit.insertMode}
            disabled={rhythmEdit.selectedEventIndex === null}
            title={
              rhythmEdit.selectedEventIndex === null
                ? 'Selecione uma figura para inserir outra antes dela (I ou Shift+1..5)'
                : rhythmEdit.insertMode
                  ? 'Modo Inserir ativo: novas figuras entram ANTES da seleção (I para voltar a substituir)'
                  : 'Ativar modo Inserir: insere nova figura ANTES da selecionada sem apagar (I)'
            }
            onClick={toggleRhythmInsertMode}
            className={`${iconBtnCls} gap-1 px-2 ${
              rhythmEdit.insertMode
                ? 'bg-amber-500 text-neutral-950 font-semibold shadow-sm ring-1 ring-amber-300'
                : 'bg-[#343434] text-neutral-200 hover:bg-white/15'
            } disabled:opacity-35`}
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden min-[440px]:inline text-[11px]">Inserir</span>
          </button>

          <div className="flex items-center gap-0.5 rounded-lg bg-[#1d1d1d] p-0.5 ring-1 ring-white/10">
            <button
              type="button"
              data-testid="rhythm-step-prev"
              aria-label="Figura rítmica anterior"
              title="Figura anterior (← · Shift+← estende seleção)"
              onClick={(e) => stepRhythmCursor(-1, e.shiftKey)}
              className="flex h-7 w-7 items-center justify-center rounded text-neutral-300 hover:bg-white/10 cursor-pointer"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="rhythm-step-next"
              aria-label="Próxima figura rítmica"
              title="Próxima figura (→ · Shift+→ estende seleção)"
              onClick={(e) => stepRhythmCursor(1, e.shiftKey)}
              className="flex h-7 w-7 items-center justify-center rounded text-neutral-300 hover:bg-white/10 cursor-pointer"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
