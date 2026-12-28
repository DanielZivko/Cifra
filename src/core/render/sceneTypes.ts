export type FontKey =
  | 'chordBold'
  | 'chordSemiBold'
  | 'chordMedium'
  | 'uiRegular'
  | 'uiMedium'
  | 'uiSemiBold';

export interface LinePrimitive {
  type: 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  strokeWidth: number;
  color: string;
  dash?: number[];
}

export interface RectPrimitive {
  type: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  rx?: number;
}

export interface CirclePrimitive {
  type: 'circle';
  cx: number;
  cy: number;
  r: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
}

export interface PathPrimitive {
  type: 'path';
  d: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  lineCap?: 'butt' | 'round' | 'square';
  lineJoin?: 'miter' | 'round' | 'bevel';
}

export interface TextPrimitive {
  type: 'text';
  x: number;
  y: number; // alphabetic baseline in top-down page coordinates
  text: string;
  font: FontKey;
  fontSize: number;
  color: string;
  align: 'left' | 'center' | 'right';
  /** Marks bottom-right page number footer (e.g. "1/3") so cropped stage view anchors it to the visible bottom edge */
  isPageFooter?: boolean;
}

export interface ScaleXGroupPrimitive {
  type: 'scaleX';
  originX: number;
  scaleX: number;
  children: RenderPrimitive[];
}

export type RenderPrimitive =
  | LinePrimitive
  | RectPrimitive
  | CirclePrimitive
  | PathPrimitive
  | TextPrimitive
  | ScaleXGroupPrimitive;

export interface SlotHitBox {
  measureIndex: number;
  slotIndex: number;
  beat: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnnotationHitBox {
  annotationId: string;
  measureIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  position: 'above' | 'below';
  text: string;
}

export interface RhythmEventHitBox {
  eventId: string;
  eventIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 0-based start offset in quarter-note beats inside the measure */
  startQ: number;
  /** Duration in quarter-note beats */
  durQ: number;
}

export interface RhythmHitBox {
  rhythmId: string;
  measureIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  position: 'above' | 'below';
  /** X coordinate where the next appended rhythmic figure will appear */
  nextCaretX: number;
  events: RhythmEventHitBox[];
}

export interface OssiaEventHitBox {
  eventId: string;
  eventIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 0-based start offset in quarter-note beats inside the measure */
  startQ: number;
  /** Duration in quarter-note beats */
  durQ: number;
}

export interface OssiaHitBox {
  measureIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  staffTopY: number;
  staffBottomY: number;
  /** X coordinate where the next appended note will appear */
  nextCaretX: number;
  events: OssiaEventHitBox[];
}

export interface NavJumpHitBox {
  measureIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  position: 'above' | 'below';
  label: string;
}

export interface MeasureHitBox {
  measureIndex: number;
  systemIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  nominalBarWidth: number;
  /** Measure index immediately to the right on the same visual row (null if last on row) */
  rightNeighborMeasureIndex: number | null;
  slots: SlotHitBox[];
  annotations: AnnotationHitBox[];
  rhythmBoxes?: RhythmHitBox[];
  ossiaBox?: OssiaHitBox;
  navJumpBox?: NavJumpHitBox;
  /** True for ephemeral ghost measures rendered at 50% opacity during sync recording */
  isGhost?: boolean;
}

export type FormHighlightGroup = 'repeats' | 'nav' | 'voltasAndCounts';

export interface FormHighlightBox {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: 'symbol' | 'barline' | 'volta' | 'text';
  /** Which toggleable highlight group this form element belongs to */
  category: FormHighlightGroup;
  /** Deterministic seed derived from measure & layout coordinates so stroke never jitters */
  seed: number;
}

export interface RenderPage {
  pageIndex: number;
  width: number;
  height: number;
  primitives: RenderPrimitive[];
  /** Ephemeral ghost-measure primitives rendered in a unified 50% opacity SVG group */
  ghostPrimitives?: RenderPrimitive[];
  measureBoxes: MeasureHitBox[];
  /** Bounding boxes of all musical form & navigation elements on this page (for Stage Mode highlighter) */
  formHighlights?: FormHighlightBox[];
}

export interface RenderScene {
  width: number;
  height: number;
  pages: RenderPage[];
}

/** 9:16 Portrait page in PostScript points (1 pt = 1/72 inch; 594 / 1056 = 9 / 16 exact) */
export const PAGE_WIDTH = 594;
export const PAGE_HEIGHT = 1056;
