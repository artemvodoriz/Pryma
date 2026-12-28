import { fontRegistry } from "./fontRegistry";
import {
  DEFAULT_LETTER_SPACING,
  clampLetterSpacing,
  computeTextLayout,
  getIntegerPixelScale,
  type TextLayoutResult,
} from "./textMath";
import { packRgba, unpackRgba, type TextLayerData } from "./types";

let measureCanvas: HTMLCanvasElement | null = null;
let measureCtx: CanvasRenderingContext2D | null = null;
let renderCanvas: HTMLCanvasElement | null = null;
let renderCtx: CanvasRenderingContext2D | null = null;

function getMeasureContext(): CanvasRenderingContext2D {
  if (!measureCanvas) {
    measureCanvas = document.createElement("canvas");
    measureCanvas.width = 4;
    measureCanvas.height = 4;
    measureCtx = measureCanvas.getContext("2d", { willReadFrequently: true });
  }
  return measureCtx!;
}

function getRenderContext(width: number, height: number): CanvasRenderingContext2D {
  if (!renderCanvas) {
    renderCanvas = document.createElement("canvas");
    renderCtx = renderCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (renderCanvas.width !== width) renderCanvas.width = width;
  if (renderCanvas.height !== height) renderCanvas.height = height;
  const ctx = renderCtx!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

/**
 * Builds the CSS font descriptor used for both measurement and rasterization.
 */
export function buildTextCanvasFont(data: TextLayerData): string {
  const family = fontRegistry.getFontFamily(data.fontId);
  return `${Math.max(4, Math.round(data.fontSize))}px "${family}"`;
}

/**
 * Measures a single character's integer pixel advance, accounting for right glyph overhang
 * (`actualBoundingBoxRight`) so consecutive glyphs never collide after alpha thresholding.
 */
function measureGlyphAdvance(ctx: CanvasRenderingContext2D, ch: string): number {
  const m = ctx.measureText(ch);
  if (/^\s$/.test(ch)) {
    return Math.max(1, Math.ceil(m.width));
  }
  const rightOverhang =
    typeof m.actualBoundingBoxRight === "number" && Number.isFinite(m.actualBoundingBoxRight)
      ? m.actualBoundingBoxRight
      : 0;
  return Math.max(1, Math.ceil(Math.max(m.width, rightOverhang)));
}

/**
 * Measures the total integer line width using the exact same per-glyph advance logic used when drawing.
 */
function measureTextPerGlyph(
  ctx: CanvasRenderingContext2D,
  text: string,
  letterSpacing: number
): number {
  if (!text) return 0;
  const chars = Array.from(text);
  let width = 0;
  for (let i = 0; i < chars.length; i++) {
    width += measureGlyphAdvance(ctx, chars[i]);
    if (i < chars.length - 1) {
      width += letterSpacing;
    }
  }
  return Math.max(0, width);
}

/**
 * Draws a run of text glyph-by-glyph on exact integer X/Y coordinates using an
 * `alphabetic` baseline to eliminate subpixel row/column shifts caused by
 * non-integer `hhea`/`OS/2` ascender metrics in some TTF fonts.
 */
function drawTextPerGlyph(
  ctx: CanvasRenderingContext2D,
  text: string,
  startX: number,
  baselineY: number,
  letterSpacing: number
): void {
  if (!text) return;
  const chars = Array.from(text);
  let cursorX = Math.round(startX);
  const drawY = Math.round(baselineY);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    ctx.fillText(ch, cursorX, drawY);
    cursorX += measureGlyphAdvance(ctx, ch);
    if (i < chars.length - 1) {
      cursorX = Math.max(cursorX + letterSpacing, Math.round(startX));
    }
  }
}

interface FontVerticalMetrics {
  ascentPx: number;
  descentPx: number;
  lineHeightPx: number;
}

/**
 * Measures the font's real vertical metrics using ASCII `"Ag|"` so fonts without
 * Cyrillic glyphs never trigger fallback font metrics.
 * `ascentPx` is rounded to the nearest integer pixel so fractional `hhea` ascenders
 * snap squarely onto the integer pixel grid.
 */
function measureFontVerticalMetrics(
  ctx: CanvasRenderingContext2D,
  fallbackFontSize: number
): FontVerticalMetrics {
  const m = ctx.measureText("Ag|");
  const rawAscent =
    typeof m.fontBoundingBoxAscent === "number" && Number.isFinite(m.fontBoundingBoxAscent)
      ? m.fontBoundingBoxAscent
      : typeof m.actualBoundingBoxAscent === "number"
        ? m.actualBoundingBoxAscent
        : 0;
  const rawDescent =
    typeof m.fontBoundingBoxDescent === "number" && Number.isFinite(m.fontBoundingBoxDescent)
      ? m.fontBoundingBoxDescent
      : typeof m.actualBoundingBoxDescent === "number"
        ? m.actualBoundingBoxDescent
        : 0;

  if (rawAscent + rawDescent > 0) {
    const ascentPx = Math.max(1, Math.round(rawAscent));
    const descentPx = Math.max(0, Math.ceil(rawDescent));
    const lineHeightPx = Math.max(
      Math.ceil(fallbackFontSize),
      ascentPx + descentPx
    );
    return { ascentPx, descentPx, lineHeightPx };
  }

  const ascentPx = Math.max(1, Math.round(fallbackFontSize));
  const descentPx = Math.max(0, Math.ceil(fallbackFontSize * 0.25));
  return {
    ascentPx,
    descentPx,
    lineHeightPx: ascentPx + descentPx,
  };
}

function resolvePixelRenderMetrics(data: TextLayerData): {
  isPixelFont: boolean;
  nativeSize: number;
  scale: number;
  letterSpacing: number;
} {
  const meta = fontRegistry.getFontMeta(data.fontId);
  const isSystem = meta?.source === "system";
  const letterSpacing = clampLetterSpacing(
    data.letterSpacing ?? DEFAULT_LETTER_SPACING
  );
  if (isSystem) {
    return {
      isPixelFont: false,
      nativeSize: Math.max(4, Math.round(data.fontSize)),
      scale: 1,
      letterSpacing,
    };
  }
  const nativeSize = Math.max(4, Math.round(meta?.nativeSize ?? 12));
  const scale = getIntegerPixelScale(data.fontSize, nativeSize);
  return {
    isPixelFont: true,
    nativeSize,
    scale,
    letterSpacing,
  };
}

/**
 * Measures and lays out a TextLayerData using the active FontRegistry family.
 * For pixel fonts, layout runs at native 1× grid metrics and multiplies by the exact integer scale
 * so bounding boxes, alignment, and line steps match the rasterized pixel blocks 1:1.
 */
export function measureTextLayerLayout(data: TextLayerData): TextLayoutResult {
  const { isPixelFont, nativeSize, scale, letterSpacing } =
    resolvePixelRenderMetrics(data);
  const ctx = getMeasureContext();
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  if (!isPixelFont || scale === 1) {
    const drawSize = isPixelFont ? nativeSize : data.fontSize;
    const drawData: TextLayerData = { ...data, fontSize: drawSize };
    ctx.font = buildTextCanvasFont(drawData);
    const metrics = measureFontVerticalMetrics(ctx, drawSize);
    return computeTextLayout(
      drawData,
      (text) => measureTextPerGlyph(ctx, text, letterSpacing),
      { baseLineHeightPx: metrics.lineHeightPx }
    );
  }

  const logicalData: TextLayerData = {
    ...data,
    fontSize: nativeSize,
    x: 0,
    y: 0,
    boxWidth: Math.max(4, Math.floor(data.boxWidth / scale)),
    boxHeight: Math.max(4, Math.floor(data.boxHeight / scale)),
  };
  ctx.font = buildTextCanvasFont(logicalData);
  const metrics = measureFontVerticalMetrics(ctx, nativeSize);
  const logical = computeTextLayout(
    logicalData,
    (text) => measureTextPerGlyph(ctx, text, letterSpacing),
    { baseLineHeightPx: metrics.lineHeightPx }
  );

  return {
    lines: logical.lines.map((line) => ({
      raw: line.raw,
      tokens: line.tokens.map((t) => ({
        text: t.text,
        x: Math.round(t.x * scale),
        width: Math.round(t.width * scale),
      })),
      y: Math.round(line.y * scale),
      width: Math.round(line.width * scale),
      isParagraphEnd: line.isParagraphEnd,
    })),
    lineStepPx: logical.lineStepPx * scale,
    maxWidth: Math.round(logical.maxWidth * scale),
    totalHeight: logical.totalHeight * scale,
    bounds: {
      x: Math.round(data.x + logical.bounds.x * scale),
      y: Math.round(data.y + logical.bounds.y * scale),
      w: Math.max(scale, Math.round(logical.bounds.w * scale)),
      h: Math.max(
        data.mode === "box" ? data.boxHeight : 0,
        logical.totalHeight * scale
      ),
    },
  };
}

/**
 * Rasterizes a TextLayerData into a crisp, aliased `docW x docH` ABGR pixel buffer.
 * Uses per-glyph integer placement + real font vertical metrics + integer nearest-neighbor
 * upscaling so glyphs never overlap or distort.
 */
export function rasterizeTextLayerData(
  data: TextLayerData,
  docW: number,
  docH: number
): Uint32Array {
  const out = new Uint32Array(docW * docH);
  if (docW <= 0 || docH <= 0 || data.content.length === 0) {
    return out;
  }

  const [r, g, b] = unpackRgba(data.color);
  const packed = packRgba(r, g, b, 255) >>> 0;
  const { isPixelFont, nativeSize, scale, letterSpacing } =
    resolvePixelRenderMetrics(data);

  // Direct 1× crisp per-glyph render for system fonts or pixel fonts at native 1× scale.
  if (!isPixelFont || scale === 1) {
    const drawData: TextLayerData = isPixelFont
      ? { ...data, fontSize: nativeSize }
      : data;
    const layout = measureTextLayerLayout(drawData);
    const ctx = getRenderContext(docW, docH);
    ctx.font = buildTextCanvasFont(drawData);
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillStyle = "#ffffff";
    const metrics = measureFontVerticalMetrics(ctx, drawData.fontSize);

    const xBase = Math.round(drawData.x);
    const yBase = Math.round(drawData.y);
    for (const line of layout.lines) {
      const baselineY = Math.round(yBase + line.y + metrics.ascentPx);
      for (const token of line.tokens) {
        if (!token.text) continue;
        drawTextPerGlyph(ctx, token.text, xBase + token.x, baselineY, letterSpacing);
      }
    }

    const bytes = ctx.getImageData(0, 0, docW, docH).data;
    for (let i = 0; i < out.length; i++) {
      if (bytes[i * 4 + 3] >= 128) {
        out[i] = packed;
      }
    }
    return out;
  }

  // Integer-scaled pixel-perfect render: draw per-glyph at native 1×, then stamp scale×scale blocks.
  const logicalData: TextLayerData = {
    ...data,
    fontSize: nativeSize,
    x: 0,
    y: 0,
    boxWidth: Math.max(4, Math.floor(data.boxWidth / scale)),
    boxHeight: Math.max(4, Math.floor(data.boxHeight / scale)),
  };
  const mCtx = getMeasureContext();
  mCtx.font = buildTextCanvasFont(logicalData);
  mCtx.textBaseline = "alphabetic";
  mCtx.textAlign = "left";
  const metrics = measureFontVerticalMetrics(mCtx, nativeSize);
  const logicalLayout = computeTextLayout(
    logicalData,
    (text) => measureTextPerGlyph(mCtx, text, letterSpacing),
    { baseLineHeightPx: metrics.lineHeightPx }
  );

  // Determine tight scratch bounds in logical 1× pixels (with safety padding for glyph overhang).
  const pad = Math.max(4, Math.ceil(nativeSize * 0.5));
  const minX = Math.floor(logicalLayout.bounds.x) - pad;
  const minY = Math.floor(logicalLayout.bounds.y) - pad;
  const maxX = Math.ceil(logicalLayout.bounds.x + logicalLayout.bounds.w) + pad;
  const maxY = Math.ceil(logicalLayout.bounds.y + logicalLayout.totalHeight) + pad;
  const scratchW = Math.max(1, maxX - minX);
  const scratchH = Math.max(1, maxY - minY);

  const ctx = getRenderContext(scratchW, scratchH);
  ctx.font = buildTextCanvasFont(logicalData);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = "#ffffff";

  for (const line of logicalLayout.lines) {
    const baselineY = Math.round(line.y - minY + metrics.ascentPx);
    for (const token of line.tokens) {
      if (!token.text) continue;
      drawTextPerGlyph(ctx, token.text, token.x - minX, baselineY, letterSpacing);
    }
  }

  const bytes = ctx.getImageData(0, 0, scratchW, scratchH).data;
  const docAnchorX = Math.round(data.x);
  const docAnchorY = Math.round(data.y);

  for (let ly = 0; ly < scratchH; ly++) {
    const dstY0 = docAnchorY + (minY + ly) * scale;
    const dstY1 = dstY0 + scale;
    if (dstY1 <= 0 || dstY0 >= docH) continue;
    const cy0 = Math.max(0, dstY0);
    const cy1 = Math.min(docH, dstY1);

    const rowOff = ly * scratchW;
    for (let lx = 0; lx < scratchW; lx++) {
      if (bytes[(rowOff + lx) * 4 + 3] < 128) continue;
      const dstX0 = docAnchorX + (minX + lx) * scale;
      const dstX1 = dstX0 + scale;
      if (dstX1 <= 0 || dstX0 >= docW) continue;
      const cx0 = Math.max(0, dstX0);
      const cx1 = Math.min(docW, dstX1);

      for (let dy = cy0; dy < cy1; dy++) {
        const outRow = dy * docW;
        for (let dx = cx0; dx < cx1; dx++) {
          out[outRow + dx] = packed;
        }
      }
    }
  }

  return out;
}
