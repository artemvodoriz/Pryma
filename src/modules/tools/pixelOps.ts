import {
  blendPackedPixel,
  packRgba,
  unpackRgba,
  type DocumentNode,
  type PackedColor,
  type Rect,
} from "../../core";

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
  contiguous = true
): Rect | null {
  if (startX < 0 || startY < 0 || startX >= width || startY >= height) {
    return null;
  }

  const startIdx = startY * width + startX;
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
          (!hasSelection || selectionMask[idx] !== 0)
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

  let minX = startX;
  let maxX = startX;
  let minY = startY;
  let maxY = startY;
  let changed = false;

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

    // Left
    if (x > 0) {
      const nIdx = idx - 1;
      if (
        !visited[nIdx] &&
        pixels[nIdx] === targetColor &&
        (!hasSelection || selectionMask[nIdx] !== 0)
      ) {
        visited[nIdx] = 1;
        stack[sp++] = nIdx;
      }
    }
    // Right
    if (x + 1 < width) {
      const nIdx = idx + 1;
      if (
        !visited[nIdx] &&
        pixels[nIdx] === targetColor &&
        (!hasSelection || selectionMask[nIdx] !== 0)
      ) {
        visited[nIdx] = 1;
        stack[sp++] = nIdx;
      }
    }
    // Up
    if (y > 0) {
      const nIdx = idx - width;
      if (
        !visited[nIdx] &&
        pixels[nIdx] === targetColor &&
        (!hasSelection || selectionMask[nIdx] !== 0)
      ) {
        visited[nIdx] = 1;
        stack[sp++] = nIdx;
      }
    }
    // Down
    if (y + 1 < height) {
      const nIdx = idx + width;
      if (
        !visited[nIdx] &&
        pixels[nIdx] === targetColor &&
        (!hasSelection || selectionMask[nIdx] !== 0)
      ) {
        visited[nIdx] = 1;
        stack[sp++] = nIdx;
      }
    }
  }

  return changed
    ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
    : null;
}
