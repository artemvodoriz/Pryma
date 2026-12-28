import { extractWindowFromUnified } from "./layerOverscan";
import type { LayerOverscan } from "./types";

export interface SpriteSheetGridConfig {
  cols: number;
  rows: number;
  frameWidth: number;
  frameHeight: number;
  offsetX: number;
  offsetY: number;
  spacingX: number;
  spacingY: number;
}

export type SpriteSheetDetectReason =
  | "transparent-gutters"
  | "square-division"
  | "tile-size"
  | "manual";

export interface SpriteSheetDetection extends SpriteSheetGridConfig {
  autoDetected: boolean;
  reason: SpriteSheetDetectReason;
}

export type SpriteSheetOrder = "row-major" | "col-major";

export interface SpriteSheetSlice {
  index: number;
  col: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
  pixels: Uint32Array;
  empty: boolean;
}

export interface ImportFrameInput {
  pixels: Uint32Array;
  width: number;
  height: number;
  delayMs: number;
  /** Original slice indices when coming from a sprite sheet. */
  sourceIndices?: number[];
  /** Optional display label (e.g. filename for sequence import). */
  label?: string;
}

export interface CollapsedImportFrame {
  pixels: Uint32Array;
  width: number;
  height: number;
  delayMs: number;
  /** Number of consecutive source frames collapsed into this cel. */
  repeatCount: number;
  sourceIndices: number[];
  label?: string;
}

export type ImportFrameStatus =
  | "empty"
  | "unique"
  | "merged"
  | "split"
  | "clone"
  | "uncloned";

export interface ImportFramePlanItem {
  /** Stable identifier for this source frame (e.g. slice index or sequence file ID). */
  key: string;
  sourceIndex: number;
  status: ImportFrameStatus;
  /** Index of the resulting cel in `ImportPlan.cels` (null for empty skipped frames). */
  celIndex: number | null;
  /** 1-based layer number for display (e.g. `#1`, `C1`, `=1`). */
  layerNumber: number | null;
  /** Whether the frame could be merged with the immediately preceding frame. */
  canToggleMerge: boolean;
  /** Whether the frame matches an earlier non-adjacent unique layer and can be a clone. */
  canToggleClone: boolean;
  /** Target 1-based layer number this frame merges into or clones from. */
  matchLayerNumber: number | null;
}

export interface ImportCelPlan {
  /** Index of this cel inside `ImportPlan.cels`. */
  celIndex: number;
  /** 1-based display number of the underlying LayerNode (shared by clones). */
  layerNumber: number;
  /** True when this cel reuses an earlier LayerNode as a Pryma clone (`isClone: true`). */
  isClone: boolean;
  /** When `isClone`, references the original unique cel's `layerNumber`. */
  cloneOfLayerNumber: number | null;
  pixels: Uint32Array;
  width: number;
  height: number;
  delayMs: number;
  repeatCount: number;
  sourceKeys: string[];
  label?: string;
}

export interface ImportPlanOptions {
  skipEmpty: boolean;
  mergeIdentical: boolean;
  detectClones: boolean;
  /** Keys for adjacent duplicates whose merge state is inverted relative to `mergeIdentical`. */
  toggledMergeKeys?: ReadonlySet<string>;
  /** Keys for non-adjacent matches whose clone state is inverted relative to `detectClones`. */
  toggledCloneKeys?: ReadonlySet<string>;
}

export interface ImportPlan {
  cels: ImportCelPlan[];
  items: ImportFramePlanItem[];
  uniqueLayerCount: number;
  cloneCelCount: number;
  mergedCount: number;
  emptySkippedCount: number;
}

export interface ImportPlanFrameInput extends ImportFrameInput {
  key?: string;
}

/**
 * Builds the full import plan supporting:
 * - skipping empty transparent frames
 * - merging consecutive 100% identical frames into a single longer cel
 * - turning non-adjacent 100% identical frames into Pryma clone cels (`isClone: true`)
 * - per-frame manual toggles inverting merge or clone state directly from preview
 */
export function buildImportPlan(
  frames: ImportPlanFrameInput[],
  options: ImportPlanOptions
): ImportPlan {
  const cels: ImportCelPlan[] = [];
  const items: ImportFramePlanItem[] = [];
  const uniqueLayerCels: ImportCelPlan[] = [];
  const toggledMerge = options.toggledMergeKeys;
  const toggledClone = options.toggledCloneKeys;

  let prevKeptPixels: Uint32Array | null = null;
  let prevKeptW = 0;
  let prevKeptH = 0;
  let prevCel: ImportCelPlan | null = null;
  let mergedCount = 0;
  let cloneCelCount = 0;
  let emptySkippedCount = 0;

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const key = f.key ?? String(i);
    const delayMs = f.delayMs > 0 ? f.delayMs : 100;

    if (options.skipEmpty && isFrameEmpty(f.pixels)) {
      emptySkippedCount++;
      items.push({
        key,
        sourceIndex: i,
        status: "empty",
        celIndex: null,
        layerNumber: null,
        canToggleMerge: false,
        canToggleClone: false,
        matchLayerNumber: null,
      });
      continue;
    }

    const matchesPrev =
      prevKeptPixels !== null &&
      prevCel !== null &&
      prevKeptW === f.width &&
      prevKeptH === f.height &&
      areFramesIdentical(prevKeptPixels, f.pixels);

    if (matchesPrev && prevCel) {
      const shouldMerge = toggledMerge?.has(key)
        ? !options.mergeIdentical
        : options.mergeIdentical;

      if (shouldMerge) {
        prevCel.delayMs += delayMs;
        prevCel.repeatCount += 1;
        prevCel.sourceKeys.push(key);
        mergedCount++;
        items.push({
          key,
          sourceIndex: i,
          status: "merged",
          celIndex: prevCel.celIndex,
          layerNumber: prevCel.layerNumber,
          canToggleMerge: true,
          canToggleClone: false,
          matchLayerNumber: prevCel.layerNumber,
        });
        continue;
      }

      // User opted out of merging this adjacent duplicate -> keep as separate layer
      const layerNumber = uniqueLayerCels.length + 1;
      const newCel: ImportCelPlan = {
        celIndex: cels.length,
        layerNumber,
        isClone: false,
        cloneOfLayerNumber: null,
        pixels: f.pixels,
        width: f.width,
        height: f.height,
        delayMs,
        repeatCount: 1,
        sourceKeys: [key],
        label: f.label,
      };
      cels.push(newCel);
      uniqueLayerCels.push(newCel);
      items.push({
        key,
        sourceIndex: i,
        status: "split",
        celIndex: newCel.celIndex,
        layerNumber,
        canToggleMerge: true,
        canToggleClone: false,
        matchLayerNumber: prevCel.layerNumber,
      });
      prevKeptPixels = f.pixels;
      prevKeptW = f.width;
      prevKeptH = f.height;
      prevCel = newCel;
      continue;
    }

    // Check earlier non-adjacent unique layers for clone match
    let matchedOriginal: ImportCelPlan | null = null;
    for (const u of uniqueLayerCels) {
      if (
        u.width === f.width &&
        u.height === f.height &&
        areFramesIdentical(u.pixels, f.pixels)
      ) {
        matchedOriginal = u;
        break;
      }
    }

    if (matchedOriginal) {
      const shouldClone = toggledClone?.has(key)
        ? !options.detectClones
        : options.detectClones;

      if (shouldClone) {
        const cloneCel: ImportCelPlan = {
          celIndex: cels.length,
          layerNumber: matchedOriginal.layerNumber,
          isClone: true,
          cloneOfLayerNumber: matchedOriginal.layerNumber,
          pixels: f.pixels,
          width: f.width,
          height: f.height,
          delayMs,
          repeatCount: 1,
          sourceKeys: [key],
          label: f.label,
        };
        cels.push(cloneCel);
        cloneCelCount++;
        items.push({
          key,
          sourceIndex: i,
          status: "clone",
          celIndex: cloneCel.celIndex,
          layerNumber: matchedOriginal.layerNumber,
          canToggleMerge: false,
          canToggleClone: true,
          matchLayerNumber: matchedOriginal.layerNumber,
        });
        prevKeptPixels = f.pixels;
        prevKeptW = f.width;
        prevKeptH = f.height;
        prevCel = cloneCel;
        continue;
      }

      // User opted out of cloning -> keep as distinct unique layer
      const layerNumber = uniqueLayerCels.length + 1;
      const newCel: ImportCelPlan = {
        celIndex: cels.length,
        layerNumber,
        isClone: false,
        cloneOfLayerNumber: null,
        pixels: f.pixels,
        width: f.width,
        height: f.height,
        delayMs,
        repeatCount: 1,
        sourceKeys: [key],
        label: f.label,
      };
      cels.push(newCel);
      uniqueLayerCels.push(newCel);
      items.push({
        key,
        sourceIndex: i,
        status: "uncloned",
        celIndex: newCel.celIndex,
        layerNumber,
        canToggleMerge: false,
        canToggleClone: true,
        matchLayerNumber: matchedOriginal.layerNumber,
      });
      prevKeptPixels = f.pixels;
      prevKeptW = f.width;
      prevKeptH = f.height;
      prevCel = newCel;
      continue;
    }

    // Fresh unique frame
    const layerNumber = uniqueLayerCels.length + 1;
    const newCel: ImportCelPlan = {
      celIndex: cels.length,
      layerNumber,
      isClone: false,
      cloneOfLayerNumber: null,
      pixels: f.pixels,
      width: f.width,
      height: f.height,
      delayMs,
      repeatCount: 1,
      sourceKeys: [key],
      label: f.label,
    };
    cels.push(newCel);
    uniqueLayerCels.push(newCel);
    items.push({
      key,
      sourceIndex: i,
      status: "unique",
      celIndex: newCel.celIndex,
      layerNumber,
      canToggleMerge: false,
      canToggleClone: false,
      matchLayerNumber: null,
    });
    prevKeptPixels = f.pixels;
    prevKeptW = f.width;
    prevKeptH = f.height;
    prevCel = newCel;
  }

  return {
    cels,
    items,
    uniqueLayerCount: uniqueLayerCels.length,
    cloneCelCount,
    mergedCount,
    emptySkippedCount,
  };
}

export interface OptimalTimelineTiming {
  fps: number;
  durations: number[];
  totalFrames: number;
}

/**
 * Returns true if every pixel in the packed ABGR buffer is completely transparent.
 */
export function isFrameEmpty(pixels: Uint32Array): boolean {
  for (let i = 0; i < pixels.length; i++) {
    if ((pixels[i] >>> 24) !== 0) return false;
  }
  return true;
}

/**
 * Returns true when two packed ABGR buffers are 100% visually identical.
 * Fully transparent pixels (alpha === 0) are treated as equal regardless of RGB.
 */
export function areFramesIdentical(a: Uint32Array, b: Uint32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const pa = a[i] >>> 0;
    const pb = b[i] >>> 0;
    if (pa === pb) continue;
    if ((pa >>> 24) === 0 && (pb >>> 24) === 0) continue;
    return false;
  }
  return true;
}

/**
 * Natural alphanumeric comparator (`frame_2` before `frame_10`).
 */
export function naturalCompareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/**
 * Derives a clean animation/folder name from a list of sequence filenames.
 */
export function deriveCommonSequenceName(names: string[]): string {
  if (names.length === 0) return "Imported";
  const bases = names.map((n) => {
    const base = n.split(/[\\/]/).pop() ?? n;
    const dot = base.lastIndexOf(".");
    return dot > 0 ? base.slice(0, dot) : base;
  });
  if (bases.length === 1) return bases[0] || "Imported";

  let prefix = bases[0];
  for (let i = 1; i < bases.length; i++) {
    let j = 0;
    const maxLen = Math.min(prefix.length, bases[i].length);
    while (j < maxLen && prefix[j] === bases[i][j]) j++;
    prefix = prefix.slice(0, j);
    if (!prefix) break;
  }

  const cleaned = prefix.replace(/[\s._\-#]+$/, "").replace(/\d+$/, "").replace(/[\s._\-#]+$/, "");
  return cleaned.length > 0 ? cleaned : bases[0] || "Imported";
}

interface AxisSpan {
  start: number;
  end: number; // inclusive
}

function collectOpaqueSpans(hasInk: Uint8Array): AxisSpan[] {
  const spans: AxisSpan[] = [];
  let inSpan = false;
  let start = 0;
  for (let i = 0; i < hasInk.length; i++) {
    if (hasInk[i] && !inSpan) {
      inSpan = true;
      start = i;
    } else if (!hasInk[i] && inSpan) {
      inSpan = false;
      spans.push({ start, end: i - 1 });
    }
  }
  if (inSpan) {
    spans.push({ start, end: hasInk.length - 1 });
  }
  return spans;
}

/**
 * Attempts to detect a regular grid count along one axis using transparent gutters.
 * Returns null if no clean periodic split is found.
 */
function detectRegularAxisDivision(
  totalSize: number,
  hasInk: Uint8Array,
  spans: AxisSpan[]
): { count: number; frameSize: number; offset: number; spacing: number } | null {
  if (spans.length <= 1) return null;

  // 1) Exact periodic spacing=0..8 grid where every gutter column/row is completely empty
  for (let count = Math.min(spans.length, 64); count >= 2; count--) {
    // Check spacing = 0 first (most common pixel-art sheet layout)
    if (totalSize % count === 0) {
      const cellSize = totalSize / count;
      let clean = true;
      // Verify no opaque span crosses an internal boundary
      for (const s of spans) {
        if (Math.floor(s.start / cellSize) !== Math.floor(s.end / cellSize)) {
          clean = false;
          break;
        }
      }
      if (clean) {
        return { count, frameSize: cellSize, offset: 0, spacing: 0 };
      }
    }

    // Check uniform non-zero gutters (1..8px) with zero offset
    for (let spacing = 1; spacing <= 8; spacing++) {
      const usable = totalSize - (count - 1) * spacing;
      if (usable <= 0 || usable % count !== 0) continue;
      const cellSize = usable / count;
      if (cellSize < 2) continue;

      let clean = true;
      for (let i = 0; i < count - 1; i++) {
        const gStart = i * (cellSize + spacing) + cellSize;
        for (let g = gStart; g < gStart + spacing; g++) {
          if (hasInk[g]) {
            clean = false;
            break;
          }
        }
        if (!clean) break;
      }
      if (clean) {
        return { count, frameSize: cellSize, offset: 0, spacing };
      }
    }
  }

  // 2) Uniform pitch derived directly from span starts (supports centered offset/padding)
  if (spans.length >= 2) {
    const firstPitch = spans[1].start - spans[0].start;
    let uniform = firstPitch >= 2;
    let maxSpanLen = spans[0].end - spans[0].start + 1;
    for (let i = 1; i < spans.length; i++) {
      const len = spans[i].end - spans[i].start + 1;
      if (len > maxSpanLen) maxSpanLen = len;
      if (i >= 2 && spans[i].start - spans[i - 1].start !== firstPitch) {
        uniform = false;
      }
    }
    if (uniform && maxSpanLen <= firstPitch) {
      const count = spans.length;
      const frameSize = maxSpanLen;
      const spacing = firstPitch - frameSize;
      const offset = Math.max(0, spans[0].start);
      if (offset + count * frameSize + (count - 1) * spacing <= totalSize) {
        return { count, frameSize, offset, spacing };
      }
    }
  }

  return null;
}

function countBoundaryInkHits(
  pixels: Uint32Array,
  width: number,
  height: number,
  cols: number,
  rows: number
): number {
  const fw = width / cols;
  const fh = height / rows;
  let hits = 0;
  for (let c = 1; c < cols; c++) {
    const x = c * fw;
    for (let y = 0; y < height; y++) {
      const leftA = pixels[y * width + x - 1] >>> 24;
      const rightA = pixels[y * width + x] >>> 24;
      if (leftA > 0 && rightA > 0) hits++;
    }
  }
  for (let r = 1; r < rows; r++) {
    const y = r * fh;
    const rowOff = y * width;
    const prevOff = (y - 1) * width;
    for (let x = 0; x < width; x++) {
      const topA = pixels[prevOff + x] >>> 24;
      const botA = pixels[rowOff + x] >>> 24;
      if (topA > 0 && botA > 0) hits++;
    }
  }
  return hits;
}

/**
 * Automatically detects sprite sheet grid dimensions (cols x rows, frame size,
 * offset, and spacing). Falls back to `autoDetected: false` when ambiguous.
 */
export function detectSpriteSheetGrid(
  pixels: Uint32Array,
  width: number,
  height: number
): SpriteSheetDetection {
  const colHasInk = new Uint8Array(width);
  const rowHasInk = new Uint8Array(height);
  let hasTransparency = false;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const a = pixels[rowOff + x] >>> 24;
      if (a === 0) {
        hasTransparency = true;
      } else {
        colHasInk[x] = 1;
        rowHasInk[y] = 1;
      }
    }
  }

  // Strategy 1: Transparent gutters between sprites
  if (hasTransparency) {
    const xSpans = collectOpaqueSpans(colHasInk);
    const ySpans = collectOpaqueSpans(rowHasInk);
    const xAxis = detectRegularAxisDivision(width, colHasInk, xSpans);
    const yAxis = detectRegularAxisDivision(height, rowHasInk, ySpans);

    if (xAxis || yAxis) {
      const cols = xAxis ? xAxis.count : 1;
      const rows = yAxis ? yAxis.count : 1;
      const frameWidth = xAxis ? xAxis.frameSize : width;
      const frameHeight = yAxis ? yAxis.frameSize : height;
      const offsetX = xAxis ? xAxis.offset : 0;
      const offsetY = yAxis ? yAxis.offset : 0;
      const spacingX = xAxis ? xAxis.spacing : 0;
      const spacingY = yAxis ? yAxis.spacing : 0;

      // Single-row/single-col refinement: if one axis detected cleanly and the
      // other axis divides cleanly into matching frame dimensions (square cells)
      if (xAxis && !yAxis && ySpans.length === 1 && height % frameWidth === 0 && height / frameWidth > 1) {
        return {
          cols,
          rows: height / frameWidth,
          frameWidth,
          frameHeight: frameWidth,
          offsetX,
          offsetY: 0,
          spacingX,
          spacingY: 0,
          autoDetected: true,
          reason: "transparent-gutters",
        };
      }
      if (!xAxis && yAxis && xSpans.length === 1 && width % frameHeight === 0 && width / frameHeight > 1) {
        return {
          cols: width / frameHeight,
          rows,
          frameWidth: frameHeight,
          frameHeight,
          offsetX: 0,
          offsetY,
          spacingX: 0,
          spacingY,
          autoDetected: true,
          reason: "transparent-gutters",
        };
      }

      return {
        cols,
        rows,
        frameWidth,
        frameHeight,
        offsetX,
        offsetY,
        spacingX,
        spacingY,
        autoDetected: true,
        reason: "transparent-gutters",
      };
    }
  }

  // Strategy 2: Exact square strip division (e.g. 256x64 -> 4x1)
  if (width > height && width % height === 0 && width / height <= 64) {
    const cols = width / height;
    return {
      cols,
      rows: 1,
      frameWidth: height,
      frameHeight: height,
      offsetX: 0,
      offsetY: 0,
      spacingX: 0,
      spacingY: 0,
      autoDetected: true,
      reason: "square-division",
    };
  }
  if (height > width && height % width === 0 && height / width <= 64) {
    const rows = height / width;
    return {
      cols: 1,
      rows,
      frameWidth: width,
      frameHeight: width,
      offsetX: 0,
      offsetY: 0,
      spacingX: 0,
      spacingY: 0,
      autoDetected: true,
      reason: "square-division",
    };
  }

  // Strategy 3: Common pixel-art square tile sizes with zero opaque edge crossings
  if (hasTransparency) {
    const candidates = [128, 96, 64, 48, 32, 24, 16, 12, 8];
    for (const tile of candidates) {
      if (width % tile !== 0 || height % tile !== 0) continue;
      const cols = width / tile;
      const rows = height / tile;
      if (cols === 1 && rows === 1) continue;
      if (cols > 64 || rows > 64) continue;
      if (countBoundaryInkHits(pixels, width, height, cols, rows) === 0) {
        return {
          cols,
          rows,
          frameWidth: tile,
          frameHeight: tile,
          offsetX: 0,
          offsetY: 0,
          spacingX: 0,
          spacingY: 0,
          autoDetected: true,
          reason: "tile-size",
        };
      }
    }
  }

  // Fallback: manual entry required
  return {
    cols: 1,
    rows: 1,
    frameWidth: width,
    frameHeight: height,
    offsetX: 0,
    offsetY: 0,
    spacingX: 0,
    spacingY: 0,
    autoDetected: false,
    reason: "manual",
  };
}

/**
 * Computes frame width/height from cols/rows, offset, and spacing.
 */
export function resolveGridFromColsRows(
  sheetWidth: number,
  sheetHeight: number,
  cols: number,
  rows: number,
  offsetX = 0,
  offsetY = 0,
  spacingX = 0,
  spacingY = 0
): SpriteSheetGridConfig {
  const safeCols = Math.max(1, Math.min(256, Math.floor(cols || 1)));
  const safeRows = Math.max(1, Math.min(256, Math.floor(rows || 1)));
  const ox = Math.max(0, Math.floor(offsetX || 0));
  const oy = Math.max(0, Math.floor(offsetY || 0));
  const sx = Math.max(0, Math.floor(spacingX || 0));
  const sy = Math.max(0, Math.floor(spacingY || 0));

  const availW = Math.max(1, sheetWidth - ox - (safeCols - 1) * sx);
  const availH = Math.max(1, sheetHeight - oy - (safeRows - 1) * sy);
  return {
    cols: safeCols,
    rows: safeRows,
    frameWidth: Math.max(1, Math.floor(availW / safeCols)),
    frameHeight: Math.max(1, Math.floor(availH / safeRows)),
    offsetX: ox,
    offsetY: oy,
    spacingX: sx,
    spacingY: sy,
  };
}

/**
 * Slices a sprite sheet buffer into individual cell buffers in the chosen scan order.
 */
export function sliceSpriteSheet(
  pixels: Uint32Array,
  sheetWidth: number,
  sheetHeight: number,
  grid: SpriteSheetGridConfig,
  order: SpriteSheetOrder = "row-major"
): SpriteSheetSlice[] {
  const fw = Math.max(1, Math.floor(grid.frameWidth));
  const fh = Math.max(1, Math.floor(grid.frameHeight));
  const cols = Math.max(1, Math.floor(grid.cols));
  const rows = Math.max(1, Math.floor(grid.rows));
  const ox = Math.floor(grid.offsetX || 0);
  const oy = Math.floor(grid.offsetY || 0);
  const sx = Math.floor(grid.spacingX || 0);
  const sy = Math.floor(grid.spacingY || 0);

  const slices: SpriteSheetSlice[] = [];
  const total = cols * rows;

  for (let i = 0; i < total; i++) {
    const col = order === "row-major" ? i % cols : Math.floor(i / rows);
    const row = order === "row-major" ? Math.floor(i / cols) : i % rows;
    const startX = ox + col * (fw + sx);
    const startY = oy + row * (fh + sy);

    const frame = new Uint32Array(fw * fh);
    let empty = true;
    for (let y = 0; y < fh; y++) {
      const syPos = startY + y;
      if (syPos < 0 || syPos >= sheetHeight) continue;
      const srcRow = syPos * sheetWidth;
      const dstRow = y * fw;
      for (let x = 0; x < fw; x++) {
        const sxPos = startX + x;
        if (sxPos < 0 || sxPos >= sheetWidth) continue;
        const px = pixels[srcRow + sxPos];
        frame[dstRow + x] = px;
        if ((px >>> 24) !== 0) empty = false;
      }
    }

    slices.push({
      index: i,
      col,
      row,
      x: startX,
      y: startY,
      width: fw,
      height: fh,
      pixels: frame,
      empty,
    });
  }

  return slices;
}

/**
 * Filters empty frames (optional) and merges consecutive 100% identical frames
 * into a single cel with combined delayMs and repeatCount.
 */
export function collapseImportFrames(
  frames: ImportFrameInput[],
  options: { skipEmpty: boolean; mergeIdentical: boolean }
): CollapsedImportFrame[] {
  const out: CollapsedImportFrame[] = [];

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (options.skipEmpty && isFrameEmpty(f.pixels)) continue;

    const indices = f.sourceIndices ? [...f.sourceIndices] : [i];
    const prev = out[out.length - 1];
    if (
      options.mergeIdentical &&
      prev &&
      prev.width === f.width &&
      prev.height === f.height &&
      areFramesIdentical(prev.pixels, f.pixels)
    ) {
      prev.delayMs += Math.max(0, f.delayMs);
      prev.repeatCount += 1;
      prev.sourceIndices.push(...indices);
      continue;
    }

    out.push({
      pixels: f.pixels,
      width: f.width,
      height: f.height,
      delayMs: f.delayMs > 0 ? f.delayMs : 100,
      repeatCount: 1,
      sourceIndices: indices,
      label: f.label,
    });
  }

  return out;
}

/**
 * Canonical frame-rate presets supported by Pryma's timeline.
 */
export const PRYMA_BASE_FPS_PRESETS = [10, 12, 20, 24] as const;

/**
 * Returns the allowed animation FPS options when importing into an existing
 * document without changing its timeline FPS. Matches the document's FPS and
 * any standard Pryma presets (10, 12, 20, 24) that evenly divide it so each
 * imported frame spans an exact integer number of timeline frames.
 */
export function getAllowedImportFpsForDoc(docFps: number): number[] {
  const base = Math.max(1, Math.round(docFps || 12));
  const options = new Set<number>([base]);
  for (const preset of PRYMA_BASE_FPS_PRESETS) {
    if (preset <= base && base % preset === 0) {
      options.add(preset);
    }
  }
  return Array.from(options).sort((a, b) => a - b);
}

/**
 * Computes an optimal timeline FPS and integer cel durations preserving
 * per-frame delay ratios from animated GIF/WebP files.
 * When `allowedFps` is provided, selection is restricted strictly to those values.
 */
export function computeOptimalTimelineTiming(
  delaysMs: number[],
  overrideFps?: number,
  allowedFps?: readonly number[]
): OptimalTimelineTiming {
  if (delaysMs.length === 0) {
    return { fps: overrideFps ?? 12, durations: [], totalFrames: 0 };
  }

  const safeDelays = delaysMs.map((d) => (Number.isFinite(d) && d > 0 ? d : 100));

  if (overrideFps !== undefined && Number.isFinite(overrideFps) && overrideFps > 0) {
    const fps = Math.max(1, Math.min(60, Math.round(overrideFps)));
    const durations = safeDelays.map((d) => Math.max(1, Math.round((d * fps) / 1000)));
    const totalFrames = durations.reduce((a, b) => a + b, 0);
    return { fps, durations, totalFrames };
  }

  const candidates: number[] =
    allowedFps && allowedFps.length > 0
      ? [...allowedFps].sort((a, b) => a - b)
      : (() => {
          const preferred = [10, 12, 8, 15, 20, 24, 25, 30, 50, 60];
          const list: number[] = [...preferred];
          for (let fps = 1; fps <= 60; fps++) {
            if (!list.includes(fps)) list.push(fps);
          }
          return list.sort((a, b) => a - b);
        })();

  if (!allowedFps || allowedFps.length === 0) {
    const allEqual = safeDelays.every((d) => Math.abs(d - safeDelays[0]) < 1);
    if (allEqual) {
      const fps = Math.max(1, Math.min(60, Math.round(1000 / safeDelays[0])));
      return {
        fps,
        durations: safeDelays.map(() => 1),
        totalFrames: safeDelays.length,
      };
    }
  }

  let bestFps = candidates[0] ?? 12;
  let bestScore = Infinity;

  for (const fps of candidates) {
    let maxRelErr = 0;
    let avgRelErr = 0;
    let totalFrames = 0;
    for (const d of safeDelays) {
      const celFrames = Math.max(1, Math.round((d * fps) / 1000));
      const actualMs = (celFrames * 1000) / fps;
      const relErr = Math.abs(actualMs - d) / d;
      if (relErr > maxRelErr) maxRelErr = relErr;
      avgRelErr += relErr;
      totalFrames += celFrames;
    }
    avgRelErr /= safeDelays.length;

    // Pick lowest FPS within 5% max error to avoid bloated timelines
    if (maxRelErr <= 0.05) {
      bestFps = fps;
      break;
    }

    const score = maxRelErr * 10 + avgRelErr * 3 + fps * 0.002 + totalFrames * 0.0001;
    if (score < bestScore) {
      bestScore = score;
      bestFps = fps;
    }
  }

  const durations = safeDelays.map((d) =>
    Math.max(1, Math.round((d * bestFps) / 1000))
  );
  const totalFrames = durations.reduce((a, b) => a + b, 0);
  return { fps: bestFps, durations, totalFrames };
}

/**
 * Centers a decoded frame inside a target canvas size without clipping any pixels:
 * out-of-bounds pixels are preserved in `overscan`.
 */
export function centerFrameInCanvas(
  src: Uint32Array,
  srcW: number,
  srcH: number,
  canvasW: number,
  canvasH: number
): { pixels: Uint32Array; overscan?: LayerOverscan } {
  if (srcW === canvasW && srcH === canvasH) {
    return { pixels: new Uint32Array(src) };
  }

  const ox = Math.floor((canvasW - srcW) / 2);
  const oy = Math.floor((canvasH - srcH) / 2);

  if (ox >= 0 && oy >= 0 && ox + srcW <= canvasW && oy + srcH <= canvasH) {
    const out = new Uint32Array(canvasW * canvasH);
    for (let y = 0; y < srcH; y++) {
      const srcRow = y * srcW;
      const dstRow = (oy + y) * canvasW + ox;
      out.set(src.subarray(srcRow, srcRow + srcW), dstRow);
    }
    return { pixels: out };
  }

  // Non-destructive overflow preserved inside LayerOverscan
  return extractWindowFromUnified(
    {
      pixels: new Uint32Array(src),
      minX: ox,
      minY: oy,
      width: srcW,
      height: srcH,
    },
    { x: 0, y: 0, w: canvasW, h: canvasH }
  );
}
