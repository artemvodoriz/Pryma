import {
  buildUnifiedSelectionBuffer,
  cloneSelectionLayerMasks,
  cloneSelectionOverscan,
  extractSelectionWindowFromUnified,
  getSymmetrySectorIndex,
  isPointInSymmetrySector,
  isSelectionPixelSet,
  isTiledX,
  isTiledY,
  mapSymmetryPoints,
  wrapTileCoord,
  wrapTilePoint,
  type Command,
  type DocumentStore,
  type LayerOverscan,
  type LayerSelectionMask,
  type PackedColor,
  type Rect,
  type SelectionOverscan,
  type SymmetrySource,
  type TiledMode,
} from "../../core";
import type { Point } from "./pixelOps";

export interface SelectionMaskResult {
  mask: Uint8Array;
  overscan?: SelectionOverscan;
  layerMasks?: Map<string, LayerSelectionMask>;
}

export type SelectionMode = "replace" | "add" | "subtract";

export function normalizeRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Rect {
  const minX = Math.min(x0, x1);
  const minY = Math.min(y0, y1);
  const maxX = Math.max(x0, x1);
  const maxY = Math.max(y0, y1);
  return {
    x: minX,
    y: minY,
    w: maxX - minX + 1,
    h: maxY - minY + 1,
  };
}

export function buildRectMask(
  width: number,
  height: number,
  rect: Rect,
  tiledMode: TiledMode = "off"
): Uint8Array {
  const mask = new Uint8Array(width * height);
  if (tiledMode === "off") {
    const x0 = Math.max(0, rect.x);
    const y0 = Math.max(0, rect.y);
    const x1 = Math.min(width, rect.x + rect.w);
    const y1 = Math.min(height, rect.y + rect.h);

    for (let y = y0; y < y1; y++) {
      const rowOffset = y * width;
      for (let x = x0; x < x1; x++) {
        mask[rowOffset + x] = 1;
      }
    }
    return mask;
  }

  const tx = isTiledX(tiledMode);
  const ty = isTiledY(tiledMode);
  const x0 = tx ? rect.x : Math.max(0, rect.x);
  const y0 = ty ? rect.y : Math.max(0, rect.y);
  const x1 = tx ? Math.min(rect.x + rect.w, rect.x + width) : Math.min(width, rect.x + rect.w);
  const y1 = ty ? Math.min(rect.y + rect.h, rect.y + height) : Math.min(height, rect.y + rect.h);

  for (let y = y0; y < y1; y++) {
    const wy = ty ? wrapTileCoord(y, height) : y;
    const rowOffset = wy * width;
    for (let x = x0; x < x1; x++) {
      const wx = tx ? wrapTileCoord(x, width) : x;
      mask[rowOffset + wx] = 1;
    }
  }
  return mask;
}

/**
 * Rasterizes a closed polygon into a binary selection mask, filling the outer
 * contour so self-intersecting loops do not create interior holes.
 */
export function buildLassoMask(
  width: number,
  height: number,
  points: Point[],
  tiledMode: TiledMode = "off"
): Uint8Array {
  const mask = new Uint8Array(width * height);
  if (points.length < 3) return mask;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  // Pad by 1px on all sides so (0, 0) in grid space is guaranteed exterior
  const bMinX = Math.floor(minX) - 1;
  const bMinY = Math.floor(minY) - 1;
  const bMaxX = Math.ceil(maxX) + 1;
  const bMaxY = Math.ceil(maxY) + 1;
  const bW = bMaxX - bMinX + 1;
  const bH = bMaxY - bMinY + 1;

  if (bW <= 0 || bH <= 0 || bW * bH > 4_000_000) {
    return buildLassoMaskScanline(width, height, points, tiledMode);
  }

  // 0 = unvisited, 1 = boundary, 2 = exterior
  const grid = new Uint8Array(bW * bH);
  const mark = (gx: number, gy: number) => {
    if (gx >= 0 && gy >= 0 && gx < bW && gy < bH) {
      grid[gy * bW + gx] = 1;
    }
  };

  const n = points.length;
  for (let i = 0; i < n; i++) {
    const p0 = points[i];
    const p1 = points[(i + 1) % n];
    let x0 = Math.round(p0.x) - bMinX;
    let y0 = Math.round(p0.y) - bMinY;
    const x1 = Math.round(p1.x) - bMinX;
    const y1 = Math.round(p1.y) - bMinY;
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    while (true) {
      mark(x0, y0);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      // Keep the boundary 4-connected so exterior flood fill cannot leak diagonally
      if (e2 > -dy && e2 < dx) {
        mark(x0 + sx, y0);
      }
      if (e2 > -dy) {
        err -= dy;
        x0 += sx;
      }
      if (e2 < dx) {
        err += dx;
        y0 += sy;
      }
    }
  }

  // 4-connected BFS from (0, 0) to mark all exterior cells as 2
  const queue = new Int32Array(bW * bH);
  let head = 0;
  let tail = 0;
  grid[0] = 2;
  queue[tail++] = 0;

  while (head < tail) {
    const idx = queue[head++];
    const gx = idx % bW;
    const gy = (idx - gx) / bW;

    if (gx > 0 && grid[idx - 1] === 0) {
      grid[idx - 1] = 2;
      queue[tail++] = idx - 1;
    }
    if (gx + 1 < bW && grid[idx + 1] === 0) {
      grid[idx + 1] = 2;
      queue[tail++] = idx + 1;
    }
    if (gy > 0 && grid[idx - bW] === 0) {
      grid[idx - bW] = 2;
      queue[tail++] = idx - bW;
    }
    if (gy + 1 < bH && grid[idx + bW] === 0) {
      grid[idx + bW] = 2;
      queue[tail++] = idx + bW;
    }
  }

  if (tiledMode === "off") {
    const xStart = Math.max(0, bMinX);
    const yStart = Math.max(0, bMinY);
    const xEnd = Math.min(width - 1, bMaxX);
    const yEnd = Math.min(height - 1, bMaxY);

    for (let y = yStart; y <= yEnd; y++) {
      const gy = y - bMinY;
      const gridRow = gy * bW;
      const maskRow = y * width;
      for (let x = xStart; x <= xEnd; x++) {
        if (grid[gridRow + (x - bMinX)] !== 2) {
          mask[maskRow + x] = 1;
        }
      }
    }
    return mask;
  }

  const tx = isTiledX(tiledMode);
  const ty = isTiledY(tiledMode);
  const xStart = tx ? bMinX : Math.max(0, bMinX);
  const yStart = ty ? bMinY : Math.max(0, bMinY);
  const xEnd = tx ? bMaxX : Math.min(width - 1, bMaxX);
  const yEnd = ty ? bMaxY : Math.min(height - 1, bMaxY);

  for (let y = yStart; y <= yEnd; y++) {
    const wy = ty ? wrapTileCoord(y, height) : y;
    const gridRow = (y - bMinY) * bW;
    const maskRow = wy * width;
    for (let x = xStart; x <= xEnd; x++) {
      if (grid[gridRow + (x - bMinX)] !== 2) {
        const wx = tx ? wrapTileCoord(x, width) : x;
        mask[maskRow + wx] = 1;
      }
    }
  }

  return mask;
}

function buildLassoMaskScanline(
  width: number,
  height: number,
  points: Point[],
  tiledMode: TiledMode = "off"
): Uint8Array {
  const mask = new Uint8Array(width * height);
  if (points.length < 3) return mask;

  const tx = isTiledX(tiledMode);
  const ty = isTiledY(tiledMode);

  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (!ty) {
    minY = Math.max(0, minY);
    maxY = Math.min(height - 1, maxY);
  }

  const intersections: number[] = [];
  const n = points.length;

  for (let y = minY; y <= maxY; y++) {
    const sy = y + 0.5;
    intersections.length = 0;

    for (let i = 0, j = n - 1; i < n; j = i++) {
      const pi = points[i];
      const pj = points[j];
      const yi = pi.y + 0.5;
      const yj = pj.y + 0.5;

      if ((yi > sy) !== (yj > sy)) {
        const ix = pi.x + 0.5 + ((sy - yi) * (pj.x - pi.x)) / (yj - yi);
        intersections.push(ix);
      }
    }

    intersections.sort((a, b) => a - b);

    const wy = ty ? wrapTileCoord(y, height) : y;
    const rowOffset = wy * width;
    for (let k = 0; k + 1 < intersections.length; k += 2) {
      const rawStart = Math.ceil(intersections[k] - 0.5);
      const rawEnd = Math.floor(intersections[k + 1] - 0.5);
      const xStart = tx ? rawStart : Math.max(0, rawStart);
      const xEnd = tx ? Math.min(rawEnd, rawStart + width - 1) : Math.min(width - 1, rawEnd);
      for (let x = xStart; x <= xEnd; x++) {
        const wx = tx ? wrapTileCoord(x, width) : x;
        mask[rowOffset + wx] = 1;
      }
    }
  }

  return mask;
}

export function combineSelectionMasks(
  base: Uint8Array,
  incoming: Uint8Array,
  mode: SelectionMode
): Uint8Array {
  if (mode === "replace") {
    return incoming;
  }

  const out = new Uint8Array(base.length);
  if (mode === "add") {
    for (let i = 0; i < base.length; i++) {
      out[i] = base[i] | incoming[i];
    }
  } else {
    for (let i = 0; i < base.length; i++) {
      out[i] = incoming[i] !== 0 ? 0 : base[i];
    }
  }
  return out;
}

export function combineSelectionResults(
  baseMask: Uint8Array,
  baseOverscan: SelectionOverscan | undefined,
  incomingMask: Uint8Array,
  incomingOverscan: SelectionOverscan | undefined,
  mode: SelectionMode,
  docW: number,
  docH: number
): SelectionMaskResult {
  if (mode === "replace") {
    return {
      mask: incomingMask,
      overscan: cloneSelectionOverscan(incomingOverscan),
    };
  }

  if (!baseOverscan && !incomingOverscan) {
    return {
      mask: combineSelectionMasks(baseMask, incomingMask, mode),
      overscan: undefined,
    };
  }

  const baseU = buildUnifiedSelectionBuffer(baseMask, baseOverscan, docW, docH);
  const incU = buildUnifiedSelectionBuffer(
    incomingMask,
    incomingOverscan,
    docW,
    docH
  );
  const minX = Math.min(baseU.minX, incU.minX);
  const minY = Math.min(baseU.minY, incU.minY);
  const maxX = Math.max(baseU.minX + baseU.width, incU.minX + incU.width);
  const maxY = Math.max(baseU.minY + baseU.height, incU.minY + incU.height);
  const uW = maxX - minX;
  const uH = maxY - minY;
  const out = new Uint8Array(uW * uH);

  for (let y = minY; y < maxY; y++) {
    const outRow = (y - minY) * uW;
    for (let x = minX; x < maxX; x++) {
      const b = isSelectionPixelSet(baseMask, baseOverscan, docW, docH, x, y);
      const inc = isSelectionPixelSet(
        incomingMask,
        incomingOverscan,
        docW,
        docH,
        x,
        y
      );
      const val = mode === "add" ? b || inc : b && !inc;
      if (val) {
        out[outRow + (x - minX)] = 1;
      }
    }
  }

  return extractSelectionWindowFromUnified(
    { minX, minY, width: uW, height: uH, mask: out },
    { x: 0, y: 0, w: docW, h: docH }
  );
}

export function shiftSelectionResultTiled(
  srcMask: Uint8Array,
  srcOverscan: SelectionOverscan | undefined,
  width: number,
  height: number,
  dx: number,
  dy: number,
  tiledMode: TiledMode
): SelectionMaskResult {
  const tx = isTiledX(tiledMode);
  const ty = isTiledY(tiledMode);
  const srcU = buildUnifiedSelectionBuffer(srcMask, srcOverscan, width, height);
  const dstMinX = tx ? 0 : srcU.minX + dx;
  const dstMinY = ty ? 0 : srcU.minY + dy;
  const dstMaxX = tx ? width : srcU.minX + srcU.width + dx;
  const dstMaxY = ty ? height : srcU.minY + srcU.height + dy;
  const dstW = dstMaxX - dstMinX;
  const dstH = dstMaxY - dstMinY;
  const dstMask = new Uint8Array(dstW * dstH);

  for (let y = srcU.minY; y < srcU.minY + srcU.height; y++) {
    const srcRow = (y - srcU.minY) * srcU.width;
    const ny = ty ? wrapTileCoord(y + dy, height) : y + dy;
    const dstRow = (ny - dstMinY) * dstW;
    for (let x = srcU.minX; x < srcU.minX + srcU.width; x++) {
      if (srcU.mask[srcRow + (x - srcU.minX)] === 0) continue;
      const nx = tx ? wrapTileCoord(x + dx, width) : x + dx;
      dstMask[dstRow + (nx - dstMinX)] = 1;
    }
  }

  return extractSelectionWindowFromUnified(
    { minX: dstMinX, minY: dstMinY, width: dstW, height: dstH, mask: dstMask },
    { x: 0, y: 0, w: width, h: height }
  );
}

export function unionLayerSelectionMasks(
  layerMasks: Map<string, LayerSelectionMask>,
  docW: number,
  docH: number
): { mask: Uint8Array; overscan?: SelectionOverscan } {
  let minX = 0;
  let minY = 0;
  let maxX = docW;
  let maxY = docH;
  let hasOverscan = false;

  for (const entry of layerMasks.values()) {
    const ov = entry.overscan;
    if (!ov) continue;
    hasOverscan = true;
    const ox0 = -ov.offsetX;
    const oy0 = -ov.offsetY;
    if (ox0 < minX) minX = ox0;
    if (oy0 < minY) minY = oy0;
    if (ox0 + ov.width > maxX) maxX = ox0 + ov.width;
    if (oy0 + ov.height > maxY) maxY = oy0 + ov.height;
  }

  if (!hasOverscan) {
    const out = new Uint8Array(docW * docH);
    for (const entry of layerMasks.values()) {
      for (let i = 0; i < out.length; i++) {
        if (entry.mask[i] !== 0) out[i] = 1;
      }
    }
    return { mask: out };
  }

  const uW = maxX - minX;
  const uH = maxY - minY;
  const out = new Uint8Array(uW * uH);
  for (const entry of layerMasks.values()) {
    for (let y = 0; y < docH; y++) {
      const srcRow = y * docW;
      const dstRow = (y - minY) * uW - minX;
      for (let x = 0; x < docW; x++) {
        if (entry.mask[srcRow + x] !== 0) out[dstRow + x] = 1;
      }
    }
    const ov = entry.overscan;
    if (ov) {
      const ox0 = -ov.offsetX;
      const oy0 = -ov.offsetY;
      for (let y = 0; y < ov.height; y++) {
        const srcRow = y * ov.width;
        const dstRow = (oy0 + y - minY) * uW + (ox0 - minX);
        for (let x = 0; x < ov.width; x++) {
          if (ov.mask[srcRow + x] !== 0) out[dstRow + x] = 1;
        }
      }
    }
  }
  return extractSelectionWindowFromUnified(
    { minX, minY, width: uW, height: uH, mask: out },
    { x: 0, y: 0, w: docW, h: docH }
  );
}

export function combineSelectionWithLayers(
  baseMask: Uint8Array,
  baseOverscan: SelectionOverscan | undefined,
  baseLayerMasks: Map<string, LayerSelectionMask> | undefined,
  incomingMask: Uint8Array,
  incomingOverscan: SelectionOverscan | undefined,
  incomingLayerMasks: Map<string, LayerSelectionMask> | undefined,
  mode: SelectionMode,
  docW: number,
  docH: number
): SelectionMaskResult {
  if (mode === "replace") {
    return {
      mask: incomingMask,
      overscan: cloneSelectionOverscan(incomingOverscan),
      layerMasks: cloneSelectionLayerMasks(incomingLayerMasks),
    };
  }

  if (!baseLayerMasks && !incomingLayerMasks) {
    return combineSelectionResults(
      baseMask,
      baseOverscan,
      incomingMask,
      incomingOverscan,
      mode,
      docW,
      docH
    );
  }

  const keys = new Set<string>();
  if (baseLayerMasks) {
    for (const k of baseLayerMasks.keys()) keys.add(k);
  }
  if (incomingLayerMasks) {
    for (const k of incomingLayerMasks.keys()) keys.add(k);
  }

  const emptyMask = new Uint8Array(docW * docH);
  const nextLayerMasks = new Map<string, LayerSelectionMask>();
  for (const layerId of keys) {
    const bEntry = baseLayerMasks
      ? (baseLayerMasks.get(layerId) ?? { mask: emptyMask })
      : { mask: baseMask, overscan: baseOverscan };
    const incEntry = incomingLayerMasks
      ? (incomingLayerMasks.get(layerId) ?? { mask: emptyMask })
      : { mask: incomingMask, overscan: incomingOverscan };
    const combined = combineSelectionResults(
      bEntry.mask,
      bEntry.overscan,
      incEntry.mask,
      incEntry.overscan,
      mode,
      docW,
      docH
    );
    nextLayerMasks.set(layerId, {
      mask: combined.mask,
      overscan: combined.overscan,
    });
  }

  const union = unionLayerSelectionMasks(nextLayerMasks, docW, docH);
  return {
    mask: union.mask,
    overscan: union.overscan,
    layerMasks: nextLayerMasks,
  };
}

export function shiftSelectionLayerMasksTiled(
  srcLayerMasks: Map<string, LayerSelectionMask> | undefined,
  width: number,
  height: number,
  dx: number,
  dy: number,
  tiledMode: TiledMode
): Map<string, LayerSelectionMask> | undefined {
  if (!srcLayerMasks || srcLayerMasks.size === 0) return undefined;
  const out = new Map<string, LayerSelectionMask>();
  for (const [layerId, entry] of srcLayerMasks) {
    const shifted = shiftSelectionResultTiled(
      entry.mask,
      entry.overscan,
      width,
      height,
      dx,
      dy,
      tiledMode
    );
    out.set(layerId, {
      mask: shifted.mask,
      overscan: shifted.overscan,
    });
  }
  return out;
}

export interface WandTargetLayer {
  id: string;
  pixels: Uint32Array;
  overscan?: LayerOverscan;
  dx: number;
  dy: number;
}

function readWandTargetPixel(
  target: WandTargetLayer,
  docW: number,
  docH: number,
  canvasX: number,
  canvasY: number
): PackedColor {
  const lx = canvasX - target.dx;
  const ly = canvasY - target.dy;
  if (lx >= 0 && ly >= 0 && lx < docW && ly < docH) {
    return target.pixels[ly * docW + lx];
  }
  const ov = target.overscan;
  if (ov) {
    const ox = lx + ov.offsetX;
    const oy = ly + ov.offsetY;
    if (ox >= 0 && oy >= 0 && ox < ov.width && oy < ov.height) {
      return ov.pixels[oy * ov.width + ox];
    }
  }
  return 0;
}

function matchesWandColor(
  px: PackedColor,
  targetColor: PackedColor,
  tolerance: number
): boolean {
  const ta = (targetColor >>> 24) & 0xff;
  const pa = (px >>> 24) & 0xff;
  if (ta === 0) {
    return pa <= tolerance;
  }
  if (pa === 0) {
    return false;
  }
  if (tolerance <= 0) {
    return px === targetColor;
  }
  return (
    Math.abs((px & 0xff) - (targetColor & 0xff)) <= tolerance &&
    Math.abs(((px >>> 8) & 0xff) - ((targetColor >>> 8) & 0xff)) <= tolerance &&
    Math.abs(((px >>> 16) & 0xff) - ((targetColor >>> 16) & 0xff)) <= tolerance &&
    Math.abs(pa - ta) <= tolerance
  );
}

/**
 * Builds a Magic Wand selection mask across `targets` (ordered top-to-bottom).
 * Picks the visible color under `(startX, startY)` from the topmost non-transparent
 * target layer (or transparent if all targets are transparent there), then selects
 * matching pixels in each target layer (contiguous flood fill or global match).
 * When `offCanvas` is true, also searches and selects pixels in `layer.overscan`.
 */
export function buildWandMask(
  targets: ReadonlyArray<WandTargetLayer>,
  width: number,
  height: number,
  startX: number,
  startY: number,
  tolerance = 0,
  contiguous = true,
  symmetry: SymmetrySource | null = null,
  tiledMode: TiledMode = "off",
  offCanvas = false
): SelectionMaskResult {
  const emptyMask = new Uint8Array(width * height);
  if (targets.length === 0 || width <= 0 || height <= 0) {
    return { mask: emptyMask };
  }

  const tx = isTiledX(tiledMode);
  const ty = isTiledY(tiledMode);
  const clickPt =
    tiledMode !== "off"
      ? wrapTilePoint(startX, startY, width, height, tiledMode)
      : { x: startX, y: startY };

  let minX = 0;
  let minY = 0;
  let maxX = width - 1;
  let maxY = height - 1;

  if (offCanvas) {
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      if (t.overscan) {
        const ox0 = -t.overscan.offsetX + t.dx;
        const oy0 = -t.overscan.offsetY + t.dy;
        const ox1 = ox0 + t.overscan.width - 1;
        const oy1 = oy0 + t.overscan.height - 1;
        if (!tx) {
          if (ox0 < minX) minX = ox0;
          if (ox1 > maxX) maxX = ox1;
        }
        if (!ty) {
          if (oy0 < minY) minY = oy0;
          if (oy1 > maxY) maxY = oy1;
        }
      }
      if (t.dx !== 0 || t.dy !== 0) {
        if (!tx) {
          if (t.dx < minX) minX = t.dx;
          if (t.dx + width - 1 > maxX) maxX = t.dx + width - 1;
        }
        if (!ty) {
          if (t.dy < minY) minY = t.dy;
          if (t.dy + height - 1 > maxY) maxY = t.dy + height - 1;
        }
      }
    }
  }

  if (
    clickPt.x < minX ||
    clickPt.y < minY ||
    clickPt.x > maxX ||
    clickPt.y > maxY
  ) {
    return { mask: emptyMask };
  }

  let targetColor: PackedColor = 0;
  for (let i = 0; i < targets.length; i++) {
    const px = readWandTargetPixel(
      targets[i],
      width,
      height,
      clickPt.x,
      clickPt.y
    );
    if (((px >>> 24) & 0xff) > 0) {
      targetColor = px;
      break;
    }
  }

  const tol = Math.max(0, Math.min(255, Math.round(tolerance)));
  const targetAlpha = (targetColor >>> 24) & 0xff;
  const uW = maxX - minX + 1;
  const uH = maxY - minY + 1;
  const outMask = new Uint8Array(uW * uH);
  const trackPerLayer = targets.length > 1;
  const layerMasks = trackPerLayer
    ? new Map<string, LayerSelectionMask>()
    : undefined;

  if (!contiguous) {
    const scanMinX = offCanvas && targetAlpha > 0 ? minX : 0;
    const scanMinY = offCanvas && targetAlpha > 0 ? minY : 0;
    const scanMaxX = offCanvas && targetAlpha > 0 ? maxX : width - 1;
    const scanMaxY = offCanvas && targetAlpha > 0 ? maxY : height - 1;

    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      const layerBuf = trackPerLayer ? new Uint8Array(uW * uH) : null;
      for (let y = scanMinY; y <= scanMaxY; y++) {
        const outRow = (y - minY) * uW;
        for (let x = scanMinX; x <= scanMaxX; x++) {
          const oIdx = outRow + (x - minX);
          if (!layerBuf && outMask[oIdx] !== 0) continue;
          const px = readWandTargetPixel(target, width, height, x, y);
          if (matchesWandColor(px, targetColor, tol)) {
            outMask[oIdx] = 1;
            if (layerBuf) layerBuf[oIdx] = 1;
          }
        }
      }
      if (layerBuf && layerMasks) {
        layerMasks.set(
          target.id,
          extractSelectionWindowFromUnified(
            { minX, minY, width: uW, height: uH, mask: layerBuf },
            { x: 0, y: 0, w: width, h: height }
          )
        );
      }
    }
    const union = extractSelectionWindowFromUnified(
      { minX, minY, width: uW, height: uH, mask: outMask },
      { x: 0, y: 0, w: width, h: height }
    );
    return { ...union, layerMasks };
  }

  const startPoints = symmetry
    ? mapSymmetryPoints(clickPt.x, clickPt.y, symmetry, true)
    : [clickPt];
  const total = uW * uH;
  const visited = new Int32Array(total);
  const stack = new Int32Array(total);
  const collected: number[] = [];
  let stamp = 0;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    const layerBuf = trackPerLayer ? new Uint8Array(total) : null;
    for (let s = 0; s < startPoints.length; s++) {
      const rawSp = startPoints[s];
      const sp =
        tiledMode !== "off"
          ? wrapTilePoint(rawSp.x, rawSp.y, width, height, tiledMode)
          : rawSp;
      if (sp.x < minX || sp.y < minY || sp.x > maxX || sp.y > maxY) {
        continue;
      }

      const startPx = readWandTargetPixel(target, width, height, sp.x, sp.y);
      if (!matchesWandColor(startPx, targetColor, tol)) {
        continue;
      }

      const clipped = symmetry !== null && symmetry.clipMode === "clipped";
      const sectorIndex = clipped
        ? getSymmetrySectorIndex(sp.x, sp.y, symmetry!)
        : 0;
      if (clipped && !isPointInSymmetrySector(sp.x, sp.y, sectorIndex, symmetry!)) {
        continue;
      }

      stamp++;
      let spPtr = 0;
      collected.length = 0;
      const startIdx = (sp.y - minY) * uW + (sp.x - minX);
      visited[startIdx] = stamp;
      stack[spPtr++] = startIdx;

      const tryPush = (nx: number, ny: number): void => {
        if (nx < minX || ny < minY || nx > maxX || ny > maxY) return;
        if (clipped && !isPointInSymmetrySector(nx, ny, sectorIndex, symmetry!)) {
          return;
        }
        const nIdx = (ny - minY) * uW + (nx - minX);
        if (visited[nIdx] === stamp) return;
        const nPx = readWandTargetPixel(target, width, height, nx, ny);
        if (matchesWandColor(nPx, targetColor, tol)) {
          visited[nIdx] = stamp;
          stack[spPtr++] = nIdx;
        }
      };

      const startedInsideCanvas =
        sp.x >= 0 && sp.y >= 0 && sp.x < width && sp.y < height;
      const checkLeak = offCanvas && targetAlpha === 0;
      let touchedOuter = false;

      while (spPtr > 0) {
        const idx = stack[--spPtr];
        collected.push(idx);
        const ux = idx % uW;
        const uy = (idx - ux) / uW;
        const x = minX + ux;
        const y = minY + uy;

        if (
          checkLeak &&
          ((!tx && (x === minX || x === maxX)) ||
            (!ty && (y === minY || y === maxY)))
        ) {
          touchedOuter = true;
        }

        if (tx && x === 0) tryPush(width - 1, y);
        else if (!tx || x > 0) tryPush(x - 1, y);

        if (tx && x === width - 1) tryPush(0, y);
        else if (!tx || x < width - 1) tryPush(x + 1, y);

        if (ty && y === 0) tryPush(x, height - 1);
        else if (!ty || y > 0) tryPush(x, y - 1);

        if (ty && y === height - 1) tryPush(x, 0);
        else if (!ty || y < height - 1) tryPush(x, y + 1);
      }

      if (touchedOuter) {
        if (!startedInsideCanvas) {
          // Do not select unbounded empty space outside the canvas
          continue;
        }
        for (let k = 0; k < collected.length; k++) {
          const idx = collected[k];
          const ux = idx % uW;
          const uy = (idx - ux) / uW;
          const x = minX + ux;
          const y = minY + uy;
          if (x >= 0 && y >= 0 && x < width && y < height) {
            outMask[idx] = 1;
            if (layerBuf) layerBuf[idx] = 1;
          }
        }
      } else {
        for (let k = 0; k < collected.length; k++) {
          const idx = collected[k];
          outMask[idx] = 1;
          if (layerBuf) layerBuf[idx] = 1;
        }
      }
    }
    if (layerBuf && layerMasks) {
      layerMasks.set(
        target.id,
        extractSelectionWindowFromUnified(
          { minX, minY, width: uW, height: uH, mask: layerBuf },
          { x: 0, y: 0, w: width, h: height }
        )
      );
    }
  }

  const union = extractSelectionWindowFromUnified(
    { minX, minY, width: uW, height: uH, mask: outMask },
    { x: 0, y: 0, w: width, h: height }
  );
  return { ...union, layerMasks };
}

export function masksEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function shiftMask(
  src: Uint8Array,
  width: number,
  height: number,
  dx: number,
  dy: number
): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const ny = y + dy;
    if (ny < 0 || ny >= height) continue;
    const srcRow = y * width;
    const dstRow = ny * width;
    for (let x = 0; x < width; x++) {
      const nx = x + dx;
      if (nx >= 0 && nx < width && src[srcRow + x] !== 0) {
        out[dstRow + nx] = 1;
      }
    }
  }
  return out;
}

export function createSelectionCommand(
  doc: DocumentStore,
  label: string,
  beforeMask: Uint8Array,
  afterMask: Uint8Array,
  beforeOverscan?: SelectionOverscan,
  afterOverscan?: SelectionOverscan,
  beforeLayerMasks?: Map<string, LayerSelectionMask>,
  afterLayerMasks?: Map<string, LayerSelectionMask>,
  beforeSymmetrySector?: number,
  afterSymmetrySector?: number
): Command {
  const bOv = cloneSelectionOverscan(beforeOverscan);
  const aOv = cloneSelectionOverscan(afterOverscan);
  const bLayers = cloneSelectionLayerMasks(beforeLayerMasks);
  const aLayers = cloneSelectionLayerMasks(afterLayerMasks);
  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      doc.setSelectionMask(afterMask, aOv, aLayers, afterSymmetrySector);
    },
    undo(): void {
      doc.setSelectionMask(beforeMask, bOv, bLayers, beforeSymmetrySector);
    },
  };
}

export interface LayerBufferPatch {
  layerId: string;
  rect: Rect;
  before: Uint32Array;
  after: Uint32Array;
}

export function createMoveCommand(
  doc: DocumentStore,
  label: string,
  patches: LayerBufferPatch[],
  beforeMask?: Uint8Array,
  afterMask?: Uint8Array,
  beforeOverscan?: SelectionOverscan,
  afterOverscan?: SelectionOverscan,
  beforeLayerMasks?: Map<string, LayerSelectionMask>,
  afterLayerMasks?: Map<string, LayerSelectionMask>,
  beforeSymmetrySector?: number,
  afterSymmetrySector?: number
): Command {
  const bOv = cloneSelectionOverscan(beforeOverscan);
  const aOv = cloneSelectionOverscan(afterOverscan);
  const bLayers = cloneSelectionLayerMasks(beforeLayerMasks);
  const aLayers = cloneSelectionLayerMasks(afterLayerMasks);
  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      for (const p of patches) {
        doc.applyPixelPatch(p.layerId, p.rect, p.after);
      }
      if (afterMask) {
        doc.setSelectionMask(afterMask, aOv, aLayers, afterSymmetrySector);
      }
    },
    undo(): void {
      for (const p of patches) {
        doc.applyPixelPatch(p.layerId, p.rect, p.before);
      }
      if (beforeMask) {
        doc.setSelectionMask(beforeMask, bOv, bLayers, beforeSymmetrySector);
      }
    },
  };
}

/**
 * Computes the tight world bounding box of all set pixels in a selection mask + overscan.
 * When `filterFn` is provided, only pixels satisfying it are included.
 */
export function computeSelectionMaskWorldBounds(
  mask: Uint8Array,
  overscan: SelectionOverscan | undefined,
  docW: number,
  docH: number,
  filterFn?: (wx: number, wy: number) => boolean
): Rect | null {
  const u = buildUnifiedSelectionBuffer(mask, overscan, docW, docH);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let uy = 0; uy < u.height; uy++) {
    const wy = u.minY + uy;
    const rowOff = uy * u.width;
    for (let ux = 0; ux < u.width; ux++) {
      if (u.mask[rowOff + ux] === 0) continue;
      const wx = u.minX + ux;
      if (filterFn && !filterFn(wx, wy)) continue;
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
    }
  }

  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * Mirrors a selection mask (with optional overscan) inside `bbox` along the given axis.
 * When `symmetryMapper` is supplied, flips pixels matching `sectorFilter` and re-mirrors
 * the flipped sector across all symmetry points.
 */
export function flipSelectionMaskInBounds(
  mask: Uint8Array,
  overscan: SelectionOverscan | undefined,
  docW: number,
  docH: number,
  bbox: Rect,
  axis: "h" | "v",
  options?: {
    sectorFilter?: (wx: number, wy: number) => boolean;
    symmetryMapper?: (wx: number, wy: number) => Array<{ x: number; y: number }>;
  }
): { mask: Uint8Array; overscan: SelectionOverscan | undefined } {
  const src = buildUnifiedSelectionBuffer(mask, overscan, docW, docH);
  let minX = Math.min(0, src.minX, bbox.x);
  let minY = Math.min(0, src.minY, bbox.y);
  let maxX = Math.max(docW - 1, src.minX + src.width - 1, bbox.x + bbox.w - 1);
  let maxY = Math.max(docH - 1, src.minY + src.height - 1, bbox.y + bbox.h - 1);

  const sectorFilter = options?.sectorFilter;
  const symmetryMapper = options?.symmetryMapper;

  const lifted: Array<{ x: number; y: number }> = [];
  for (let uy = 0; uy < src.height; uy++) {
    const wy = src.minY + uy;
    if (wy < bbox.y || wy >= bbox.y + bbox.h) continue;
    const rowOff = uy * src.width;
    for (let ux = 0; ux < src.width; ux++) {
      if (src.mask[rowOff + ux] === 0) continue;
      const wx = src.minX + ux;
      if (wx < bbox.x || wx >= bbox.x + bbox.w) continue;
      if (sectorFilter && !sectorFilter(wx, wy)) continue;
      const mx = axis === "h" ? bbox.x + bbox.w - 1 - (wx - bbox.x) : wx;
      const my = axis === "v" ? bbox.y + bbox.h - 1 - (wy - bbox.y) : wy;
      if (symmetryMapper) {
        const pts = symmetryMapper(mx, my);
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
          lifted.push(p);
        }
      } else {
        lifted.push({ x: mx, y: my });
      }
    }
  }

  const outW = maxX - minX + 1;
  const outH = maxY - minY + 1;
  const outMask = new Uint8Array(outW * outH);

  // If flipping without symmetry, preserve any set pixels outside bbox
  if (!symmetryMapper) {
    for (let uy = 0; uy < src.height; uy++) {
      const wy = src.minY + uy;
      const rowOff = uy * src.width;
      const inY = wy >= bbox.y && wy < bbox.y + bbox.h;
      for (let ux = 0; ux < src.width; ux++) {
        if (src.mask[rowOff + ux] === 0) continue;
        const wx = src.minX + ux;
        if (inY && wx >= bbox.x && wx < bbox.x + bbox.w) continue;
        outMask[(wy - minY) * outW + (wx - minX)] = 1;
      }
    }
  }

  for (let i = 0; i < lifted.length; i++) {
    const p = lifted[i];
    outMask[(p.y - minY) * outW + (p.x - minX)] = 1;
  }

  return extractSelectionWindowFromUnified(
    { minX, minY, width: outW, height: outH, mask: outMask },
    { x: 0, y: 0, w: docW, h: docH }
  );
}
