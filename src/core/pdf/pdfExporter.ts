import {
  PDFDocument,
  rgb,
  LineCapStyle,
  LineJoinStyle,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { SongDocument } from '../model/types';
import { computeTrimmedPageHeight, layoutSongScene } from '../render/layoutEngine';
import {
  buildHighlighterStrokePath,
  getFormHighlightSwatch,
} from '../render/formHighlight';
import type { FontKey, FormHighlightGroup, RenderPage, RenderPrimitive } from '../render/sceneTypes';
import type { FormHighlightColor } from '../../store/useSettingsStore';
import { Capacitor } from '@capacitor/core';
import { invokeSaveExportFile, isNativeMacApp, isTauriDesktop } from '../../platform/tauriBridge';

export interface ExportPdfOptions {
  /** Optional Visualization Mode form highlighter color to render behind musical ink on white paper. */
  formHighlightColor?: FormHighlightColor | null;
  /** Optional category toggles matching Visualization Mode's form highlighter groups. */
  formHighlightGroups?: Record<FormHighlightGroup, boolean>;
}

export interface FontBytesMap {
  chordBold: Uint8Array;
  chordSemiBold: Uint8Array;
  chordMedium: Uint8Array;
  uiRegular: Uint8Array;
  uiMedium: Uint8Array;
  uiSemiBold: Uint8Array;
}

const FONT_URLS: Record<FontKey, string> = {
  chordBold: '/fonts/BarlowCondensed-Bold.ttf',
  chordSemiBold: '/fonts/BarlowCondensed-SemiBold.ttf',
  chordMedium: '/fonts/BarlowCondensed-Medium.ttf',
  uiRegular: '/fonts/Barlow-Regular.ttf',
  uiMedium: '/fonts/Barlow-Medium.ttf',
  uiSemiBold: '/fonts/Barlow-SemiBold.ttf',
};

let cachedFontBytes: FontBytesMap | null = null;

async function loadBrowserFonts(): Promise<FontBytesMap> {
  if (cachedFontBytes) return cachedFontBytes;
  const entries = await Promise.all(
    (Object.entries(FONT_URLS) as Array<[FontKey, string]>).map(async ([key, url]) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Falha ao carregar fonte ${url}: ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      return [key, buf] as const;
    }),
  );
  cachedFontBytes = Object.fromEntries(entries) as unknown as FontBytesMap;
  return cachedFontBytes;
}

function parseHexColor(hex: string) {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  return rgb(r, g, b);
}

function drawRoundedRectPath(x: number, y: number, w: number, h: number, r: number): string {
  const cr = Math.min(r, w / 2, h / 2);
  return [
    `M ${x + cr} ${y}`,
    `L ${x + w - cr} ${y}`,
    `Q ${x + w} ${y} ${x + w} ${y + cr}`,
    `L ${x + w} ${y + h - cr}`,
    `Q ${x + w} ${y + h} ${x + w - cr} ${y + h}`,
    `L ${x + cr} ${y + h}`,
    `Q ${x} ${y + h} ${x} ${y + h - cr}`,
    `L ${x} ${y + cr}`,
    `Q ${x} ${y} ${x + cr} ${y}`,
    'Z',
  ].join(' ');
}

function drawPrimitivesIntoPdf(
  pdfPage: PDFPage,
  primitives: RenderPrimitive[],
  H: number,
  fonts: Record<FontKey, PDFFont>,
  sourcePageWidth?: number,
  sourcePageHeight?: number,
): void {
  for (const prim of primitives) {
    if (prim.type === 'scaleX') {
      pdfPage.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(prim.scaleX, 0, 0, 1, prim.originX * (1 - prim.scaleX), 0),
      );
      drawPrimitivesIntoPdf(pdfPage, prim.children, H, fonts);
      pdfPage.pushOperators(popGraphicsState());
    } else if (prim.type === 'rect') {
      const isFullPageBg =
        sourcePageWidth !== undefined &&
        sourcePageHeight !== undefined &&
        prim.x === 0 &&
        prim.y === 0 &&
        prim.width === sourcePageWidth &&
        prim.height === sourcePageHeight;
      const rectHeight = isFullPageBg ? H : prim.height;
      if (prim.rx && prim.rx > 0) {
        const d = drawRoundedRectPath(prim.x, prim.y, prim.width, rectHeight, prim.rx);
        pdfPage.drawSvgPath(d, {
          x: 0,
          y: H,
          color: prim.fill ? parseHexColor(prim.fill) : undefined,
          borderColor: prim.stroke ? parseHexColor(prim.stroke) : undefined,
          borderWidth: prim.strokeWidth,
        });
      } else {
        pdfPage.drawRectangle({
          x: prim.x,
          y: H - prim.y - rectHeight,
          width: prim.width,
          height: rectHeight,
          color: prim.fill ? parseHexColor(prim.fill) : undefined,
          borderColor: prim.stroke ? parseHexColor(prim.stroke) : undefined,
          borderWidth: prim.strokeWidth,
        });
      }
    } else if (prim.type === 'line') {
      pdfPage.drawLine({
        start: { x: prim.x1, y: H - prim.y1 },
        end: { x: prim.x2, y: H - prim.y2 },
        thickness: prim.strokeWidth,
        color: parseHexColor(prim.color),
        dashArray: prim.dash,
      });
    } else if (prim.type === 'circle') {
      pdfPage.drawCircle({
        x: prim.cx,
        y: H - prim.cy,
        size: prim.r,
        color: prim.fill ? parseHexColor(prim.fill) : undefined,
        borderColor: prim.stroke ? parseHexColor(prim.stroke) : undefined,
        borderWidth: prim.strokeWidth,
      });
    } else if (prim.type === 'path') {
      const capMap = {
        butt: LineCapStyle.Butt,
        round: LineCapStyle.Round,
        square: LineCapStyle.Projecting,
      };
      const joinMap = {
        miter: LineJoinStyle.Miter,
        round: LineJoinStyle.Round,
        bevel: LineJoinStyle.Bevel,
      };
      pdfPage.drawSvgPath(prim.d, {
        x: 0,
        y: H,
        color: prim.fill ? parseHexColor(prim.fill) : undefined,
        borderColor: prim.stroke ? parseHexColor(prim.stroke) : undefined,
        borderWidth: prim.strokeWidth,
        borderLineCap: prim.lineCap ? capMap[prim.lineCap] : undefined,
      });
      void joinMap;
    } else if (prim.type === 'text') {
      const font = fonts[prim.font];
      // Guard against rare unsupported glyphs outside Latin/Barlow coverage
      let safeText = prim.text;
      try {
        font.encodeText(safeText);
      } catch {
        safeText = Array.from(safeText)
          .map((ch) => {
            try {
              font.encodeText(ch);
              return ch;
            } catch {
              return ' ';
            }
          })
          .join('');
      }
      let drawX = prim.x;
      if (prim.align !== 'left') {
        const textWidth = font.widthOfTextAtSize(safeText, prim.fontSize);
        if (prim.align === 'center') drawX -= textWidth / 2;
        else if (prim.align === 'right') drawX -= textWidth;
      }
      const effectiveY = prim.isPageFooter ? H - 10 : prim.y;
      pdfPage.drawText(safeText, {
        x: drawX,
        y: H - effectiveY,
        size: prim.fontSize,
        font,
        color: parseHexColor(prim.color),
      });
    }
  }
}

function renderPageIntoPdf(
  pdfPage: PDFPage,
  scenePage: RenderPage,
  effectiveHeight: number,
  fonts: Record<FontKey, PDFFont>,
  options?: ExportPdfOptions,
): void {
  const swatch = options?.formHighlightColor
    ? getFormHighlightSwatch(options.formHighlightColor)
    : null;
  const visibleHighlights =
    swatch && scenePage.formHighlights && scenePage.formHighlights.length > 0
      ? scenePage.formHighlights.filter((box) =>
          options?.formHighlightGroups ? Boolean(options.formHighlightGroups[box.category]) : true,
        )
      : [];

  if (visibleHighlights.length === 0) {
    drawPrimitivesIntoPdf(
      pdfPage,
      scenePage.primitives,
      effectiveHeight,
      fonts,
      scenePage.width,
      scenePage.height,
    );
    return;
  }

  // Layer 1: Pure white paper background rect (always white for clean printing)
  if (scenePage.primitives[0]) {
    drawPrimitivesIntoPdf(
      pdfPage,
      [scenePage.primitives[0]],
      effectiveHeight,
      fonts,
      scenePage.width,
      scenePage.height,
    );
  }

  // Layer 2: Organic chisel-tip form highlighter strokes BEHIND black musical ink
  const highlightColor = parseHexColor(swatch!.fill);
  for (const box of visibleHighlights) {
    const d = buildHighlighterStrokePath(box);
    pdfPage.drawSvgPath(d, {
      x: 0,
      y: effectiveHeight,
      color: highlightColor,
      opacity: swatch!.opacity,
    });
  }

  // Layer 3: Razor-sharp black chords, barlines, repeat signs, nav symbols, header & footer
  drawPrimitivesIntoPdf(
    pdfPage,
    scenePage.primitives.slice(1),
    effectiveHeight,
    fonts,
    scenePage.width,
    scenePage.height,
  );
}

/**
 * Generates a 1:1 vector PDF from one or more SongDocuments using the EXACT same
 * RenderScene coordinates and embedded TTF fonts as the on-screen SVG viewer!
 */
export async function exportSongsToPdfBytes(
  songs: SongDocument[],
  customFontBytes?: FontBytesMap,
  options?: ExportPdfOptions,
): Promise<Uint8Array> {
  const fontBytes = customFontBytes ?? (await loadBrowserFonts());
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const embeddedFonts: Record<FontKey, PDFFont> = {
    chordBold: await pdfDoc.embedFont(fontBytes.chordBold, { subset: true }),
    chordSemiBold: await pdfDoc.embedFont(fontBytes.chordSemiBold, { subset: true }),
    chordMedium: await pdfDoc.embedFont(fontBytes.chordMedium, { subset: true }),
    uiRegular: await pdfDoc.embedFont(fontBytes.uiRegular, { subset: true }),
    uiMedium: await pdfDoc.embedFont(fontBytes.uiMedium, { subset: true }),
    uiSemiBold: await pdfDoc.embedFont(fontBytes.uiSemiBold, { subset: true }),
  };

  if (songs.length === 1) {
    pdfDoc.setTitle(songs[0].meta.title || 'Cifra');
    if (songs[0].meta.composer) pdfDoc.setAuthor(songs[0].meta.composer);
  } else {
    pdfDoc.setTitle('Cifra — Setlist Songbook');
  }
  pdfDoc.setCreator('Cifra');

  for (const song of songs) {
    const scene = layoutSongScene(song);
    for (const scenePage of scene.pages) {
      const effectiveHeight = computeTrimmedPageHeight(scenePage, scene.pages.length);
      const pdfPage = pdfDoc.addPage([scenePage.width, effectiveHeight]);
      renderPageIntoPdf(pdfPage, scenePage, effectiveHeight, embeddedFonts, options);
    }
  }

  return pdfDoc.save();
}

/**
 * Converts accented Latin characters (e.g. "Amanhã", "Águas de Março") into plain ASCII
 * letters before stripping filesystem-unsafe punctuation, so characters aren't deleted.
 */
export function sanitizeExportFilename(raw: string, fallback = 'cifra'): string {
  const ascii = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\-_ .]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return ascii || fallback;
}

function isTouchMobileEnvironment(): boolean {
  if (Capacitor.isNativePlatform()) return true;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  } catch {
    return false;
  }
}

function fallbackBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function triggerDownload(bytes: Uint8Array | string, filename: string, mimeType: string): void {
  if (isTauriDesktop()) {
    const rawBytes =
      typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
    void invokeSaveExportFile(filename, rawBytes).catch((err) => {
      console.error('Erro ao salvar arquivo nativamente:', err);
    });
    return;
  }
  if (isNativeMacApp()) {
    const rawBytes =
      typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
    void fetch(`/api/export-file?filename=${encodeURIComponent(filename)}`, {
      method: 'POST',
      headers: { 'Content-Type': mimeType || 'application/octet-stream' },
      body: rawBytes,
    }).catch((err) => {
      console.error('Erro ao salvar arquivo no macOS:', err);
    });
    return;
  }
  const blobPart = typeof bytes === 'string' ? bytes : new Uint8Array(bytes);
  const blob = new Blob([blobPart], { type: mimeType });

  // On Android/iOS Capacitor apps and mobile touch browsers, `<a download="blob:...">`
  // often fails silently inside WebViews. Use the native OS Share Sheet when available!
  if (
    isTouchMobileEnvironment() &&
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof File !== 'undefined'
  ) {
    try {
      const file = new File([blob], filename, { type: mimeType || 'application/octet-stream' });
      const canShareFiles =
        typeof navigator.canShare === 'function'
          ? navigator.canShare({ files: [file] })
          : Capacitor.isNativePlatform();
      if (canShareFiles) {
        void navigator.share({ files: [file], title: filename }).catch((err: unknown) => {
          if ((err as { name?: string } | null)?.name === 'AbortError') return;
          fallbackBlobDownload(blob, filename);
        });
        return;
      }
    } catch {
      // Fall back to standard blob download below
    }
  }

  fallbackBlobDownload(blob, filename);
}
