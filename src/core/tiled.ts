import {
  buildUnifiedLayerBuffer,
  extractWindowFromUnified,
  shiftLayerNonDestructive,
  type UnifiedLayerBuffer,
} from "./layerOverscan";
import type { LayerNode, LayerOverscan, TiledGridSize, TiledMode } from "./types";

export const TILED_GRID_SIZES: readonly TiledGridSize[] = [3, 5, 7];

export interface TileOffset {
  tx: number;
  ty: number;
}

/**
 * Normalizes an arbitrary value into a valid TiledMode.
 */
export function normalizeTiledMode(raw: unknown): TiledMode {
  return raw === "x" || raw === "y" || raw === "xy" ? raw : "off";
}

/**
 * Normalizes an arbitrary value into a valid TiledGridSize (3, 5, or 7).
 */
export function normalizeTiledGridSize(raw: unknown): TiledGridSize {
  return raw === 5 || raw === 7 ? raw : 3;
}

/**
 * Returns the tile repetition radius around the center tile (1 for 3x3, 2 for 5x5, 3 for 7x7).
 */
export function getTiledRadius(gridSize: TiledGridSize = 3): number {
  return Math.floor(normalizeTiledGridSize(gridSize) / 2);
}

/**
 * Normalizes surrounding tile preview opacity (0..100%).
 */
export function normalizeTiledOpacity(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 100;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

/**
 * Returns true when horizontal (X) tiling is enabled.
 */
export function isTiledX(mode: TiledMode): boolean {
  return mode === "x" || mode === "xy";
}

/**
 * Returns true when vertical (Y) tiling is enabled.
 */
export function isTiledY(mode: TiledMode): boolean {
  return mode === "y" || mode === "xy";
}

/**
 * Wraps an integer coordinate modulo `size` into `[0 .. size - 1]`.
 */
export function wrapTileCoord(val: number, size: number): number {
  if (size <= 0) return 0;
  const r = val % size;
  return r < 0 ? r + size : r;
}

/**
 * Wraps `(x, y)` into canvas bounds along any active tiled axes.
 */
export function wrapTilePoint(
  x: number,
  y: number,
  width: number,
  height: number,
  mode: TiledMode
): { x: number; y: number } {
  return {
    x: isTiledX(mode) ? wrapTileCoord(x, width) : x,
    y: isTiledY(mode) ? wrapTileCoord(y, height) : y,
  };
}

/**
 * Returns true when `(x, y)` falls within the rendered tiled preview bounds.
 */
export function isInsideTiledPreviewBounds(
  x: number,
  y: number,
  width: number,
  height: number,
  mode: TiledMode,
  gridSize: TiledGridSize = 3
): boolean {
  const tx = isTiledX(mode);
  const ty = isTiledY(mode);
  const r = getTiledRadius(gridSize);
  const xOk = tx ? x >= -r * width && x < (r + 1) * width : x >= 0 && x < width;
  const yOk = ty ? y >= -r * height && y < (r + 1) * height : y >= 0 && y < height;
  return xOk && yOk;
}

/**
 * Returns tile grid offsets `(tx, ty)` for all surrounding copies (excluding `(0, 0)`).
 */
export function getSurroundingTileOffsets(
  mode: TiledMode,
  gridSize: TiledGridSize = 3
): TileOffset[] {
  if (mode === "off") return [];
  const r = getTiledRadius(gridSize);
  const minTx = isTiledX(mode) ? -r : 0;
  const maxTx = isTiledX(mode) ? r : 0;
  const minTy = isTiledY(mode) ? -r : 0;
  const maxTy = isTiledY(mode) ? r : 0;
  const out: TileOffset[] = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      if (tx === 0 && ty === 0) continue;
      out.push({ tx, ty });
    }
  }
  return out;
}

/**
 * Returns all tile grid offsets `(tx, ty)` covering the active area including `(0, 0)`.
 */
export function getAllTileOffsets(
  mode: TiledMode,
  gridSize: TiledGridSize = 3
): TileOffset[] {
  const r = getTiledRadius(gridSize);
  const minTx = isTiledX(mode) ? -r : 0;
  const maxTx = isTiledX(mode) ? r : 0;
  const minTy = isTiledY(mode) ? -r : 0;
  const maxTy = isTiledY(mode) ? r : 0;
  const out: TileOffset[] = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      out.push({ tx, ty });
    }
  }
  return out;
}

/**
 * Returns document-space bounding box covering the active tile grid.
 */
export function getTiledRangeBounds(
  width: number,
  height: number,
  mode: TiledMode,
  gridSize: TiledGridSize = 3
): { minX: number; minY: number; maxX: number; maxY: number } {
  const tx = isTiledX(mode);
  const ty = isTiledY(mode);
  const r = getTiledRadius(gridSize);
  return {
    minX: tx ? -r * width : 0,
    minY: ty ? -r * height : 0,
    maxX: tx ? (r + 1) * width : width,
    maxY: ty ? (r + 1) * height : height,
  };
}

/**
 * Finds the periodic copy of `(targetX, targetY)` closest to `(refX, refY)`.
 * Used so Shift+Click lines connect across tile seams cleanly.
 */
export function nearestPeriodicPoint(
  targetX: number,
  targetY: number,
  refX: number,
  refY: number,
  width: number,
  height: number,
  mode: TiledMode
): { x: number; y: number } {
  const base = wrapTilePoint(targetX, targetY, width, height, mode);
  if (mode === "off") return base;
  const xs = isTiledX(mode) ? [-1, 0, 1] : [0];
  const ys = isTiledY(mode) ? [-1, 0, 1] : [0];
  let bestX = base.x;
  let bestY = base.y;
  let bestDist = Infinity;
  for (const ty of ys) {
    for (const tx of xs) {
      const cx = base.x + tx * width;
      const cy = base.y + ty * height;
      const d = (cx - refX) * (cx - refX) + (cy - refY) * (cy - refY);
      if (d < bestDist) {
        bestDist = d;
        bestX = cx;
        bestY = cy;
      }
    }
  }
  return { x: bestX, y: bestY };
}

/**
 * Cyclically shifts a layer along tiled axes while keeping non-tiled axes
 * non-destructive (`overscan`).
 */
export function shiftLayerTiled(
  layer: LayerNode,
  docW: number,
  docH: number,
  dx: number,
  dy: number,
  mode: TiledMode
): { pixels: Uint32Array; overscan: LayerOverscan | undefined } {
  if (mode === "off") {
    return shiftLayerNonDestructive(layer, docW, docH, dx, dy);
  }

  const tx = isTiledX(mode);
  const ty = isTiledY(mode);
  const u = buildUnifiedLayerBuffer(layer.pixels, layer.overscan, docW, docH);

  const dstMinX = Math.min(0, u.minX + (tx ? 0 : dx));
  const dstMinY = Math.min(0, u.minY + (ty ? 0 : dy));
  const dstMaxX = Math.max(docW, u.minX + u.width + (tx ? 0 : dx));
  const dstMaxY = Math.max(docH, u.minY + u.height + (ty ? 0 : dy));
  const dstW = dstMaxX - dstMinX;
  const dstH = dstMaxY - dstMinY;
  const dst: UnifiedLayerBuffer = {
    minX: dstMinX,
    minY: dstMinY,
    width: dstW,
    height: dstH,
    pixels: new Uint32Array(dstW * dstH),
  };

  for (let uy = 0; uy < u.height; uy++) {
    const wy = u.minY + uy;
    const srcRow = uy * u.width;
    const ny = ty
      ? wy >= 0 && wy < docH
        ? wrapTileCoord(wy + dy, docH)
        : wy
      : wy + dy;
    const dstRow = (ny - dstMinY) * dstW;
    for (let ux = 0; ux < u.width; ux++) {
      const px = u.pixels[srcRow + ux];
      if (px === 0) continue;
      const wx = u.minX + ux;
      const nx = tx
        ? wx >= 0 && wx < docW
          ? wrapTileCoord(wx + dx, docW)
          : wx
        : wx + dx;
      dst.pixels[dstRow + (nx - dstMinX)] = px;
    }
  }

  return extractWindowFromUnified(dst, { x: 0, y: 0, w: docW, h: docH });
}

/**
 * Cyclically shifts a binary selection mask along active tiled axes.
 */
export function shiftMaskTiled(
  src: Uint8Array,
  width: number,
  height: number,
  dx: number,
  dy: number,
  mode: TiledMode
): Uint8Array {
  const tx = isTiledX(mode);
  const ty = isTiledY(mode);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const ny = ty ? wrapTileCoord(y + dy, height) : y + dy;
    if (ny < 0 || ny >= height) continue;
    const srcRow = y * width;
    const dstRow = ny * width;
    for (let x = 0; x < width; x++) {
      if (src[srcRow + x] === 0) continue;
      const nx = tx ? wrapTileCoord(x + dx, width) : x + dx;
      if (nx >= 0 && nx < width) {
        out[dstRow + nx] = 1;
      }
    }
  }
  return out;
}
