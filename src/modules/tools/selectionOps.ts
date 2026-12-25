import {
  isTiledX,
  isTiledY,
  wrapTileCoord,
  type Command,
  type DocumentStore,
  type Rect,
  type TiledMode,
} from "../../core";
import type { Point } from "./pixelOps";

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
  afterMask: Uint8Array
): Command {
  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      doc.setSelectionMask(afterMask);
    },
    undo(): void {
      doc.setSelectionMask(beforeMask);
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
  afterMask?: Uint8Array
): Command {
  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      for (const p of patches) {
        doc.applyPixelPatch(p.layerId, p.rect, p.after);
      }
      if (afterMask) {
        doc.setSelectionMask(afterMask);
      }
    },
    undo(): void {
      for (const p of patches) {
        doc.applyPixelPatch(p.layerId, p.rect, p.before);
      }
      if (beforeMask) {
        doc.setSelectionMask(beforeMask);
      }
    },
  };
}
