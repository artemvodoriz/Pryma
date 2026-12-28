import {
  packRgba,
  type DocumentNode,
  type LayerNode,
  type PackedColor,
  type TextAlign,
  type TextLayerData,
  type TextMode,
} from "./types";

export const DEFAULT_FONT_ID = "fusion-pixel-12";
export const DEFAULT_FONT_SIZE = 12;
export const DEFAULT_TEXT_LINE_HEIGHT = 1.25;
export const DEFAULT_LETTER_SPACING = 0;
export const DEFAULT_LINE_GAP = 1;
export const MIN_TEXT_FONT_SIZE = 4;
export const MAX_TEXT_FONT_SIZE = 256;

export const LETTER_SPACING_STEPS = [-1, 0, 1, 2, 3, 4, 6, 8] as const;
export const LINE_GAP_STEPS = [0, 1, 2, 3, 4, 6, 8, 12] as const;

export const PIXEL_FONT_SCALES = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16] as const;
export const SYSTEM_FONT_SIZES = [
  8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 64, 72, 96, 128, 160, 192, 256,
] as const;

export interface FontSizeStep {
  size: number;
  label: string;
  scale?: number;
}

/**
 * Returns discrete proportional font size steps starting from the font's native base size.
 * Pixel fonts use exact integer multiples (`1×, 2×, 3×...`) to guarantee uniform pixels.
 */
export function getFontSizeSteps(
  nativeSize: number,
  isSystemFont: boolean
): FontSizeStep[] {
  if (isSystemFont) {
    return SYSTEM_FONT_SIZES.map((size) => ({
      size,
      label: `${size}px`,
    }));
  }
  const base = Math.max(4, Math.round(nativeSize));
  const steps: FontSizeStep[] = [];
  for (const scale of PIXEL_FONT_SCALES) {
    const size = base * scale;
    if (size > MAX_TEXT_FONT_SIZE && steps.length > 0) break;
    steps.push({
      size: Math.min(MAX_TEXT_FONT_SIZE, size),
      label: `${size}px (${scale}×)`,
      scale,
    });
  }
  return steps;
}

/**
 * Snaps any requested font size to the closest valid discrete step for the font.
 */
export function snapFontSizeToSteps(
  size: number,
  nativeSize: number,
  isSystemFont: boolean
): number {
  const steps = getFontSizeSteps(nativeSize, isSystemFont);
  if (steps.length === 0) return clampFontSize(size);
  let best = steps[0].size;
  let bestDiff = Math.abs(size - best);
  for (let i = 1; i < steps.length; i++) {
    const diff = Math.abs(size - steps[i].size);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = steps[i].size;
    }
  }
  return best;
}

/**
 * Computes the exact integer pixel scale (`1, 2, 3...`) for a pixel font at `fontSize`.
 */
export function getIntegerPixelScale(
  fontSize: number,
  nativeSize: number
): number {
  const base = Math.max(4, Math.round(nativeSize));
  return Math.max(1, Math.round(fontSize / base));
}

const VALID_ALIGNS = new Set<TextAlign>(["left", "center", "right", "justify"]);
const VALID_MODES = new Set<TextMode>(["point", "box"]);

/**
 * Returns true if the given document node is a non-destructive text layer.
 */
export function isTextLayer(
  node: DocumentNode | null | undefined
): node is LayerNode & { text: TextLayerData } {
  return Boolean(node && node.kind === "layer" && node.text !== undefined);
}

/**
 * Creates a default TextLayerData payload with clean pixel-art defaults.
 */
export function createDefaultTextLayerData(
  overrides?: Partial<TextLayerData>
): TextLayerData {
  return {
    version: 1,
    content: overrides?.content ?? "",
    fontId: overrides?.fontId ?? DEFAULT_FONT_ID,
    fontSize: clampFontSize(overrides?.fontSize ?? DEFAULT_FONT_SIZE),
    color: (overrides?.color ?? packRgba(255, 255, 255, 255)) >>> 0,
    align: overrides?.align && VALID_ALIGNS.has(overrides.align) ? overrides.align : "left",
    lineHeight: clampLineHeight(overrides?.lineHeight ?? DEFAULT_TEXT_LINE_HEIGHT),
    letterSpacing: clampLetterSpacing(overrides?.letterSpacing ?? DEFAULT_LETTER_SPACING),
    lineGap: clampLineGap(overrides?.lineGap ?? DEFAULT_LINE_GAP),
    x: Math.round(overrides?.x ?? 0),
    y: Math.round(overrides?.y ?? 0),
    mode: overrides?.mode && VALID_MODES.has(overrides.mode) ? overrides.mode : "point",
    boxWidth: Math.max(8, Math.round(overrides?.boxWidth ?? 80)),
    boxHeight: Math.max(8, Math.round(overrides?.boxHeight ?? 32)),
  };
}

/**
 * Deep-clones a TextLayerData structure.
 */
export function cloneTextLayerData(
  data: TextLayerData | null | undefined
): TextLayerData | undefined {
  if (!data) return undefined;
  return {
    version: 1,
    content: data.content,
    fontId: data.fontId,
    fontSize: data.fontSize,
    color: data.color >>> 0,
    align: data.align,
    lineHeight: data.lineHeight,
    letterSpacing: clampLetterSpacing(data.letterSpacing ?? DEFAULT_LETTER_SPACING),
    lineGap: clampLineGap(data.lineGap ?? DEFAULT_LINE_GAP),
    x: data.x,
    y: data.y,
    mode: data.mode,
    boxWidth: data.boxWidth,
    boxHeight: data.boxHeight,
  };
}

/**
 * Normalizes untrusted deserialized JSON into a valid TextLayerData object.
 */
export function normalizeTextLayerData(raw: unknown): TextLayerData {
  const src = (raw && typeof raw === "object" ? raw : {}) as Partial<TextLayerData>;
  const content = typeof src.content === "string" ? src.content : "";
  const fontId =
    typeof src.fontId === "string" && src.fontId.trim().length > 0
      ? src.fontId
      : DEFAULT_FONT_ID;
  const fontSize = clampFontSize(
    typeof src.fontSize === "number" ? src.fontSize : DEFAULT_FONT_SIZE
  );
  const color = (
    typeof src.color === "number" && Number.isFinite(src.color)
      ? src.color
      : packRgba(255, 255, 255, 255)
  ) >>> 0;
  const align: TextAlign =
    src.align && VALID_ALIGNS.has(src.align) ? src.align : "left";
  const lineHeight = clampLineHeight(
    typeof src.lineHeight === "number" ? src.lineHeight : DEFAULT_TEXT_LINE_HEIGHT
  );
  const letterSpacing = clampLetterSpacing(
    typeof src.letterSpacing === "number" ? src.letterSpacing : DEFAULT_LETTER_SPACING
  );
  const lineGap = clampLineGap(
    typeof src.lineGap === "number" ? src.lineGap : DEFAULT_LINE_GAP
  );
  const x = typeof src.x === "number" && Number.isFinite(src.x) ? Math.round(src.x) : 0;
  const y = typeof src.y === "number" && Number.isFinite(src.y) ? Math.round(src.y) : 0;
  const mode: TextMode =
    src.mode && VALID_MODES.has(src.mode) ? src.mode : "point";
  const boxWidth =
    typeof src.boxWidth === "number" && Number.isFinite(src.boxWidth)
      ? Math.max(8, Math.round(src.boxWidth))
      : 80;
  const boxHeight =
    typeof src.boxHeight === "number" && Number.isFinite(src.boxHeight)
      ? Math.max(8, Math.round(src.boxHeight))
      : 32;

  return {
    version: 1,
    content,
    fontId,
    fontSize,
    color: color as PackedColor,
    align,
    lineHeight,
    letterSpacing,
    lineGap,
    x,
    y,
    mode,
    boxWidth,
    boxHeight,
  };
}

/**
 * Translates a text layer anchor/box in place by integer canvas pixels.
 */
export function translateTextLayerData(
  data: TextLayerData,
  dx: number,
  dy: number
): void {
  data.x = Math.round(data.x + dx);
  data.y = Math.round(data.y + dy);
}

/**
 * Clamps text font size into supported range.
 */
export function clampFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_FONT_SIZE;
  return Math.max(MIN_TEXT_FONT_SIZE, Math.min(MAX_TEXT_FONT_SIZE, Math.round(size)));
}

/**
 * Clamps line height multiplier into a reasonable range.
 */
export function clampLineHeight(lh: number): number {
  if (!Number.isFinite(lh)) return DEFAULT_TEXT_LINE_HEIGHT;
  return Math.max(0.8, Math.min(4, Math.round(lh * 100) / 100));
}

/**
 * Clamps per-character tracking (in native 1× logical pixels).
 */
export function clampLetterSpacing(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LETTER_SPACING;
  return Math.max(-2, Math.min(16, Math.round(value)));
}

/**
 * Clamps extra vertical gap between lines (in native 1× logical pixels).
 */
export function clampLineGap(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LINE_GAP;
  return Math.max(-4, Math.min(64, Math.round(value)));
}

export interface TextLineToken {
  text: string;
  x: number;
  width: number;
}

export interface TextLayoutLine {
  /** Full text of the line (used for left/center/right drawing). */
  raw: string;
  /** Positioned runs (used for justified spacing and accurate measurement). */
  tokens: TextLineToken[];
  /** Baseline Y offset relative to `data.y` (top edge of line box). */
  y: number;
  /** Measured horizontal width of the line (including justification when applied). */
  width: number;
  /** True when this is the final line of a paragraph (never justified). */
  isParagraphEnd: boolean;
}

export interface TextLayoutResult {
  lines: TextLayoutLine[];
  lineStepPx: number;
  maxWidth: number;
  totalHeight: number;
  /** Axis-aligned bounding box of the laid-out text in canvas coordinates. */
  bounds: { x: number; y: number; w: number; h: number };
}

/**
 * Wraps a single paragraph into lines constrained to `maxWidth`.
 * Breaks on spaces when possible, and breaks individual long words/CJK runs when necessary.
 */
function wrapParagraph(
  paragraph: string,
  maxWidth: number,
  measure: (text: string) => number
): string[] {
  if (paragraph.length === 0) return [""];
  if (measure(paragraph) <= maxWidth) return [paragraph];

  const lines: string[] = [];
  // Split into whitespace-delimited chunks while preserving internal spaces.
  const words = paragraph.split(/(\s+)/).filter((part) => part.length > 0);
  let current = "";

  const pushCharWrapped = (word: string) => {
    let chunk = "";
    for (const ch of word) {
      const candidate = chunk + ch;
      if (chunk.length > 0 && measure(candidate) > maxWidth) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk = candidate;
      }
    }
    if (chunk.length > 0) {
      current = chunk;
    }
  };

  for (const part of words) {
    const isSpace = /^\s+$/.test(part);
    const candidate = current + part;
    if (measure(candidate) <= maxWidth) {
      current = candidate;
      continue;
    }

    if (isSpace) {
      // Drop trailing space at wrap boundary.
      lines.push(current);
      current = "";
      continue;
    }

    if (current.length > 0) {
      lines.push(current.replace(/\s+$/, ""));
      current = "";
    }

    if (measure(part) <= maxWidth) {
      current = part;
    } else {
      pushCharWrapped(part);
    }
  }

  if (current.length > 0 || lines.length === 0) {
    lines.push(current.replace(/\s+$/, ""));
  }
  return lines;
}

/**
 * Computes line wrapping, horizontal alignment (`left | center | right | justify`),
 * and exact canvas bounding box for both point and box text layers.
 */
export function computeTextLayout(
  data: TextLayerData,
  measure: (text: string) => number,
  options?: { baseLineHeightPx?: number }
): TextLayoutResult {
  const lineGap = clampLineGap(data.lineGap ?? DEFAULT_LINE_GAP);
  const baseHeight =
    options?.baseLineHeightPx !== undefined && options.baseLineHeightPx > 0
      ? Math.ceil(options.baseLineHeightPx)
      : Math.max(1, Math.round(data.fontSize * data.lineHeight));
  const lineStepPx = Math.max(
    1,
    options?.baseLineHeightPx !== undefined ? baseHeight + lineGap : baseHeight
  );
  const normalized = data.content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const paragraphs = normalized.split("\n");

  const wrapped: Array<{ raw: string; isParagraphEnd: boolean }> = [];
  for (const para of paragraphs) {
    if (data.mode === "box") {
      const lines = wrapParagraph(para, Math.max(8, data.boxWidth), measure);
      for (let i = 0; i < lines.length; i++) {
        wrapped.push({
          raw: lines[i],
          isParagraphEnd: i === lines.length - 1,
        });
      }
    } else {
      wrapped.push({ raw: para, isParagraphEnd: true });
    }
  }

  const minSpaceWidth = Math.max(1, Math.ceil(measure(" ")));
  const lines: TextLayoutLine[] = [];
  let maxWidth = 0;

  for (let i = 0; i < wrapped.length; i++) {
    const entry = wrapped[i];
    const lineWidth = measure(entry.raw);
    const y = i * lineStepPx;

    if (
      data.align === "justify" &&
      data.mode === "box" &&
      !entry.isParagraphEnd
    ) {
      const words = entry.raw.trim().split(/\s+/).filter((w) => w.length > 0);
      if (words.length >= 2) {
        const wordsWidth = words.reduce((acc, w) => acc + measure(w), 0);
        const targetW = Math.max(8, data.boxWidth);
        const gapCount = words.length - 1;
        const minTotalGaps = gapCount * minSpaceWidth;
        const extra = Math.max(minTotalGaps, targetW - wordsWidth);
        const gapW = extra / gapCount;
        const tokens: TextLineToken[] = [];
        let cursor = 0;
        for (let wi = 0; wi < words.length; wi++) {
          const w = words[wi];
          const ww = measure(w);
          const xInt = Math.round(cursor);
          tokens.push({
            text: w,
            x: xInt,
            width: ww,
          });
          cursor = Math.max(xInt + Math.ceil(ww) + minSpaceWidth, cursor + ww + gapW);
        }
        const finalWidth = Math.max(targetW, Math.round(cursor - gapW));
        lines.push({
          raw: entry.raw,
          tokens,
          y,
          width: finalWidth,
          isParagraphEnd: false,
        });
        if (finalWidth > maxWidth) maxWidth = finalWidth;
        continue;
      }
    }

    let offsetX = 0;
    if (data.mode === "box") {
      const boxW = Math.max(8, data.boxWidth);
      if (data.align === "center") {
        offsetX = Math.round((boxW - lineWidth) / 2);
      } else if (data.align === "right") {
        offsetX = Math.round(boxW - lineWidth);
      }
    } else {
      if (data.align === "center") {
        offsetX = Math.round(-lineWidth / 2);
      } else if (data.align === "right") {
        offsetX = Math.round(-lineWidth);
      }
    }

    lines.push({
      raw: entry.raw,
      tokens: [{ text: entry.raw, x: offsetX, width: lineWidth }],
      y,
      width: lineWidth,
      isParagraphEnd: entry.isParagraphEnd,
    });
    if (lineWidth > maxWidth) maxWidth = lineWidth;
  }

  const totalHeight = Math.max(lineStepPx, wrapped.length * lineStepPx);

  let boundsX = data.x;
  let boundsW = data.mode === "box" ? Math.max(8, data.boxWidth) : Math.max(1, Math.ceil(maxWidth));
  if (data.mode === "point") {
    if (data.align === "center") {
      boundsX = Math.round(data.x - boundsW / 2);
    } else if (data.align === "right") {
      boundsX = Math.round(data.x - boundsW);
    }
  }
  const boundsH =
    data.mode === "box" ? Math.max(data.boxHeight, totalHeight) : totalHeight;

  return {
    lines,
    lineStepPx,
    maxWidth,
    totalHeight,
    bounds: {
      x: boundsX,
      y: data.y,
      w: boundsW,
      h: boundsH,
    },
  };
}

/**
 * Generates a short human-friendly layer name from text content.
 */
export function deriveTextLayerName(content: string): string {
  const firstLine = content.split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return "Text";
  return firstLine.length > 24 ? `${firstLine.slice(0, 24)}…` : firstLine;
}
