import type { FormHighlightBox, FormHighlightGroup } from './sceneTypes';
import type { FormHighlightColor } from '../../store/useSettingsStore';

export interface FormHighlightGroupMeta {
  id: FormHighlightGroup;
  label: string;
  hint: string;
}

export const FORM_HIGHLIGHT_GROUP_ITEMS: FormHighlightGroupMeta[] = [
  {
    id: 'repeats',
    label: 'Retornellos',
    hint: 'Barras |: e :|',
  },
  {
    id: 'nav',
    label: 'Segno e Coda',
    hint: '𝄋, ⊕, To Coda, D.S., D.C., Fine',
  },
  {
    id: 'voltasAndCounts',
    label: 'Casas e repetições',
    hint: 'Casa 1, 2, 3... e 2x, 3x, 4x...',
  },
];

export interface FormHighlightSwatch {
  id: FormHighlightColor;
  label: string;
  /** SVG fill color for the hand-drawn stroke on white sheet paper */
  fill: string;
  /** Semi-transparent opacity so black musical ink stays razor-sharp */
  opacity: number;
  /** UI swatch button color */
  swatch: string;
  /** Subtle dark-mode button accent class */
  activeButtonClass: string;
}

export const FORM_HIGHLIGHT_SWATCHES: FormHighlightSwatch[] = [
  {
    id: 'yellow',
    label: 'Amarelo',
    fill: '#fde047',
    opacity: 0.58,
    swatch: '#fef08a',
    activeButtonClass: 'bg-[#fef08a] text-neutral-950 ring-1 ring-[#facc15]',
  },
  {
    id: 'orange',
    label: 'Laranja',
    fill: '#fdba74',
    opacity: 0.58,
    swatch: '#fed7aa',
    activeButtonClass: 'bg-[#fed7aa] text-neutral-950 ring-1 ring-[#fb923c]',
  },
  {
    id: 'green',
    label: 'Verde',
    fill: '#86efac',
    opacity: 0.56,
    swatch: '#bbf7d0',
    activeButtonClass: 'bg-[#bbf7d0] text-neutral-950 ring-1 ring-[#4ade80]',
  },
  {
    id: 'blue',
    label: 'Azul',
    fill: '#7dd3fc',
    opacity: 0.56,
    swatch: '#bae6fd',
    activeButtonClass: 'bg-[#bae6fd] text-neutral-950 ring-1 ring-[#38bdf8]',
  },
];

export function getFormHighlightSwatch(color: FormHighlightColor | null): FormHighlightSwatch | null {
  if (!color) return null;
  return FORM_HIGHLIGHT_SWATCHES.find((s) => s.id === color) ?? null;
}

function deterministicNoise(seed: number, salt: number): number {
  let x = (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) + Math.imul(salt + 1, 0xc2b2ae35)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x45d9f3b) >>> 0;
  x ^= x >>> 16;
  return (x / 0xffffffff) * 2 - 1; // [-1, 1]
}

function r(n: number): string {
  return Number(n.toFixed(2)).toString();
}

/**
 * Generates a deterministic, organic chisel-tip highlighter stroke SVG path behind a form symbol.
 * Edges undulate subtly like a real hand-drawn marker swipe — never a rigid solid rectangle,
 * and completely stable across re-renders (zero jitter).
 */
export function buildHighlighterStrokePath(box: FormHighlightBox): string {
  const seed = Math.round(box.seed);

  if (box.kind === 'barline') {
    // Vertical chisel-tip swipe behind repeat barlines (`|:` and `:|`)
    const padX = 2.4;
    const padY = 3.0;
    const x1 = box.x - padX;
    const x2 = box.x + box.width + padX;
    const y1 = box.y - padY;
    const y2 = box.y + box.height + padY;
    const w = x2 - x1;
    const h = y2 - y1;

    const skewTop = 1.6 + deterministicNoise(seed, 1) * 0.9;
    const skewBot = 1.4 + deterministicNoise(seed, 2) * 0.9;
    const w1 = deterministicNoise(seed, 3) * 1.1;
    const w2 = deterministicNoise(seed, 4) * 1.1;
    const w3 = deterministicNoise(seed, 5) * 1.1;
    const w4 = deterministicNoise(seed, 6) * 1.1;

    const tlx = x1 + skewTop;
    const tly = y1 + deterministicNoise(seed, 7) * 0.8;
    const trx = x2 + skewTop * 0.35;
    const try_ = y1 - skewTop * 0.45;
    const brx = x2 - skewBot * 0.4;
    const bry = y2 + deterministicNoise(seed, 8) * 0.8;
    const blx = x1 - skewBot;
    const bly = y2 + skewBot * 0.45;

    return [
      `M ${r(tlx)} ${r(tly)}`,
      `Q ${r(x1 + w * 0.5)} ${r(y1 - 1.2 + w1 * 0.4)} ${r(trx)} ${r(try_)}`,
      `C ${r(x2 + 1.0 + w2)} ${r(y1 + h * 0.32)} ${r(x2 - 0.8 + w3)} ${r(y1 + h * 0.68)} ${r(brx)} ${r(bry)}`,
      `Q ${r(x1 + w * 0.5)} ${r(y2 + 1.3 + w4 * 0.4)} ${r(blx)} ${r(bly)}`,
      `C ${r(x1 - 1.0 - w3)} ${r(y1 + h * 0.68)} ${r(x1 + 0.8 - w2)} ${r(y1 + h * 0.32)} ${r(tlx)} ${r(tly)}`,
      'Z',
    ].join(' ');
  }

  // Horizontal chisel-tip swipe behind Segno, Coda, To Coda, D.S./D.C., Fine, 3x, Volta numbers
  const padX = box.kind === 'symbol' ? 4.2 : 4.6;
  const padY = box.kind === 'symbol' ? 2.0 : 2.2;
  const x1 = box.x - padX;
  const x2 = box.x + box.width + padX;
  const y1 = box.y - padY;
  const y2 = box.y + box.height + padY;
  const w = Math.max(8, x2 - x1);
  const h = Math.max(8, y2 - y1);

  const tilt = deterministicNoise(seed, 10) * 0.85; // subtle hand slant
  const chiselL = 2.4 + deterministicNoise(seed, 11) * 0.8;
  const chiselR = 2.2 + deterministicNoise(seed, 12) * 0.8;
  const waveTop1 = deterministicNoise(seed, 13) * 1.25;
  const waveTop2 = deterministicNoise(seed, 14) * 1.25;
  const waveBot1 = deterministicNoise(seed, 15) * 1.25;
  const waveBot2 = deterministicNoise(seed, 16) * 1.25;

  const tlx = x1 + chiselL;
  const tly = y1 + tilt + deterministicNoise(seed, 17) * 0.55;
  const trx = x2 + chiselR * 0.5;
  const try_ = y1 - tilt + deterministicNoise(seed, 18) * 0.55;
  const brx = x2 - chiselR;
  const bry = y2 - tilt + deterministicNoise(seed, 19) * 0.55;
  const blx = x1 - chiselL * 0.45;
  const bly = y2 + tilt + deterministicNoise(seed, 20) * 0.55;

  return [
    `M ${r(tlx)} ${r(tly)}`,
    `C ${r(x1 + w * 0.32)} ${r(y1 - 0.8 + waveTop1)} ${r(x1 + w * 0.68)} ${r(y1 + 0.7 + waveTop2)} ${r(trx)} ${r(try_)}`,
    `Q ${r(x2 + 1.4)} ${r(y1 + h * 0.5)} ${r(brx)} ${r(bry)}`,
    `C ${r(x1 + w * 0.68)} ${r(y2 + 0.9 + waveBot2)} ${r(x1 + w * 0.32)} ${r(y2 - 0.7 + waveBot1)} ${r(blx)} ${r(bly)}`,
    `Q ${r(x1 - 1.3)} ${r(y1 + h * 0.5)} ${r(tlx)} ${r(tly)}`,
    'Z',
  ].join(' ');
}
