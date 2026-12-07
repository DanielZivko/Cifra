import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Search, Sparkles, X } from 'lucide-react';
import { useCifraStore } from '../../store/useCifraStore';
import {
  exportSongsToPdfBytes,
  sanitizeExportFilename,
  triggerDownload,
} from '../../core/pdf/pdfExporter';
import { exportToMusicXml } from '../../core/musicxml/musicXmlCodec';

/** Non-intrusive floating pill at the top of the sheet when a repeating pattern is detected */
export const LivePatternPill: React.FC = () => {
  const liveSuggestions = useCifraStore((s) => s.liveSuggestions);
  const applySuggestion = useCifraStore((s) => s.applySuggestion);
  const dismissSuggestion = useCifraStore((s) => s.dismissSuggestion);
  const setPatternModalOpen = useCifraStore((s) => s.setPatternModalOpen);

  // Prioritize macro patterns (volta, repeat, segno-coda) in the live pill
  const top = useMemo(() => {
    if (liveSuggestions.length === 0) return null;
    const macro = liveSuggestions.find(
      (s) => s.kind === 'volta-repeat' || s.kind === 'simple-repeat' || s.kind === 'segno-coda',
    );
    return macro ?? liveSuggestions[0];
  }, [liveSuggestions]);

  if (!top) return null;

  return (
    <div className="mx-auto mb-1 flex max-w-[780px] items-center justify-between gap-2 rounded-xl bg-[#2a2a2a]/95 px-3 py-1.5 text-xs text-neutral-200 ring-1 ring-amber-400/35 shadow-md">
      <div className="flex items-center gap-2 min-w-0">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span className="truncate">
          <strong className="text-amber-300">{top.title}:</strong> {top.description}
        </span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => applySuggestion(top)}
          className="rounded-lg bg-amber-400 px-2.5 py-0.5 font-semibold text-neutral-950 hover:bg-amber-300 transition"
        >
          Aplicar
        </button>
        {liveSuggestions.length > 1 && (
          <button
            type="button"
            onClick={() => setPatternModalOpen(true)}
            className="rounded-lg bg-white/10 px-2 py-0.5 text-neutral-200 hover:bg-white/20"
          >
            Ver todas ({liveSuggestions.length})
          </button>
        )}
        <button
          type="button"
          title="Ignorar sugestão"
          onClick={() => dismissSuggestion(top.id)}
          className="rounded p-0.5 text-neutral-400 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};

/** Pattern Recognition & Compaction Modal (✦) */
export const PatternCompactorModal: React.FC = () => {
  const open = useCifraStore((s) => s.patternModalOpen);
  const setOpen = useCifraStore((s) => s.setPatternModalOpen);
  const liveSuggestions = useCifraStore((s) => s.liveSuggestions);
  const applySuggestion = useCifraStore((s) => s.applySuggestion);
  const runAutoCompact = useCifraStore((s) => s.runAutoCompact);

  const [opts, setOpts] = useState({
    oneBar: true,
    twoBar: true,
    repeats: true,
    voltas: true,
    segnoCoda: true,
  });

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-[#323232] p-5 text-neutral-100 shadow-2xl ring-1 ring-white/15"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold">Reconhecimento Automático de Padrões (✦)</h2>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-lg p-1 text-neutral-400 hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-3 text-xs text-neutral-400">
          O Cifra analisa sua escrita sequencial e detecta repetições locais (`%`, `//`), retornellos
          (`&#123;: :&#125;`), Casas 1–4 e macro-forma (Segno 𝄋 / Coda ⊕) preservando Ctrl+Z e a sincronia.
        </p>

        {/* Detected patterns list */}
        <div className="mb-4 max-h-56 overflow-y-auto space-y-1.5">
          {liveSuggestions.length === 0 ? (
            <div className="rounded-xl bg-[#272727] p-4 text-center text-xs text-neutral-400">
              Nenhum padrão repetitivo pendente nesta música — a cifra já está super enxuta!
            </div>
          ) : (
            liveSuggestions.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between gap-2 rounded-xl bg-[#272727] px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-amber-300">{s.title}</div>
                  <div className="text-[11px] text-neutral-400">{s.description}</div>
                </div>
                <button
                  type="button"
                  onClick={() => applySuggestion(s)}
                  className="shrink-0 rounded-lg bg-amber-400 px-2.5 py-1 text-[11px] font-semibold text-neutral-950 hover:bg-amber-300"
                >
                  Aplicar
                </button>
              </div>
            ))
          )}
        </div>

        {/* One-click Auto-compact toggles */}
        <div className="mb-4 grid grid-cols-2 gap-2 rounded-xl bg-[#272727] p-3 text-xs">
          {(
            [
              ['oneBar', 'Repetição 1 compasso (%)'],
              ['twoBar', 'Repetição 2 compassos (//)'],
              ['repeats', 'Retornellos ({: :})'],
              ['voltas', 'Casas 1, 2, 3 e 4'],
              ['segnoCoda', 'Segno (𝄋) & Coda (⊕)'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={opts[key]}
                onChange={(e) => setOpts((o) => ({ ...o, [key]: e.target.checked }))}
                className="accent-amber-400"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-xl bg-[#262626] px-3.5 py-1.5 text-xs text-neutral-300 hover:bg-white/10"
          >
            Fechar
          </button>
          <button
            type="button"
            disabled={liveSuggestions.length === 0}
            onClick={() => runAutoCompact(opts)}
            className="flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-amber-300 disabled:opacity-40 transition"
          >
            <Check className="h-3.5 w-3.5" />
            <span>Enxugar Tudo Automaticamente</span>
          </button>
        </div>
      </div>
    </div>
  );
};

/** Global Command Palette (Ctrl/Cmd + K) */
export const CommandPaletteModal: React.FC = () => {
  const open = useCifraStore((s) => s.commandPaletteOpen);
  const setOpen = useCifraStore((s) => s.setCommandPaletteOpen);
  const songs = useCifraStore((s) => s.songs);
  const selectSong = useCifraStore((s) => s.selectSong);
  const addSong = useCifraStore((s) => s.addSong);
  const transpose = useCifraStore((s) => s.transpose);
  const setPatternModalOpen = useCifraStore((s) => s.setPatternModalOpen);
  const toggleFocusMode = useCifraStore((s) => s.toggleFocusMode);
  const toggleLinearView = useCifraStore((s) => s.toggleLinearView);
  const linearView = useCifraStore((s) => s.linearView);
  const cursor = useCifraStore((s) => s.cursor);
  const selection = useCifraStore((s) => s.selection);
  const setMeasureTimeSignature = useCifraStore((s) => s.setMeasureTimeSignature);
  const getActiveSong = useCifraStore((s) => s.getActiveSong);
  const showToast = useCifraStore((s) => s.showToast);

  const [q, setQ] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;

  const actions = [
    {
      id: 'new-song',
      label: 'Nova Música (Samba 2/4)',
      hint: 'Biblioteca',
      run: () => addSong(undefined, 'Nova Música', 'Samba'),
    },
    {
      id: 'new-song-44',
      label: 'Nova Música (MPB / Jazz 4/4)',
      hint: 'Biblioteca',
      run: () => addSong(undefined, 'Nova Música', 'MPB'),
    },
    {
      id: 'compact',
      label: 'Enxugar Cifra Automaticamente (✦)',
      hint: 'Padrões',
      run: () => setPatternModalOpen(true),
    },
    {
      id: 'tr-up',
      label: 'Transpor +1 semitom',
      hint: 'Harmonia',
      run: () => transpose(1, false),
    },
    {
      id: 'tr-down',
      label: 'Transpor -1 semitom',
      hint: 'Harmonia',
      run: () => transpose(-1, true),
    },
    {
      id: 'pdf',
      label: 'Exportar PDF Vetorial (1:1 iReal)',
      hint: 'Exportar',
      run: async () => {
        const s = getActiveSong();
        const bytes = await exportSongsToPdfBytes([s]);
        const name = sanitizeExportFilename(s.meta.title || 'cifra', 'cifra');
        triggerDownload(bytes, `${name}.pdf`, 'application/pdf');
        showToast('PDF exportado!');
      },
    },
    {
      id: 'mxml',
      label: 'Exportar MusicXML 4.0',
      hint: 'Exportar',
      run: () => {
        const s = getActiveSong();
        triggerDownload(
          exportToMusicXml(s),
          `${s.meta.title || 'cifra'}.musicxml`,
          'application/vnd.recordare.musicxml+xml',
        );
        showToast('MusicXML exportado!');
      },
    },
    {
      id: 'focus',
      label: 'Entrar no Modo de Visualização (Palco)',
      hint: 'Visualização',
      run: () => toggleFocusMode(),
    },
    {
      id: 'linear-view',
      label: linearView
        ? 'Voltar para Visão Normal (com retornellos e símbolos)'
        : 'Alternar para Visão Linear (desdobrar repetições sem alterar símbolos)',
      hint: 'Visualização',
      run: () => toggleLinearView(),
    },
    ...(() => {
      const meterStart = selection
        ? Math.min(selection.startMeasure, selection.endMeasure)
        : cursor.measureIndex;
      const meterEnd = selection
        ? Math.max(selection.startMeasure, selection.endMeasure)
        : undefined;
      const totalMeasures = getActiveSong().measures.length;
      const scopeDesc = selection
        ? meterStart === meterEnd
          ? `c.${meterStart + 1}${meterEnd! + 1 < totalMeasures ? `, volta no c.${meterEnd! + 2}` : ''}`
          : `c.${meterStart + 1}–${meterEnd! + 1}${meterEnd! + 1 < totalMeasures ? `, volta no c.${meterEnd! + 2}` : ''}`
        : `c.${meterStart + 1}`;

      return [
        ...(
          [
            ['2/4', 2, 4],
            ['3/4', 3, 4],
            ['4/4', 4, 4],
            ['5/4', 5, 4],
            ['6/8', 6, 8],
            ['7/8', 7, 8],
          ] as const
        ).map(([label, beats, beatType]) => ({
          id: `meter_${label}`,
          label: `Mudar fórmula de compasso (${scopeDesc}) para ${label}`,
          hint: 'Compasso',
          run: () => setMeasureTimeSignature(meterStart, { beats, beatType }, meterEnd),
        })),
        {
          id: 'meter_clear',
          label: `Remover mudança de compasso (${selection ? (meterStart === meterEnd ? `c.${meterStart + 1}` : `c.${meterStart + 1}–${meterEnd! + 1}`) : `c.${meterStart + 1}`})`,
          hint: 'Compasso',
          run: () => setMeasureTimeSignature(meterStart, undefined, meterEnd),
        },
      ];
    })(),
    ...songs.map((s) => ({
      id: `song_${s.id}`,
      label: `Abrir: ${s.meta.title || 'Sem Título'}${s.meta.composer ? ` — ${s.meta.composer}` : ''}`,
      hint: s.meta.genre || 'Música',
      run: () => selectSong(s.id),
    })),
  ];

  const lower = q.trim().toLowerCase();
  const filtered = actions.filter(
    (a) =>
      !lower || a.label.toLowerCase().includes(lower) || a.hint.toLowerCase().includes(lower),
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-20 backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl bg-[#2f2f2f] shadow-2xl ring-1 ring-white/15"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-white/10 px-4 py-3">
          <Search className="h-4 w-4 text-neutral-400" />
          <input
            ref={inputRef}
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && filtered[0]) {
                e.preventDefault();
                void filtered[0].run();
                setOpen(false);
              }
            }}
            placeholder="Ir para música ou executar comando..."
            className="w-full bg-transparent text-sm text-white placeholder-neutral-500 outline-none"
          />
          <kbd className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-neutral-400">Esc</kbd>
        </div>

        <div className="max-h-72 overflow-y-auto p-1.5">
          {filtered.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                void item.run();
                setOpen(false);
              }}
              className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs text-neutral-200 hover:bg-amber-400 hover:text-neutral-950 transition"
            >
              <span className="font-medium">{item.label}</span>
              <span className="text-[10px] opacity-70">{item.hint}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

/** Compact Touch Musical Keyboard for Android / Mobile / Tablet viewports */
export const MobileChordBar: React.FC = () => {
  const appendChar = useCifraStore((s) => s.appendCharToCurrentSlot);
  const backspace = useCifraStore((s) => s.backspaceCurrentSlot);
  const advanceBeat = useCifraStore((s) => s.advanceBeat);
  const advanceMeasure = useCifraStore((s) => s.advanceMeasure);
  const applyOneBar = useCifraStore((s) => s.applyQuickOneBarRepeat);
  const applyTwoBar = useCifraStore((s) => s.applyQuickTwoBarRepeat);
  const applyNoChord = useCifraStore((s) => s.applyQuickNoChord);
  const toggleRepeat = useCifraStore((s) => s.toggleContextualRepeatBarline);

  const keyCls =
    'flex h-9 items-center justify-center rounded-lg bg-[#272727] text-xs font-semibold text-neutral-100 active:bg-amber-400 active:text-neutral-950';

  return (
    <div className="lg:hidden shrink-0 rounded-2xl bg-[#383838] p-2 space-y-1.5">
      <div className="grid grid-cols-9 gap-1">
        {['C', 'D', 'E', 'F', 'G', 'A', 'B', '#', 'b'].map((k) => (
          <button key={k} type="button" onClick={() => appendChar(k)} className={keyCls}>
            {k}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-9 gap-1">
        {['-', '7', 'Δ7', 'ø', 'sus', '/', 'w/'].map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => {
              for (const ch of k) appendChar(ch);
            }}
            className={keyCls}
          >
            {k}
          </button>
        ))}
        <button type="button" onClick={applyOneBar} className={keyCls}>
          %
        </button>
        <button type="button" onClick={backspace} className={`${keyCls} text-rose-300`}>
          ⌫
        </button>
      </div>
      <div className="grid grid-cols-5 gap-1">
        <button type="button" onClick={applyTwoBar} className={keyCls}>
          // (x)
        </button>
        <button type="button" onClick={applyNoChord} className={keyCls}>
          N.C.
        </button>
        <button type="button" onClick={toggleRepeat} className={keyCls}>
          &#123;: :&#125; (:)
        </button>
        <button
          type="button"
          onClick={advanceBeat}
          className="h-9 rounded-lg bg-amber-400/90 text-xs font-bold text-neutral-950"
        >
          Tempo ↵
        </button>
        <button
          type="button"
          onClick={() => advanceMeasure(false)}
          className="h-9 rounded-lg bg-amber-500 text-xs font-bold text-neutral-950"
        >
          Comp. ⇥
        </button>
      </div>
    </div>
  );
};
