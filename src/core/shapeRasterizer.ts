import {
  distanceToSegment,
  flattenShapeItem,
} from "./shapeMath";
import {
  packRgba,
  unpackRgba,
  type PackedColor,
  type ShapeBoolOp,
  type ShapeItem,
  type ShapeLayerData,
} from "./types";

const INF_DIST_SQ = 1e18;

/**
 * 1D squared Euclidean Distance Transform (Felzenszwalb & Huttenlocher, linear O(n)).
 */
function edt1d(
  f: Float64Array,
  n: number,
  d: Float64Array,
  v: Int32Array,
  z: Float64Array
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;

  for (let q = 1; q < n; q++) {
    let s: number;
    while (true) {
      const r = v[k];
      s = (f[q] + q * q - (f[r] + r * r)) / (2 * q - 2 * r);
      if (s <= z[k] && k > 0) {
        k--;
      } else {
        break;
      }
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }

  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    const diff = q - r;
    d[q] = diff * diff + f[r];
  }
}

/**
 * Computes exact Euclidean distance from every pixel to the nearest seed pixel (value = 1).
 */
function computeEdt2d(
  seeds: Uint8Array,
  width: number,
  height: number
): Float32Array {
  const size = width * height;
  const grid = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    grid[i] = seeds[i] ? 0 : INF_DIST_SQ;
  }

  const maxDim = Math.max(width, height);
  const f = new Float64Array(maxDim);
  const d = new Float64Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float64Array(maxDim + 1);

  // Column pass
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      f[y] = grid[y * width + x];
    }
    edt1d(f, height, d, v, z);
    for (let y = 0; y < height; y++) {
      grid[y * width + x] = d[y];
    }
  }

  // Row pass
  const out = new Float32Array(size);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      f[x] = grid[rowOff + x];
    }
    edt1d(f, width, d, v, z);
    for (let x = 0; x < width; x++) {
      out[rowOff + x] = Math.sqrt(d[x]);
    }
  }

  return out;
}

/**
 * Computes exact coverage of a closed shape item inside a coverage mask (0..255).
 */
function rasterizeClosedItemMask(
  item: ShapeItem,
  width: number,
  height: number,
  antiAliased: boolean
): Uint8Array {
  const mask = new Uint8Array(width * height);

  // Fast exact unrotated ellipse path using pixel-center-inclusive outer radii (rx + 0.5, ry + 0.5).
  if (
    !antiAliased &&
    item.kind === "ellipse" &&
    !(item.rotationDeg && Math.abs(item.rotationDeg) > 1e-4)
  ) {
    const { cx, cy, rx, ry } = item;
    const erx = rx + 0.5;
    const ery = ry + 0.5;
    if (erx <= 0 || ery <= 0) return mask;
    const minX = Math.max(0, Math.floor(cx - erx - 1));
    const maxX = Math.min(width - 1, Math.ceil(cx + erx + 1));
    const minY = Math.max(0, Math.floor(cy - ery - 1));
    const maxY = Math.min(height - 1, Math.ceil(cy + ery + 1));
    const invRxSq = 1 / (erx * erx);
    const invRySq = 1 / (ery * ery);

    for (let y = minY; y <= maxY; y++) {
      const dy = y + 0.5 - cy;
      const dyTerm = dy * dy * invRySq;
      const rowOff = y * width;
      for (let x = minX; x <= maxX; x++) {
        const dx = x + 0.5 - cx;
        if (dx * dx * invRxSq + dyTerm <= 1.0) {
          mask[rowOff + x] = 255;
        }
      }
    }
    return mask;
  }

  // Fast exact unrotated rectangle path using pixel-center-inclusive bounds ([x - 0.5, x + w + 0.5]).
  if (
    item.kind === "rect" &&
    !(item.rotationDeg && Math.abs(item.rotationDeg) > 1e-4)
  ) {
    const x0 = item.x - 0.5;
    const y0 = item.y - 0.5;
    const x1 = item.x + item.w + 0.5;
    const y1 = item.y + item.h + 0.5;
    if (x1 <= x0 || y1 <= y0) return mask;
    const minX = Math.max(0, Math.floor(x0));
    const maxX = Math.min(width - 1, Math.ceil(x1));
    const minY = Math.max(0, Math.floor(y0));
    const maxY = Math.min(height - 1, Math.ceil(y1));

    for (let y = minY; y <= maxY; y++) {
      const rowOff = y * width;
      if (!antiAliased) {
        const py = y + 0.5;
        if (py < y0 || py > y1) continue;
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          if (px >= x0 && px <= x1) mask[rowOff + x] = 255;
        }
      } else {
        const cyCov = Math.max(0, Math.min(1, Math.min(y + 1, y1) - Math.max(y, y0)));
        if (cyCov <= 0) continue;
        for (let x = minX; x <= maxX; x++) {
          const cxCov = Math.max(0, Math.min(1, Math.min(x + 1, x1) - Math.max(x, x0)));
          if (cxCov > 0) {
            mask[rowOff + x] = Math.round(cxCov * cyCov * 255);
          }
        }
      }
    }
    return mask;
  }

  // For AA unrotated ellipses, inflate radii by +0.5 so node centers align crisply on pixel edges.
  const effectiveItem: ShapeItem =
    antiAliased &&
    item.kind === "ellipse" &&
    !(item.rotationDeg && Math.abs(item.rotationDeg) > 1e-4)
      ? { ...item, rx: item.rx + 0.5, ry: item.ry + 0.5 }
      : item;

  const flat = flattenShapeItem(effectiveItem, antiAliased ? 0.12 : 0.18);
  const pts = flat.points;
  if (!flat.closed || pts.length < 3) return mask;

  let minXf = Infinity;
  let minYf = Infinity;
  let maxXf = -Infinity;
  let maxYf = -Infinity;
  for (const p of pts) {
    if (p.x < minXf) minXf = p.x;
    if (p.y < minYf) minYf = p.y;
    if (p.x > maxXf) maxXf = p.x;
    if (p.y > maxYf) maxYf = p.y;
  }

  const minX = Math.max(0, Math.floor(minXf - 1));
  const maxX = Math.min(width - 1, Math.ceil(maxXf + 1));
  const minY = Math.max(0, Math.floor(minYf - 1));
  const maxY = Math.min(height - 1, Math.ceil(maxYf + 1));
  if (minX > maxX || minY > maxY) return mask;

  if (!antiAliased) {
    // Crisp even-odd scanline fill evaluated at pixel centers (x + 0.5, y + 0.5).
    const intersections: number[] = [];
    for (let y = minY; y <= maxY; y++) {
      const sy = y + 0.5;
      intersections.length = 0;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const yi = pts[i].y;
        const yj = pts[j].y;
        if (yi > sy !== yj > sy) {
          const xi = pts[i].x;
          const xj = pts[j].x;
          intersections.push(xi + ((sy - yi) * (xj - xi)) / (yj - yi));
        }
      }
      if (intersections.length < 2) continue;
      intersections.sort((a, b) => a - b);
      const rowOff = y * width;
      for (let k = 0; k + 1 < intersections.length; k += 2) {
        const sx0 = Math.max(minX, Math.ceil(intersections[k] - 0.5));
        const sx1 = Math.min(maxX, Math.floor(intersections[k + 1] - 0.5));
        for (let x = sx0; x <= sx1; x++) {
          mask[rowOff + x] = 255;
        }
      }
    }
    // Include the 1px pixel-center boundary so horizontal/vertical/apex edges never drop pixels.
    strokePolylineIntoMask(pts, true, mask, width, height, 1, false);
    return mask;
  }

  // Anti-aliased 4x4 supersampled coverage fill inside bounding box.
  const SUB = 4;
  const SUB_INV = 1 / SUB;
  const SUB_OFF = 0.5 * SUB_INV;
  const SAMPLES_TO_BYTE = 255 / (SUB * SUB);
  const intersections: number[] = [];

  for (let y = minY; y <= maxY; y++) {
    const rowOff = y * width;
    // Track hit counts for the current row only (cache friendly).
    const rowW = maxX - minX + 1;
    const rowCounts = new Uint8Array(rowW);

    for (let syi = 0; syi < SUB; syi++) {
      const sy = y + syi * SUB_INV + SUB_OFF;
      intersections.length = 0;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const yi = pts[i].y;
        const yj = pts[j].y;
        if (yi > sy !== yj > sy) {
          const xi = pts[i].x;
          const xj = pts[j].x;
          intersections.push(xi + ((sy - yi) * (xj - xi)) / (yj - yi));
        }
      }
      if (intersections.length < 2) continue;
      intersections.sort((a, b) => a - b);

      for (let k = 0; k + 1 < intersections.length; k += 2) {
        const xStart = intersections[k];
        const xEnd = intersections[k + 1];
        const pxStart = Math.max(minX, Math.floor(xStart));
        const pxEnd = Math.min(maxX, Math.floor(xEnd));
        for (let x = pxStart; x <= pxEnd; x++) {
          let hits = 0;
          for (let sxi = 0; sxi < SUB; sxi++) {
            const sx = x + sxi * SUB_INV + SUB_OFF;
            if (sx >= xStart && sx < xEnd) hits++;
          }
          rowCounts[x - minX] += hits;
        }
      }
    }

    for (let i = 0; i < rowW; i++) {
      const c = rowCounts[i];
      if (c > 0) {
        mask[rowOff + minX + i] = Math.round(c * SAMPLES_TO_BYTE);
      }
    }
  }

  // Merge 1px AA boundary for pixel-center polygons/paths (unrotated AA ellipses are already expanded by +0.5).
  if (effectiveItem === item) {
    strokePolylineIntoMask(pts, true, mask, width, height, 1, true);
  }

  return mask;
}

/**
 * Combines two coverage masks (0..255) using the requested boolean operator.
 */
function applyBooleanOp(
  acc: Uint8Array,
  src: Uint8Array,
  op: ShapeBoolOp,
  isFirst: boolean
): void {
  const len = acc.length;
  if (isFirst) {
    // The bottom-most visible closed shape is always the base of the boolean stack.
    acc.set(src);
    return;
  }

  if (op === "union") {
    for (let i = 0; i < len; i++) {
      if (src[i] > acc[i]) acc[i] = src[i];
    }
    return;
  }

  if (op === "subtract") {
    for (let i = 0; i < len; i++) {
      const s = src[i];
      if (s === 0 || acc[i] === 0) continue;
      acc[i] = Math.round((acc[i] * (255 - s)) / 255);
    }
    return;
  }

  if (op === "intersect") {
    for (let i = 0; i < len; i++) {
      const a = acc[i];
      const s = src[i];
      if (a === 0 || s === 0) {
        acc[i] = 0;
      } else if (a < s) {
        acc[i] = Math.round((a * s) / 255);
      } else {
        acc[i] = Math.round((s * a) / 255);
      }
    }
    return;
  }

  // exclude (XOR)
  for (let i = 0; i < len; i++) {
    const a = acc[i];
    const s = src[i];
    if (s === 0) continue;
    acc[i] = Math.abs(a - s);
  }
}

/**
 * Draws a crisp 1px Bresenham line segment into a binary coverage mask.
 */
function drawBresenhamLine(
  mask: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): void {
  let ix0 = Math.floor(x0);
  let iy0 = Math.floor(y0);
  const ix1 = Math.floor(x1);
  const iy1 = Math.floor(y1);

  const dx = Math.abs(ix1 - ix0);
  const dy = Math.abs(iy1 - iy0);
  const sx = ix0 < ix1 ? 1 : -1;
  const sy = iy0 < iy1 ? 1 : -1;
  let err = dx - dy;

  while (true) {
    if (ix0 >= 0 && ix0 < width && iy0 >= 0 && iy0 < height) {
      mask[iy0 * width + ix0] = 255;
    }
    if (ix0 === ix1 && iy0 === iy1) break;
    const e2 = err * 2;
    if (e2 > -dy) {
      err -= dy;
      ix0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      iy0 += sy;
    }
  }
}

/**
 * Strokes a polyline (open or closed) into a coverage mask using max-blend (0..255).
 */
function strokePolylineIntoMask(
  pts: Array<{ x: number; y: number }>,
  closed: boolean,
  target: Uint8Array,
  width: number,
  height: number,
  strokeWidth: number,
  antiAliased: boolean
): void {
  const segCount = closed ? pts.length : pts.length - 1;
  if (segCount <= 0) return;
  const w = Math.max(1, strokeWidth);
  const halfW = w * 0.5;

  // Fast exact 1px Bresenham for aliased strokes.
  if (!antiAliased && w <= 1) {
    for (let i = 0; i < segCount; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      drawBresenhamLine(target, width, height, a.x, a.y, b.x, b.y);
    }
    return;
  }

  // Analytic SDF distance to polyline segments.
  // For even integer stroke widths on open paths centered on (x + 0.5, y + 0.5),
  // shift the centerline by +0.5px along the segment normal so the stroke lands
  // symmetrically between pixel rows/columns instead of inflating to w + 1 pixels.
  const shiftEven =
    !closed &&
    w >= 2 &&
    Math.abs(w - Math.round(w)) < 1e-4 &&
    Math.round(w) % 2 === 0;
  let prevNx = 0;
  let prevNy = 0;

  for (let i = 0; i < segCount; i++) {
    const rawA = pts[i];
    const rawB = pts[(i + 1) % pts.length];
    let ax = rawA.x;
    let ay = rawA.y;
    let bx = rawB.x;
    let by = rawB.y;

    if (shiftEven) {
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (len > 1e-6) {
        let nx = -dy / len;
        let ny = dx / len;
        if (i === 0 || (prevNx === 0 && prevNy === 0)) {
          // Canonical direction: grow down/right regardless of point order.
          if (ny < -1e-6 || (Math.abs(ny) <= 1e-6 && nx < 0)) {
            nx = -nx;
            ny = -ny;
          }
        } else if (nx * prevNx + ny * prevNy < 0) {
          // Keep the offset side continuous along curved polylines to avoid seams.
          nx = -nx;
          ny = -ny;
        }
        prevNx = nx;
        prevNy = ny;
        ax += nx * 0.5;
        ay += ny * 0.5;
        bx += nx * 0.5;
        by += ny * 0.5;
      }
    }

    const pad = halfW + 1.5;
    const minX = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + pad));
    const minY = Math.max(0, Math.floor(Math.min(ay, by) - pad));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by) + pad));

    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      const rowOff = y * width;
      for (let x = minX; x <= maxX; x++) {
        const { dist } = distanceToSegment(x + 0.5, py, ax, ay, bx, by);
        const cov = antiAliased
          ? Math.max(0, Math.min(1, halfW + 0.5 - dist))
          : dist <= halfW
          ? 1
          : 0;
        if (cov > 0) {
          const val = Math.round(cov * 255);
          if (val > target[rowOff + x]) target[rowOff + x] = val;
        }
      }
    }
  }
}

/**
 * Rasterizes an open ShapePathItem stroke into a coverage mask (0..255).
 */
function rasterizeOpenStrokeIntoMask(
  item: ShapeItem,
  target: Uint8Array,
  width: number,
  height: number,
  strokeWidth: number,
  antiAliased: boolean
): void {
  const flat = flattenShapeItem(item, antiAliased ? 0.12 : 0.2);
  const pts = flat.points;
  if (pts.length === 0) return;

  const w = Math.max(1, strokeWidth);
  const halfW = w * 0.5;

  if (pts.length === 1) {
    const px = pts[0].x;
    const py = pts[0].y;
    const minX = Math.max(0, Math.floor(px - halfW - 1));
    const maxX = Math.min(width - 1, Math.ceil(px + halfW + 1));
    const minY = Math.max(0, Math.floor(py - halfW - 1));
    const maxY = Math.min(height - 1, Math.ceil(py + halfW + 1));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const d = Math.hypot(x + 0.5 - px, y + 0.5 - py);
        const cov = antiAliased
          ? Math.max(0, Math.min(1, halfW + 0.5 - d))
          : d <= halfW
          ? 1
          : 0;
        const val = Math.round(cov * 255);
        const idx = y * width + x;
        if (val > target[idx]) target[idx] = val;
      }
    }
    return;
  }

  strokePolylineIntoMask(pts, false, target, width, height, strokeWidth, antiAliased);
}

/**
 * Generates a stroke coverage mask along the boundary of a combined closed silhouette mask.
 */
function buildClosedStrokeMask(
  fillMask: Uint8Array,
  width: number,
  height: number,
  strokeWidth: number,
  antiAliased: boolean
): Uint8Array {
  const size = width * height;
  const strokeMask = new Uint8Array(size);
  const w = Math.max(1, strokeWidth);

  // Fast, pixel-exact 1px inside 4-connected outline for aliased shapes (no double-thick L-corners).
  if (!antiAliased && w <= 1) {
    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const idx = rowOff + x;
        if (fillMask[idx] === 0) continue;
        const left = x > 0 ? fillMask[idx - 1] > 0 : false;
        const right = x + 1 < width ? fillMask[idx + 1] > 0 : false;
        const up = y > 0 ? fillMask[idx - width] > 0 : false;
        const down = y + 1 < height ? fillMask[idx + width] > 0 : false;
        if (!left || !right || !up || !down) {
          strokeMask[idx] = 255;
        }
      }
    }
    return strokeMask;
  }

  // Build binary inside/outside seed maps for linear-time Euclidean Distance Transform.
  const insideSeeds = new Uint8Array(size);
  const outsideSeeds = new Uint8Array(size);
  let hasInside = false;
  let hasOutside = false;

  for (let i = 0; i < size; i++) {
    if (fillMask[i] >= 128) {
      insideSeeds[i] = 1;
      hasInside = true;
    } else {
      outsideSeeds[i] = 1;
      hasOutside = true;
    }
  }

  if (!hasInside) return strokeMask;
  if (!hasOutside) {
    // Entire canvas filled -> no interior boundary except outer frame.
    return strokeMask;
  }

  const distToOutside = computeEdt2d(outsideSeeds, width, height);
  const distToInside = computeEdt2d(insideSeeds, width, height);
  const halfW = w * 0.5;

  for (let i = 0; i < size; i++) {
    const inside = insideSeeds[i] === 1;
    // Signed distance from pixel center to the zero level-set boundary.
    const distFromBoundary = inside
      ? Math.max(0, distToOutside[i] - 0.5)
      : Math.max(0, distToInside[i] - 0.5);

    if (antiAliased) {
      const cov = Math.max(0, Math.min(1, halfW + 0.5 - distFromBoundary));
      if (cov > 0) strokeMask[i] = Math.round(cov * 255);
    } else {
      if (distFromBoundary <= halfW) strokeMask[i] = 255;
    }
  }

  return strokeMask;
}

/**
 * Alpha-blends a solid RGB color modulated by coverage mask and opacity onto a Uint32Array buffer.
 */
function compositeMaskOntoBuffer(
  dst: Uint32Array,
  mask: Uint8Array,
  color: PackedColor,
  opacityPct: number
): void {
  const op = Math.max(0, Math.min(100, opacityPct)) / 100;
  if (op <= 0) return;

  const [sr, sg, sb] = unpackRgba(color);
  const len = dst.length;

  for (let i = 0; i < len; i++) {
    const cov = mask[i];
    if (cov === 0) continue;
    const sa = (cov / 255) * op;
    if (sa <= 0) continue;

    if (sa >= 0.999) {
      dst[i] = packRgba(sr, sg, sb, 255);
      continue;
    }

    const dPx = dst[i];
    const da = ((dPx >>> 24) & 0xff) / 255;
    if (da <= 0) {
      dst[i] = packRgba(sr, sg, sb, Math.round(sa * 255));
      continue;
    }

    const dr = dPx & 0xff;
    const dg = (dPx >>> 8) & 0xff;
    const db = (dPx >>> 16) & 0xff;
    const invSa = 1 - sa;
    const outA = sa + da * invSa;
    const outR = Math.round((sr * sa + dr * da * invSa) / outA);
    const outG = Math.round((sg * sa + dg * da * invSa) / outA);
    const outB = Math.round((sb * sa + db * da * invSa) / outA);
    dst[i] = packRgba(outR, outG, outB, Math.round(outA * 255));
  }
}

/**
 * Rasterizes a ShapeLayerData into a fresh Uint32Array (width * height) pixel buffer.
 */
export function rasterizeShapeLayerData(
  data: ShapeLayerData,
  width: number,
  height: number
): Uint32Array {
  const out = new Uint32Array(Math.max(0, width * height));
  if (width <= 0 || height <= 0 || data.items.length === 0) return out;

  const needFill = data.fill.enabled && data.fill.opacity > 0;
  const needStroke = data.stroke.enabled && data.stroke.opacity > 0 && data.stroke.width > 0;
  if (!needFill && !needStroke) return out;

  const size = width * height;
  const closedMask = new Uint8Array(size);
  let hasClosed = false;
  const openItems: ShapeItem[] = [];

  for (const item of data.items) {
    if (!item.visible) continue;
    if (item.kind === "path" && !item.closed) {
      openItems.push(item);
      continue;
    }
    const itemMask = rasterizeClosedItemMask(item, width, height, data.antiAliased);
    applyBooleanOp(closedMask, itemMask, item.boolOp, !hasClosed);
    hasClosed = true;
  }

  if (needFill && hasClosed) {
    compositeMaskOntoBuffer(out, closedMask, data.fill.color, data.fill.opacity);
  }

  if (needStroke) {
    const strokeMask = hasClosed
      ? buildClosedStrokeMask(
          closedMask,
          width,
          height,
          data.stroke.width,
          data.antiAliased
        )
      : new Uint8Array(size);

    for (const openItem of openItems) {
      rasterizeOpenStrokeIntoMask(
        openItem,
        strokeMask,
        width,
        height,
        data.stroke.width,
        data.antiAliased
      );
    }

    compositeMaskOntoBuffer(out, strokeMask, data.stroke.color, data.stroke.opacity);
  }

  return out;
}
