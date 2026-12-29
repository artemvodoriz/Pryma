import {
  blendPackedPixel,
  isPointInSymmetrySector,
  isSelectionPixelSet,
  isTiledX,
  isTiledY,
  packRgba,
  unpackRgba,
  wrapTilePoint,
  type DocumentNode,
  type PackedColor,
  type Rect,
  type SelectionOverscan,
  type SymmetrySource,
  type TiledMode,
  type UnifiedLayerBuffer,
} from "../../core";

export interface FloodFillSectorClip {
  source: SymmetrySource;
  sectorIndex: number;
}

export interface Point {
  x: number;
  y: number;
}

/**
 * Generates integer pixel coordinates along a line using Bresenham's algorithm.
 */
export function bresenhamLine(
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Point[] {
  const points: Point[] = [];
  let cx = x0;
  let cy = y0;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;

  while (true) {
    points.push({ x: cx, y: cy });
    if (cx === x1 && cy === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      cx += sx;
    }
    if (e2 < dx) {
      err += dx;
      cy += sy;
    }
  }
  return points;
}

/**
 * Generates a jagged-free pixel-art line using uniform integer steps (1:1, 2:1, 3:1, 4:1, ...).
 */
export function pixelStepLine(
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Point[] {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);

  if (ax === 0 || ay === 0 || ax === ay) {
    return bresenhamLine(x0, y0, x1, y1);
  }

  const sx = dx > 0 ? 1 : -1;
  const sy = dy > 0 ? 1 : -1;
  const points: Point[] = [];

  if (ax > ay) {
    const step = Math.max(1, Math.round(ax / ay));
    if (step === 1) {
      const len = Math.round((ax + ay) / 2);
      for (let i = 0; i <= len; i++) {
        points.push({ x: x0 + sx * i, y: y0 + sy * i });
      }
      return points;
    }

    const stepsCount = Math.max(1, Math.round((ax + 1) / step));
    for (let s = 0; s < stepsCount; s++) {
      const y = y0 + sy * s;
      const startX = x0 + sx * (s * step);
      for (let k = 0; k < step; k++) {
        points.push({ x: startX + sx * k, y });
      }
    }
    return points;
  }

  const step = Math.max(1, Math.round(ay / ax));
  if (step === 1) {
    const len = Math.round((ax + ay) / 2);
    for (let i = 0; i <= len; i++) {
      points.push({ x: x0 + sx * i, y: y0 + sy * i });
    }
    return points;
  }

  const stepsCount = Math.max(1, Math.round((ay + 1) / step));
  for (let s = 0; s < stepsCount; s++) {
    const x = x0 + sx * s;
    const startY = y0 + sy * (s * step);
    for (let k = 0; k < step; k++) {
      points.push({ x, y: startY + sy * k });
    }
  }
  return points;
}

/**
 * Snaps endpoint (x1, y1) relative to (x0, y0) to the nearest 15-degree angle.
 */
export function snapLine15Deg(x0: number, y0: number, x1: number, y1: number): Point {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  if (dist === 0) return { x: x1, y: y1 };

  const step = Math.PI / 12; // 15 degrees
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return {
    x: x0 + Math.round(Math.cos(angle) * dist),
    y: y0 + Math.round(Math.sin(angle) * dist),
  };
}

/**
 * Removes redundant L-shaped corner pixels from a 1px stroke path (Pixel-Perfect).
 */
export function filterPixelPerfect(points: Point[]): Point[] {
  if (points.length < 3) return points;
  const result: Point[] = [points[0]];

  for (let i = 1; i < points.length - 1; i++) {
    const prev = result[result.length - 1];
    const curr = points[i];
    const next = points[i + 1];

    const isCorner =
      Math.abs(prev.x - next.x) === 1 &&
      Math.abs(prev.y - next.y) === 1 &&
      ((curr.x === prev.x && curr.y === next.y) ||
        (curr.x === next.x && curr.y === prev.y));

    if (!isCorner) {
      result.push(curr);
    }
  }

  result.push(points[points.length - 1]);
  return result;
}

/**
 * Samples a single pixel from the composited node tree at (x, y).
 */
export function sampleCompositePixel(
  nodes: DocumentNode[],
  width: number,
  height: number,
  x: number,
  y: number
): PackedColor {
  if (x < 0 || y < 0 || x >= width || y >= height) return 0;
  const idx = y * width + x;
  return sampleNodeList(nodes, idx, 1);
}

function sampleNodeList(
  nodes: DocumentNode[],
  idx: number,
  parentOpacity: number
): PackedColor {
  let out = 0;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node.visible || node.opacity <= 0) continue;
    const effOpacity = parentOpacity * (node.opacity / 100);

    const src =
      node.kind === "layer"
        ? applyAlphaScale(node.pixels[idx], effOpacity)
        : sampleNodeList(node.children, idx, effOpacity);

    const sa = ((src >>> 24) & 0xff) / 255;
    if (sa === 0) continue;

    if (sa === 1 || out === 0) {
      out = src;
      continue;
    }

    const da = ((out >>> 24) & 0xff) / 255;
    const invSa = 1 - sa;
    const outA = sa + da * invSa;
    if (outA <= 0) {
      out = 0;
      continue;
    }

    const sr = src & 0xff;
    const sg = (src >>> 8) & 0xff;
    const sb = (src >>> 16) & 0xff;
    const dr = out & 0xff;
    const dg = (out >>> 8) & 0xff;
    const db = (out >>> 16) & 0xff;

    out = packRgba(
      Math.round((sr * sa + dr * da * invSa) / outA),
      Math.round((sg * sa + dg * da * invSa) / outA),
      Math.round((sb * sa + db * da * invSa) / outA),
      Math.round(outA * 255)
    );
  }

  return out;
}

function applyAlphaScale(color: PackedColor, scale: number): PackedColor {
  if (scale >= 1) return color;
  const a = Math.round(((color >>> 24) & 0xff) * scale);
  return (((a & 0xff) << 24) | (color & 0x00ffffff)) >>> 0;
}

/**
 * Iterative 4-connected Flood Fill respecting optional selectionMask.
 * Returns the dirty bounding rect if any pixels were changed, otherwise null.
 */
export function floodFill(
  pixels: Uint32Array,
  width: number,
  height: number,
  startX: number,
  startY: number,
  fillColor: PackedColor,
  hasSelection: boolean,
  selectionMask: Uint8Array,
  opacity = 100,
  alphaLocked = false,
  contiguous = true,
  sectorClip?: FloodFillSectorClip,
  tiledMode: TiledMode = "off"
): Rect | null {
  const startPt =
    tiledMode !== "off"
      ? wrapTilePoint(startX, startY, width, height, tiledMode)
      : { x: startX, y: startY };
  const sx0 = startPt.x;
  const sy0 = startPt.y;
  if (sx0 < 0 || sy0 < 0 || sx0 >= width || sy0 >= height) {
    return null;
  }

  const inSector = (x: number, y: number): boolean =>
    !sectorClip ||
    isPointInSymmetrySector(x, y, sectorClip.sectorIndex, sectorClip.source);

  if (!inSector(sx0, sy0)) {
    return null;
  }

  const startIdx = sy0 * width + sx0;
  if (hasSelection && selectionMask[startIdx] === 0) {
    return null;
  }

  const targetColor = pixels[startIdx];
  const targetAlpha = (targetColor >>> 24) & 0xff;
  if (alphaLocked && targetAlpha === 0) {
    return null;
  }

  let outColor = fillColor;
  if (opacity < 100) {
    const [r, g, b, a] = unpackRgba(fillColor);
    const scaled = packRgba(r, g, b, Math.round(a * (opacity / 100)));
    outColor = blendPackedPixel(targetColor, scaled, "normal");
  }
  if (alphaLocked) {
    outColor = ((outColor & 0x00ffffff) | (targetAlpha << 24)) >>> 0;
  }
  if (targetColor === outColor) return null;

  if (!contiguous) {
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const idx = rowOff + x;
        if (
          pixels[idx] === targetColor &&
          (!hasSelection || selectionMask[idx] !== 0) &&
          inSector(x, y)
        ) {
          pixels[idx] = outColor;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    return {
      x: minX,
      y: minY,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
    };
  }

  const visited = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  let sp = 0;

  stack[sp++] = startIdx;
  visited[startIdx] = 1;

  let minX = sx0;
  let maxX = sx0;
  let minY = sy0;
  let maxY = sy0;
  let changed = false;
  const tx = isTiledX(tiledMode);
  const ty = isTiledY(tiledMode);

  const tryPush = (nx: number, ny: number): void => {
    const nIdx = ny * width + nx;
    if (
      !visited[nIdx] &&
      pixels[nIdx] === targetColor &&
      (!hasSelection || selectionMask[nIdx] !== 0) &&
      inSector(nx, ny)
    ) {
      visited[nIdx] = 1;
      stack[sp++] = nIdx;
    }
  };

  while (sp > 0) {
    const idx = stack[--sp];
    pixels[idx] = outColor;
    changed = true;

    const x = idx % width;
    const y = (idx - x) / width;

    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    if (x > 0) tryPush(x - 1, y);
    else if (tx && width > 1) tryPush(width - 1, y);

    if (x + 1 < width) tryPush(x + 1, y);
    else if (tx && width > 1) tryPush(0, y);

    if (y > 0) tryPush(x, y - 1);
    else if (ty && height > 1) tryPush(x, height - 1);

    if (y + 1 < height) tryPush(x, y + 1);
    else if (ty && height > 1) tryPush(x, 0);
  }

  return changed
    ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
    : null;
}

/**
 * Flood fill over a unified `canvas + overscan` buffer for Draw Off-Canvas mode.
 * Transparent fills abort without mutation if they would escape the outer boundary
 * of `unified` (unbounded region), preventing infinite off-canvas fills.
 */
export function floodFillUnified(
  unified: UnifiedLayerBuffer,
  docW: number,
  docH: number,
  worldX: number,
  worldY: number,
  fillColor: PackedColor,
  hasSelection: boolean,
  selectionMask: Uint8Array,
  opacity = 100,
  alphaLocked = false,
  contiguous = true,
  sectorClip?: FloodFillSectorClip,
  tiledMode: TiledMode = "off",
  selectionOverscan?: SelectionOverscan,
  offsetX = 0,
  offsetY = 0,
  clipToCanvas = false
): boolean {
  const uW = unified.width;
  const uH = unified.height;
  const wrapped =
    tiledMode !== "off"
      ? wrapTilePoint(worldX, worldY, docW, docH, tiledMode)
      : { x: worldX, y: worldY };
  const ux0 = wrapped.x - offsetX - unified.minX;
  const uy0 = wrapped.y - offsetY - unified.minY;

  if (ux0 < 0 || uy0 < 0 || ux0 >= uW || uy0 >= uH) {
    return false;
  }

  const isAllowed = (ux: number, uy: number): boolean => {
    const wx = unified.minX + ux + offsetX;
    const wy = unified.minY + uy + offsetY;
    if (clipToCanvas && (wx < 0 || wy < 0 || wx >= docW || wy >= docH)) {
      return false;
    }
    if (
      sectorClip &&
      !isPointInSymmetrySector(wx, wy, sectorClip.sectorIndex, sectorClip.source)
    ) {
      return false;
    }
    if (!hasSelection) return true;
    return isSelectionPixelSet(
      selectionMask,
      selectionOverscan,
      docW,
      docH,
      wx,
      wy
    );
  };

  if (!isAllowed(ux0, uy0)) {
    return false;
  }

  const startIdx = uy0 * uW + ux0;
  const pixels = unified.pixels;
  const targetColor = pixels[startIdx];
  const targetAlpha = (targetColor >>> 24) & 0xff;
  if (alphaLocked && targetAlpha === 0) {
    return false;
  }

  // Unbounded transparent non-contiguous fill would span infinite empty space
  if (!contiguous && !hasSelection && targetAlpha === 0) {
    return false;
  }

  let outColor = fillColor;
  if (opacity < 100) {
    const [r, g, b, a] = unpackRgba(fillColor);
    const scaled = packRgba(r, g, b, Math.round(a * (opacity / 100)));
    outColor = blendPackedPixel(targetColor, scaled, "normal");
  }
  if (alphaLocked) {
    outColor = ((outColor & 0x00ffffff) | (targetAlpha << 24)) >>> 0;
  }
  if (targetColor === outColor) return false;

  if (!contiguous) {
    let changed = false;
    for (let uy = 0; uy < uH; uy++) {
      const rowOff = uy * uW;
      for (let ux = 0; ux < uW; ux++) {
        const idx = rowOff + ux;
        if (pixels[idx] === targetColor && isAllowed(ux, uy)) {
          pixels[idx] = outColor;
          changed = true;
        }
      }
    }
    return changed;
  }

  // Collect matched indices first so leaking fills abort with zero mutation
  const total = uW * uH;
  const visited = new Uint8Array(total);
  const stack = new Int32Array(total);
  const filled: number[] = [];
  let sp = 0;
  const checkLeak = !clipToCanvas && !hasSelection && targetAlpha === 0;

  stack[sp++] = startIdx;
  visited[startIdx] = 1;

  const tx = isTiledX(tiledMode);
  const ty = isTiledY(tiledMode);

  const tryPushUnified = (nxu: number, nyu: number): void => {
    if (nxu < 0 || nyu < 0 || nxu >= uW || nyu >= uH) return;
    const nIdx = nyu * uW + nxu;
    if (!visited[nIdx] && pixels[nIdx] === targetColor && isAllowed(nxu, nyu)) {
      visited[nIdx] = 1;
      stack[sp++] = nIdx;
    }
  };

  while (sp > 0) {
    const idx = stack[--sp];
    const ux = idx % uW;
    const uy = (idx - ux) / uW;
    const wx = unified.minX + ux + offsetX;
    const wy = unified.minY + uy + offsetY;

    if (
      checkLeak &&
      ((!tx && (ux === 0 || ux === uW - 1)) ||
        (!ty && (uy === 0 || uy === uH - 1)))
    ) {
      return false;
    }

    filled.push(idx);

    if (tx && wx === 0) tryPushUnified(docW - 1 - offsetX - unified.minX, uy);
    else if (!tx || wx > 0) tryPushUnified(ux - 1, uy);

    if (tx && wx === docW - 1) tryPushUnified(-offsetX - unified.minX, uy);
    else if (!tx || wx < docW - 1) tryPushUnified(ux + 1, uy);

    if (ty && wy === 0) tryPushUnified(ux, docH - 1 - offsetY - unified.minY);
    else if (!ty || wy > 0) tryPushUnified(ux, uy - 1);

    if (ty && wy === docH - 1) tryPushUnified(ux, -offsetY - unified.minY);
    else if (!ty || wy < docH - 1) tryPushUnified(ux, uy + 1);
  }

  if (filled.length === 0) return false;
  for (let i = 0; i < filled.length; i++) {
    pixels[filled[i]] = outColor;
  }
  return true;
}

export interface MatchedRgbResult {
  indices: Int32Array;
  dirtyRect: Rect;
}

/**
 * Collects unique pixel indices matching `targetRgb` (ignoring alpha, skipping alpha === 0)
 * in a canvas buffer, respecting selection, symmetry sector clipping, and contiguity.
 */
export function collectMatchedRgbIndices(
  pixels: Uint32Array,
  width: number,
  height: number,
  startPoints: ReadonlyArray<Point>,
  targetRgb: number,
  hasSelection: boolean,
  selectionMask: Uint8Array,
  contiguous: boolean,
  clippedSectors?: ReadonlyArray<FloodFillSectorClip>,
  tiledMode: TiledMode = "off"
): MatchedRgbResult | null {
  const rgbMask = 0x00ffffff;
  const target = targetRgb & rgbMask;
  const total = width * height;
  const matchesPixel = (idx: number): boolean => {
    const px = pixels[idx];
    return ((px >>> 24) & 0xff) > 0 && (px & rgbMask) === target;
  };
  const inSelection = (idx: number): boolean =>
    !hasSelection || selectionMask[idx] !== 0;
  const inAnyClippedSector = (x: number, y: number): boolean => {
    if (!clippedSectors || clippedSectors.length === 0) return true;
    for (let i = 0; i < clippedSectors.length; i++) {
      const sc = clippedSectors[i];
      if (isPointInSymmetrySector(x, y, sc.sectorIndex, sc.source)) {
        return true;
      }
    }
    return false;
  };

  const matched: number[] = [];
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;

  if (!contiguous) {
    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const idx = rowOff + x;
        if (matchesPixel(idx) && inSelection(idx) && inAnyClippedSector(x, y)) {
          matched.push(idx);
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  } else {
    const visited = new Uint8Array(total);
    const stack = new Int32Array(total);
    const tx = isTiledX(tiledMode);
    const ty = isTiledY(tiledMode);

    for (let s = 0; s < startPoints.length; s++) {
      const spPt =
        tiledMode !== "off"
          ? wrapTilePoint(startPoints[s].x, startPoints[s].y, width, height, tiledMode)
          : startPoints[s];
      const sx = spPt.x;
      const sy = spPt.y;
      if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
      const sectorClip = clippedSectors ? clippedSectors[s] : undefined;
      const inSector = (x: number, y: number): boolean =>
        !sectorClip ||
        isPointInSymmetrySector(x, y, sectorClip.sectorIndex, sectorClip.source);

      const startIdx = sy * width + sx;
      if (
        visited[startIdx] ||
        !inSelection(startIdx) ||
        !matchesPixel(startIdx) ||
        !inSector(sx, sy)
      ) {
        continue;
      }

      const tryPushRgb = (nx: number, ny: number): void => {
        const nIdx = ny * width + nx;
        if (
          !visited[nIdx] &&
          inSelection(nIdx) &&
          matchesPixel(nIdx) &&
          inSector(nx, ny)
        ) {
          visited[nIdx] = 1;
          stack[sp++] = nIdx;
        }
      };

      let sp = 0;
      visited[startIdx] = 1;
      stack[sp++] = startIdx;

      while (sp > 0) {
        const idx = stack[--sp];
        matched.push(idx);
        const x = idx % width;
        const y = (idx - x) / width;

        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        if (x > 0) tryPushRgb(x - 1, y);
        else if (tx && width > 1) tryPushRgb(width - 1, y);

        if (x + 1 < width) tryPushRgb(x + 1, y);
        else if (tx && width > 1) tryPushRgb(0, y);

        if (y > 0) tryPushRgb(x, y - 1);
        else if (ty && height > 1) tryPushRgb(x, height - 1);

        if (y + 1 < height) tryPushRgb(x, y + 1);
        else if (ty && height > 1) tryPushRgb(x, 0);
      }
    }
  }

  if (matched.length === 0 || maxX < minX || maxY < minY) return null;
  return {
    indices: Int32Array.from(matched),
    dirtyRect: {
      x: minX,
      y: minY,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
    },
  };
}

/**
 * Collects unique pixel indices matching `targetRgb` (ignoring alpha, skipping alpha === 0)
 * over a unified `canvas + overscan` buffer for Draw Off-Canvas mode.
 */
export function collectMatchedRgbIndicesUnified(
  unified: UnifiedLayerBuffer,
  docW: number,
  docH: number,
  startPoints: ReadonlyArray<Point>,
  targetRgb: number,
  hasSelection: boolean,
  selectionMask: Uint8Array,
  contiguous: boolean,
  clippedSectors?: ReadonlyArray<FloodFillSectorClip>,
  tiledMode: TiledMode = "off",
  selectionOverscan?: SelectionOverscan,
  offsetX = 0,
  offsetY = 0,
  clipToCanvas = false
): Int32Array | null {
  const uW = unified.width;
  const uH = unified.height;
  const total = uW * uH;
  const pixels = unified.pixels;
  const rgbMask = 0x00ffffff;
  const target = targetRgb & rgbMask;

  const matchesPixel = (idx: number): boolean => {
    const px = pixels[idx];
    return ((px >>> 24) & 0xff) > 0 && (px & rgbMask) === target;
  };
  const inSelectionWorld = (wx: number, wy: number): boolean => {
    if (clipToCanvas && (wx < 0 || wy < 0 || wx >= docW || wy >= docH)) {
      return false;
    }
    if (!hasSelection) return true;
    return isSelectionPixelSet(
      selectionMask,
      selectionOverscan,
      docW,
      docH,
      wx,
      wy
    );
  };
  const inAnyClippedSector = (wx: number, wy: number): boolean => {
    if (!clippedSectors || clippedSectors.length === 0) return true;
    for (let i = 0; i < clippedSectors.length; i++) {
      const sc = clippedSectors[i];
      if (isPointInSymmetrySector(wx, wy, sc.sectorIndex, sc.source)) {
        return true;
      }
    }
    return false;
  };

  const matched: number[] = [];

  if (!contiguous) {
    for (let uy = 0; uy < uH; uy++) {
      const wy = unified.minY + uy + offsetY;
      const rowOff = uy * uW;
      for (let ux = 0; ux < uW; ux++) {
        const idx = rowOff + ux;
        if (!matchesPixel(idx)) continue;
        const wx = unified.minX + ux + offsetX;
        if (inSelectionWorld(wx, wy) && inAnyClippedSector(wx, wy)) {
          matched.push(idx);
        }
      }
    }
  } else {
    const visited = new Uint8Array(total);
    const stack = new Int32Array(total);
    const tx = isTiledX(tiledMode);
    const ty = isTiledY(tiledMode);

    for (let s = 0; s < startPoints.length; s++) {
      const spPt =
        tiledMode !== "off"
          ? wrapTilePoint(startPoints[s].x, startPoints[s].y, docW, docH, tiledMode)
          : startPoints[s];
      const wx0 = spPt.x;
      const wy0 = spPt.y;
      const ux0 = wx0 - offsetX - unified.minX;
      const uy0 = wy0 - offsetY - unified.minY;
      if (ux0 < 0 || uy0 < 0 || ux0 >= uW || uy0 >= uH) continue;

      const sectorClip = clippedSectors ? clippedSectors[s] : undefined;
      const isAllowed = (ux: number, uy: number): boolean => {
        const wx = unified.minX + ux + offsetX;
        const wy = unified.minY + uy + offsetY;
        if (
          sectorClip &&
          !isPointInSymmetrySector(wx, wy, sectorClip.sectorIndex, sectorClip.source)
        ) {
          return false;
        }
        return inSelectionWorld(wx, wy);
      };

      const startIdx = uy0 * uW + ux0;
      if (visited[startIdx] || !matchesPixel(startIdx) || !isAllowed(ux0, uy0)) {
        continue;
      }

      const tryPushUnifiedRgb = (nxu: number, nyu: number): void => {
        if (nxu < 0 || nyu < 0 || nxu >= uW || nyu >= uH) return;
        const nIdx = nyu * uW + nxu;
        if (!visited[nIdx] && matchesPixel(nIdx) && isAllowed(nxu, nyu)) {
          visited[nIdx] = 1;
          stack[sp++] = nIdx;
        }
      };

      let sp = 0;
      visited[startIdx] = 1;
      stack[sp++] = startIdx;

      while (sp > 0) {
        const idx = stack[--sp];
        matched.push(idx);
        const ux = idx % uW;
        const uy = (idx - ux) / uW;
        const wx = unified.minX + ux + offsetX;
        const wy = unified.minY + uy + offsetY;

        if (tx && wx === 0) tryPushUnifiedRgb(docW - 1 - offsetX - unified.minX, uy);
        else if (!tx || wx > 0) tryPushUnifiedRgb(ux - 1, uy);

        if (tx && wx === docW - 1) tryPushUnifiedRgb(-offsetX - unified.minX, uy);
        else if (!tx || wx < docW - 1) tryPushUnifiedRgb(ux + 1, uy);

        if (ty && wy === 0) tryPushUnifiedRgb(ux, docH - 1 - offsetY - unified.minY);
        else if (!ty || wy > 0) tryPushUnifiedRgb(ux, uy - 1);

        if (ty && wy === docH - 1) tryPushUnifiedRgb(ux, -offsetY - unified.minY);
        else if (!ty || wy < docH - 1) tryPushUnifiedRgb(ux, uy + 1);
      }
    }
  }

  return matched.length === 0 ? null : Int32Array.from(matched);
}
