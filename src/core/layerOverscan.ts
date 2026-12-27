import type {
  LayerNode,
  LayerOverscan,
  LayerSelectionMask,
  Rect,
  SelectionOverscan,
} from "./types";

export interface UnifiedLayerBuffer {
  minX: number;
  minY: number;
  width: number;
  height: number;
  pixels: Uint32Array;
}

/**
 * Merges a layer's `overscan` buffer with its current visible `pixels` (`docW x docH`),
 * ensuring any edits made inside `[0..docW, 0..docH]` overwrite stale overscan data.
 */
export function buildUnifiedLayerBuffer(
  pixels: Uint32Array,
  overscan: LayerOverscan | undefined,
  docW: number,
  docH: number
): UnifiedLayerBuffer {
  const ovMinX = overscan ? -overscan.offsetX : 0;
  const ovMinY = overscan ? -overscan.offsetY : 0;
  const ovMaxX = overscan ? ovMinX + overscan.width : docW;
  const ovMaxY = overscan ? ovMinY + overscan.height : docH;

  const uMinX = Math.min(0, ovMinX);
  const uMinY = Math.min(0, ovMinY);
  const uMaxX = Math.max(docW, ovMaxX);
  const uMaxY = Math.max(docH, ovMaxY);
  const uW = uMaxX - uMinX;
  const uH = uMaxY - uMinY;
  const unified = new Uint32Array(uW * uH);

  if (overscan) {
    for (let y = 0; y < overscan.height; y++) {
      const dstY = ovMinY - uMinY + y;
      const srcRow = y * overscan.width;
      const dstRow = dstY * uW + (ovMinX - uMinX);
      unified.set(
        overscan.pixels.subarray(srcRow, srcRow + overscan.width),
        dstRow
      );
    }
  }

  for (let y = 0; y < docH; y++) {
    const dstY = -uMinY + y;
    const srcRow = y * docW;
    const dstRow = dstY * uW + -uMinX;
    unified.set(pixels.subarray(srcRow, srcRow + docW), dstRow);
  }

  return { minX: uMinX, minY: uMinY, width: uW, height: uH, pixels: unified };
}

/**
 * Samples a `rect` window in old-canvas coordinates from `unified` and returns
 * the new canvas pixels plus a trimmed `overscan` if any non-zero pixels lie outside `rect`.
 */
export function extractWindowFromUnified(
  unified: UnifiedLayerBuffer,
  rect: Rect
): { pixels: Uint32Array; overscan: LayerOverscan | undefined } {
  const nextPixels = new Uint32Array(rect.w * rect.h);
  for (let ny = 0; ny < rect.h; ny++) {
    const uy = rect.y - unified.minY + ny;
    if (uy < 0 || uy >= unified.height) continue;
    for (let nx = 0; nx < rect.w; nx++) {
      const ux = rect.x - unified.minX + nx;
      if (ux < 0 || ux >= unified.width) continue;
      nextPixels[ny * rect.w + nx] =
        unified.pixels[uy * unified.width + ux];
    }
  }

  let minOutX = Infinity;
  let minOutY = Infinity;
  let maxOutX = -Infinity;
  let maxOutY = -Infinity;
  let hasOutside = false;

  for (let uy = 0; uy < unified.height; uy++) {
    const worldY = unified.minY + uy;
    const outY = worldY < rect.y || worldY >= rect.y + rect.h;
    const rowOff = uy * unified.width;
    for (let ux = 0; ux < unified.width; ux++) {
      if (unified.pixels[rowOff + ux] === 0) continue;
      const worldX = unified.minX + ux;
      if (outY || worldX < rect.x || worldX >= rect.x + rect.w) {
        hasOutside = true;
      }
      if (worldX < minOutX) minOutX = worldX;
      if (worldX > maxOutX) maxOutX = worldX;
      if (worldY < minOutY) minOutY = worldY;
      if (worldY > maxOutY) maxOutY = worldY;
    }
  }

  if (!hasOutside) {
    return { pixels: nextPixels, overscan: undefined };
  }

  // Include both non-zero pixels and the new canvas rect in the stored overscan
  const trimMinX = Math.min(minOutX, rect.x);
  const trimMinY = Math.min(minOutY, rect.y);
  const trimMaxX = Math.max(maxOutX + 1, rect.x + rect.w);
  const trimMaxY = Math.max(maxOutY + 1, rect.y + rect.h);
  const trimW = trimMaxX - trimMinX;
  const trimH = trimMaxY - trimMinY;
  const trimmed = new Uint32Array(trimW * trimH);

  for (let y = trimMinY; y < trimMaxY; y++) {
    const uy = y - unified.minY;
    if (uy < 0 || uy >= unified.height) continue;
    const dstRow = (y - trimMinY) * trimW;
    const srcRow = uy * unified.width;
    for (let x = trimMinX; x < trimMaxX; x++) {
      const ux = x - unified.minX;
      if (ux >= 0 && ux < unified.width) {
        trimmed[dstRow + (x - trimMinX)] = unified.pixels[srcRow + ux];
      }
    }
  }

  return {
    pixels: nextPixels,
    overscan: {
      offsetX: rect.x - trimMinX,
      offsetY: rect.y - trimMinY,
      width: trimW,
      height: trimH,
      pixels: trimmed,
    },
  };
}

/**
 * Non-destructively shifts a layer by `(dx, dy)` pixels, preserving any pixels
 * that move outside `[0..docW, 0..docH]` in `overscan`.
 */
export function shiftLayerNonDestructive(
  layer: LayerNode,
  docW: number,
  docH: number,
  dx: number,
  dy: number
): { pixels: Uint32Array; overscan: LayerOverscan | undefined } {
  const unified = buildUnifiedLayerBuffer(layer.pixels, layer.overscan, docW, docH);
  unified.minX += dx;
  unified.minY += dy;
  return extractWindowFromUnified(unified, { x: 0, y: 0, w: docW, h: docH });
}

/**
 * Deep-clones an optional `LayerOverscan` buffer.
 */
export function cloneLayerOverscan(
  overscan: LayerOverscan | undefined
): LayerOverscan | undefined {
  if (!overscan) return undefined;
  return {
    offsetX: overscan.offsetX,
    offsetY: overscan.offsetY,
    width: overscan.width,
    height: overscan.height,
    pixels: new Uint32Array(overscan.pixels),
  };
}

/**
 * Ensures `unified` covers `[reqMinX..reqMaxX, reqMinY..reqMaxY]`, expanding
 * with `pad` pixels if needed. Returns previous geometry when expanded.
 */
export function ensureUnifiedBounds(
  unified: UnifiedLayerBuffer,
  reqMinX: number,
  reqMinY: number,
  reqMaxX: number,
  reqMaxY: number,
  pad = 32
): {
  expanded: boolean;
  oldMinX: number;
  oldMinY: number;
  oldWidth: number;
  oldHeight: number;
} {
  const curMaxX = unified.minX + unified.width;
  const curMaxY = unified.minY + unified.height;
  if (
    reqMinX >= unified.minX &&
    reqMinY >= unified.minY &&
    reqMaxX <= curMaxX &&
    reqMaxY <= curMaxY
  ) {
    return {
      expanded: false,
      oldMinX: unified.minX,
      oldMinY: unified.minY,
      oldWidth: unified.width,
      oldHeight: unified.height,
    };
  }

  const oldMinX = unified.minX;
  const oldMinY = unified.minY;
  const oldWidth = unified.width;
  const oldHeight = unified.height;
  const oldPixels = unified.pixels;

  const nextMinX = Math.min(oldMinX, reqMinX - pad);
  const nextMinY = Math.min(oldMinY, reqMinY - pad);
  const nextMaxX = Math.max(curMaxX, reqMaxX + pad);
  const nextMaxY = Math.max(curMaxY, reqMaxY + pad);
  const nextWidth = nextMaxX - nextMinX;
  const nextHeight = nextMaxY - nextMinY;
  const nextPixels = new Uint32Array(nextWidth * nextHeight);

  const offX = oldMinX - nextMinX;
  const offY = oldMinY - nextMinY;
  for (let y = 0; y < oldHeight; y++) {
    const srcRow = y * oldWidth;
    const dstRow = (offY + y) * nextWidth + offX;
    nextPixels.set(oldPixels.subarray(srcRow, srcRow + oldWidth), dstRow);
  }

  unified.minX = nextMinX;
  unified.minY = nextMinY;
  unified.width = nextWidth;
  unified.height = nextHeight;
  unified.pixels = nextPixels;

  return { expanded: true, oldMinX, oldMinY, oldWidth, oldHeight };
}

/**
 * Copies the `[0..docW, 0..docH]` window of `unified` into `layer.pixels` and
 * updates `layer.overscan` for live viewport rendering during a stroke.
 */
export function syncUnifiedToLayer(
  unified: UnifiedLayerBuffer,
  layer: LayerNode,
  docW: number,
  docH: number
): void {
  const startX = -unified.minX;
  const startY = -unified.minY;
  for (let y = 0; y < docH; y++) {
    const srcRow = (startY + y) * unified.width + startX;
    layer.pixels.set(
      unified.pixels.subarray(srcRow, srcRow + docW),
      y * docW
    );
  }

  if (
    unified.minX < 0 ||
    unified.minY < 0 ||
    unified.minX + unified.width > docW ||
    unified.minY + unified.height > docH
  ) {
    layer.overscan = {
      offsetX: -unified.minX,
      offsetY: -unified.minY,
      width: unified.width,
      height: unified.height,
      pixels: unified.pixels,
    };
  } else {
    layer.overscan = undefined;
  }
}

export interface UnifiedSelectionBuffer {
  minX: number;
  minY: number;
  width: number;
  height: number;
  mask: Uint8Array;
}

export function cloneSelectionOverscan(
  overscan?: SelectionOverscan
): SelectionOverscan | undefined {
  if (!overscan) return undefined;
  return {
    offsetX: overscan.offsetX,
    offsetY: overscan.offsetY,
    width: overscan.width,
    height: overscan.height,
    mask: new Uint8Array(overscan.mask),
  };
}

export function isSelectionPixelSet(
  mask: Uint8Array,
  overscan: SelectionOverscan | undefined,
  docW: number,
  docH: number,
  wx: number,
  wy: number
): boolean {
  if (wx >= 0 && wy >= 0 && wx < docW && wy < docH) {
    return mask[wy * docW + wx] !== 0;
  }
  if (!overscan) return false;
  const ox = wx + overscan.offsetX;
  const oy = wy + overscan.offsetY;
  if (ox < 0 || oy < 0 || ox >= overscan.width || oy >= overscan.height) {
    return false;
  }
  return overscan.mask[oy * overscan.width + ox] !== 0;
}

export function buildUnifiedSelectionBuffer(
  mask: Uint8Array,
  overscan: SelectionOverscan | undefined,
  docW: number,
  docH: number
): UnifiedSelectionBuffer {
  const ovMinX = overscan ? -overscan.offsetX : 0;
  const ovMinY = overscan ? -overscan.offsetY : 0;
  const ovMaxX = overscan ? ovMinX + overscan.width : docW;
  const ovMaxY = overscan ? ovMinY + overscan.height : docH;

  const uMinX = Math.min(0, ovMinX);
  const uMinY = Math.min(0, ovMinY);
  const uMaxX = Math.max(docW, ovMaxX);
  const uMaxY = Math.max(docH, ovMaxY);
  const uW = uMaxX - uMinX;
  const uH = uMaxY - uMinY;
  const unified = new Uint8Array(uW * uH);

  if (overscan) {
    for (let y = 0; y < overscan.height; y++) {
      const dstY = ovMinY - uMinY + y;
      const srcRow = y * overscan.width;
      const dstRow = dstY * uW + (ovMinX - uMinX);
      unified.set(
        overscan.mask.subarray(srcRow, srcRow + overscan.width),
        dstRow
      );
    }
  }

  for (let y = 0; y < docH; y++) {
    const dstY = -uMinY + y;
    const srcRow = y * docW;
    const dstRow = dstY * uW + -uMinX;
    unified.set(mask.subarray(srcRow, srcRow + docW), dstRow);
  }

  return { minX: uMinX, minY: uMinY, width: uW, height: uH, mask: unified };
}

export function extractSelectionWindowFromUnified(
  unified: UnifiedSelectionBuffer,
  rect: Rect
): { mask: Uint8Array; overscan: SelectionOverscan | undefined } {
  const nextMask = new Uint8Array(rect.w * rect.h);
  for (let ny = 0; ny < rect.h; ny++) {
    const uy = rect.y - unified.minY + ny;
    if (uy < 0 || uy >= unified.height) continue;
    for (let nx = 0; nx < rect.w; nx++) {
      const ux = rect.x - unified.minX + nx;
      if (ux < 0 || ux >= unified.width) continue;
      if (unified.mask[uy * unified.width + ux] !== 0) {
        nextMask[ny * rect.w + nx] = 1;
      }
    }
  }

  let minOutX = Infinity;
  let minOutY = Infinity;
  let maxOutX = -Infinity;
  let maxOutY = -Infinity;
  let hasOutside = false;

  for (let uy = 0; uy < unified.height; uy++) {
    const worldY = unified.minY + uy;
    const outY = worldY < rect.y || worldY >= rect.y + rect.h;
    const rowOff = uy * unified.width;
    for (let ux = 0; ux < unified.width; ux++) {
      if (unified.mask[rowOff + ux] === 0) continue;
      const worldX = unified.minX + ux;
      if (outY || worldX < rect.x || worldX >= rect.x + rect.w) {
        hasOutside = true;
      }
      if (worldX < minOutX) minOutX = worldX;
      if (worldX > maxOutX) maxOutX = worldX;
      if (worldY < minOutY) minOutY = worldY;
      if (worldY > maxOutY) maxOutY = worldY;
    }
  }

  if (!hasOutside) {
    return { mask: nextMask, overscan: undefined };
  }

  const trimMinX = Math.min(minOutX, rect.x);
  const trimMinY = Math.min(minOutY, rect.y);
  const trimMaxX = Math.max(maxOutX + 1, rect.x + rect.w);
  const trimMaxY = Math.max(maxOutY + 1, rect.y + rect.h);
  const trimW = trimMaxX - trimMinX;
  const trimH = trimMaxY - trimMinY;
  const trimmed = new Uint8Array(trimW * trimH);

  for (let y = trimMinY; y < trimMaxY; y++) {
    const uy = y - unified.minY;
    if (uy < 0 || uy >= unified.height) continue;
    const dstRow = (y - trimMinY) * trimW;
    const srcRow = uy * unified.width;
    for (let x = trimMinX; x < trimMaxX; x++) {
      const ux = x - unified.minX;
      if (ux >= 0 && ux < unified.width && unified.mask[srcRow + ux] !== 0) {
        trimmed[dstRow + (x - trimMinX)] = 1;
      }
    }
  }

  return {
    mask: nextMask,
    overscan: {
      offsetX: -trimMinX,
      offsetY: -trimMinY,
      width: trimW,
      height: trimH,
      mask: trimmed,
    },
  };
}

export function cloneLayerSelectionMask(
  entry: LayerSelectionMask
): LayerSelectionMask {
  return {
    mask: new Uint8Array(entry.mask),
    overscan: cloneSelectionOverscan(entry.overscan),
  };
}

export function cloneSelectionLayerMasks(
  map?: Map<string, LayerSelectionMask>
): Map<string, LayerSelectionMask> | undefined {
  if (!map || map.size === 0) return undefined;
  const out = new Map<string, LayerSelectionMask>();
  for (const [layerId, entry] of map) {
    out.set(layerId, cloneLayerSelectionMask(entry));
  }
  return out;
}

export function getLayerSelectionMask(
  selectionMask: Uint8Array,
  selectionOverscan: SelectionOverscan | undefined,
  selectionLayerMasks: Map<string, LayerSelectionMask> | undefined,
  layerId: string
): LayerSelectionMask {
  const entry = selectionLayerMasks?.get(layerId);
  if (entry) return entry;
  return { mask: selectionMask, overscan: selectionOverscan };
}

export function selectionLayerMasksEqual(
  a: Map<string, LayerSelectionMask> | undefined,
  b: Map<string, LayerSelectionMask> | undefined,
  docW: number,
  docH: number
): boolean {
  const aSize = a?.size ?? 0;
  const bSize = b?.size ?? 0;
  if (aSize !== bSize) return false;
  if (aSize === 0) return true;
  for (const [layerId, aEntry] of a!) {
    const bEntry = b!.get(layerId);
    if (!bEntry) return false;
    if (
      !selectionMasksEqual(
        aEntry.mask,
        aEntry.overscan,
        bEntry.mask,
        bEntry.overscan,
        docW,
        docH
      )
    ) {
      return false;
    }
  }
  return true;
}

export function selectionMasksEqual(
  aMask: Uint8Array,
  aOv: SelectionOverscan | undefined,
  bMask: Uint8Array,
  bOv: SelectionOverscan | undefined,
  docW: number,
  docH: number
): boolean {
  if (aMask.length !== bMask.length) return false;
  for (let i = 0; i < aMask.length; i++) {
    if ((aMask[i] !== 0) !== (bMask[i] !== 0)) return false;
  }
  if (!aOv && !bOv) return true;
  const minX = Math.min(aOv ? -aOv.offsetX : 0, bOv ? -bOv.offsetX : 0);
  const minY = Math.min(aOv ? -aOv.offsetY : 0, bOv ? -bOv.offsetY : 0);
  const maxX = Math.max(
    aOv ? -aOv.offsetX + aOv.width : docW,
    bOv ? -bOv.offsetX + bOv.width : docW
  );
  const maxY = Math.max(
    aOv ? -aOv.offsetY + aOv.height : docH,
    bOv ? -bOv.offsetY + bOv.height : docH
  );
  for (let y = minY; y < maxY; y++) {
    for (let x = minX; x < maxX; x++) {
      if (x >= 0 && y >= 0 && x < docW && y < docH) continue;
      if (
        isSelectionPixelSet(aMask, aOv, docW, docH, x, y) !==
        isSelectionPixelSet(bMask, bOv, docW, docH, x, y)
      ) {
        return false;
      }
    }
  }
  return true;
}
