import {
  buildCrispStructure,
  renderCrispRegion,
  type CrispForwardMap,
  type CrispInverseMap,
  type CrispStructure,
} from "./crispResample";
import {
  applyHomography,
  computeWarpMeshBounds,
  evalWarpMesh,
  invertHomography,
  isIdentityQuad,
  isIdentityWarpMesh,
  rasterizeWarpUvField,
  refineWarpInverse,
  solveUnitSquareHomography,
  transformQuadPoints,
  transformWarpMeshPoints,
  type WarpEvalJacobian,
} from "./transformDeform";
import type {
  LayerOverscan,
  SmartCornerQuad,
  SmartObjectSampler,
  WarpMeshData,
} from "./types";

export interface RotSpriteBuffer {
  pixels: Uint32Array;
  width: number;
  height: number;
  factor: number;
}

/**
 * Alpha-aware equality check so fully transparent pixels with different
 * discarded RGB payloads still match along sprite silhouettes.
 */
function samePixel(a: number, b: number): boolean {
  if ((a >>> 24) === 0 && (b >>> 24) === 0) return true;
  return a === b;
}

/**
 * Performs a single 2x Scale2x (EPX) pass, smoothing diagonal staircases
 * without introducing anti-aliased colors.
 */
function scale2x(
  src: Uint32Array,
  w: number,
  h: number
): { pixels: Uint32Array; width: number; height: number } {
  const outW = w * 2;
  const outH = h * 2;
  const out = new Uint32Array(outW * outH);

  for (let y = 0; y < h; y++) {
    const rowOffset = y * w;
    const outRow0 = y * 2 * outW;
    const outRow1 = outRow0 + outW;

    for (let x = 0; x < w; x++) {
      const p = src[rowOffset + x];
      const b = y > 0 ? src[rowOffset - w + x] : 0;
      const hNb = y < h - 1 ? src[rowOffset + w + x] : 0;
      const d = x > 0 ? src[rowOffset + x - 1] : 0;
      const f = x < w - 1 ? src[rowOffset + x + 1] : 0;

      let e0 = p;
      let e1 = p;
      let e2 = p;
      let e3 = p;

      if (!samePixel(b, hNb) && !samePixel(d, f)) {
        if (samePixel(d, b)) e0 = d;
        if (samePixel(b, f)) e1 = f;
        if (samePixel(d, hNb)) e2 = d;
        if (samePixel(hNb, f)) e3 = f;
      }

      const ox = x * 2;
      out[outRow0 + ox] = (e0 >>> 24) === 0 ? 0 : e0;
      out[outRow0 + ox + 1] = (e1 >>> 24) === 0 ? 0 : e1;
      out[outRow1 + ox] = (e2 >>> 24) === 0 ? 0 : e2;
      out[outRow1 + ox + 1] = (e3 >>> 24) === 0 ? 0 : e3;
    }
  }

  return { pixels: out, width: outW, height: outH };
}

/**
 * Builds an adaptive Scale2x-upscaled buffer (8x / 4x / 2x / 1x) for RotSprite
 * sampling based on source sprite area to keep memory and latency bounded.
 */
export function buildRotSpriteBuffer(
  src: Uint32Array,
  w: number,
  h: number
): RotSpriteBuffer {
  const area = w * h;
  let passes = 0;
  if (area <= 128 * 128) {
    passes = 3; // 8x
  } else if (area <= 256 * 256) {
    passes = 2; // 4x
  } else if (area <= 512 * 512) {
    passes = 1; // 2x
  }

  let pixels = src;
  let curW = w;
  let curH = h;
  let factor = 1;

  for (let i = 0; i < passes; i++) {
    const next = scale2x(pixels, curW, curH);
    pixels = next.pixels;
    curW = next.width;
    curH = next.height;
    factor *= 2;
  }

  return { pixels, width: curW, height: curH, factor };
}

const VOTE_COLORS = new Uint32Array(9);
const VOTE_COUNTS = new Uint8Array(9);
const SUB_OFFSETS = [-0.3, 0, 0.3];

/**
 * Samples a target pixel from a Scale2x-upscaled RotSprite buffer using a 3x3
 * sub-pixel majority vote inside the destination pixel footprint. This eliminates
 * single-pixel staircase noise and preserves 1px diagonal contours.
 */
export function sampleRotSpriteMode(
  pixels: Uint32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  stepXx: number,
  stepXy: number,
  stepYx: number,
  stepYy: number
): number {
  let uniqueCount = 0;
  let centerColor = 0;

  for (let iy = 0; iy < 3; iy++) {
    const oy = SUB_OFFSETS[iy];
    const baseX = cx + stepYx * oy;
    const baseY = cy + stepYy * oy;

    for (let ix = 0; ix < 3; ix++) {
      const ox = SUB_OFFSETS[ix];
      const sx = Math.floor(baseX + stepXx * ox);
      const sy = Math.floor(baseY + stepXy * ox);

      const col =
        sx >= 0 && sy >= 0 && sx < w && sy < h ? pixels[sy * w + sx] : 0;

      if (ix === 1 && iy === 1) {
        centerColor = col;
      }

      let found = false;
      for (let k = 0; k < uniqueCount; k++) {
        if (VOTE_COLORS[k] === col) {
          VOTE_COUNTS[k]++;
          found = true;
          break;
        }
      }
      if (!found) {
        VOTE_COLORS[uniqueCount] = col;
        VOTE_COUNTS[uniqueCount] = 1;
        uniqueCount++;
      }
    }
  }

  let bestColor = centerColor;
  let bestCount = 0;
  for (let k = 0; k < uniqueCount; k++) {
    const count = VOTE_COUNTS[k];
    if (
      count > bestCount ||
      (count === bestCount && VOTE_COLORS[k] === centerColor)
    ) {
      bestCount = count;
      bestColor = VOTE_COLORS[k];
    }
  }

  return bestColor;
}

/**
 * Samples a target pixel using nearest-neighbor lookup.
 */
export function sampleNearest(
  pixels: Uint32Array,
  w: number,
  h: number,
  fx: number,
  fy: number
): number {
  const sx = Math.floor(fx);
  const sy = Math.floor(fy);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return 0;
  return pixels[sy * w + sx];
}

/**
 * Samples a target pixel using 2x2 bilinear interpolation with premultiplied
 * alpha to avoid dark fringes along transparent silhouettes.
 */
export function sampleBilinear(
  pixels: Uint32Array,
  w: number,
  h: number,
  fx: number,
  fy: number
): number {
  const ux = fx - 0.5;
  const uy = fy - 0.5;
  const x0 = Math.floor(ux);
  const y0 = Math.floor(uy);
  const tx = ux - x0;
  const ty = uy - y0;

  if (x0 + 1 < 0 || y0 + 1 < 0 || x0 >= w || y0 >= h) return 0;

  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;

  let pr = 0;
  let pg = 0;
  let pb = 0;
  let pa = 0;

  const accumulate = (px: number, py: number, weight: number): void => {
    if (px < 0 || py < 0 || px >= w || py >= h || weight <= 0) return;
    const col = pixels[py * w + px];
    const a = ((col >>> 24) & 0xff) / 255;
    if (a <= 0) return;
    const wa = weight * a;
    pr += (col & 0xff) * wa;
    pg += ((col >>> 8) & 0xff) * wa;
    pb += ((col >>> 16) & 0xff) * wa;
    pa += wa;
  };

  accumulate(x0, y0, w00);
  accumulate(x0 + 1, y0, w10);
  accumulate(x0, y0 + 1, w01);
  accumulate(x0 + 1, y0 + 1, w11);

  if (pa <= 0.002) return 0;

  const r = Math.max(0, Math.min(255, Math.round(pr / pa)));
  const g = Math.max(0, Math.min(255, Math.round(pg / pa)));
  const b = Math.max(0, Math.min(255, Math.round(pb / pa)));
  const a = Math.max(1, Math.min(255, Math.round(pa * 255)));
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

function mitchellWeight(x: number): number {
  const ax = Math.abs(x);
  if (ax < 1) {
    return (7 * ax * ax * ax - 12 * ax * ax + 16 / 3) / 6;
  }
  if (ax < 2) {
    return ((-(7 / 3) * ax * ax * ax + 12 * ax * ax - 20 * ax + 32 / 3)) / 6;
  }
  return 0;
}

/**
 * Samples a target pixel using 4x4 Mitchell-Netravali bicubic interpolation
 * with premultiplied alpha for smooth gradients and rotation without Mach bands.
 */
export function sampleBicubic(
  pixels: Uint32Array,
  w: number,
  h: number,
  fx: number,
  fy: number
): number {
  const ux = fx - 0.5;
  const uy = fy - 0.5;
  const ix = Math.floor(ux);
  const iy = Math.floor(uy);
  const tx = ux - ix;
  const ty = uy - iy;

  if (ix + 2 < 0 || iy + 2 < 0 || ix - 1 >= w || iy - 1 >= h) return 0;

  const wx0 = mitchellWeight(-1 - tx);
  const wx1 = mitchellWeight(-tx);
  const wx2 = mitchellWeight(1 - tx);
  const wx3 = mitchellWeight(2 - tx);
  const wx = [wx0, wx1, wx2, wx3];

  let pr = 0;
  let pg = 0;
  let pb = 0;
  let pa = 0;

  for (let j = -1; j <= 2; j++) {
    const py = iy + j;
    if (py < 0 || py >= h) continue;
    const wy = mitchellWeight(j - ty);
    const rowOffset = py * w;

    for (let i = -1; i <= 2; i++) {
      const px = ix + i;
      if (px < 0 || px >= w) continue;
      const weight = wx[i + 1] * wy;
      const col = pixels[rowOffset + px];
      const a = ((col >>> 24) & 0xff) / 255;
      if (a <= 0) continue;
      const wa = weight * a;
      pr += (col & 0xff) * wa;
      pg += ((col >>> 8) & 0xff) * wa;
      pb += ((col >>> 16) & 0xff) * wa;
      pa += wa;
    }
  }

  if (pa <= 0.002) return 0;

  const r = Math.max(0, Math.min(255, Math.round(pr / pa)));
  const g = Math.max(0, Math.min(255, Math.round(pg / pa)));
  const b = Math.max(0, Math.min(255, Math.round(pb / pa)));
  const a = Math.max(1, Math.min(255, Math.round(pa * 255)));
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

export interface AffineResampleParams {
  /** World canvas X coordinate corresponding to the anchor point. */
  x: number;
  /** World canvas Y coordinate corresponding to the anchor point. */
  y: number;
  scaleX: number;
  scaleY: number;
  angleDeg: number;
  skewXDeg: number;
  skewYDeg: number;
  flipX: boolean;
  flipY: boolean;
  /** Normalized anchor X in [0..1] within the source frame. */
  anchorX: number;
  /** Normalized anchor Y in [0..1] within the source frame. */
  anchorY: number;
  sampler: SmartObjectSampler;
  /** Optional non-destructive corner distortion quad in local `[0..1] x [0..1]` space. */
  quad?: SmartCornerQuad;
  /** Optional non-destructive bicubic Bezier warp mesh in local `[0..1] x [0..1]` space. */
  warp?: WarpMeshData;
}

/**
 * Resamples a source pixel buffer into a canvas-sized buffer plus optional
 * non-destructive off-canvas `LayerOverscan` when transformed pixels extend
 * past `[0..canvasW, 0..canvasH]`.
 */
export function resampleSmartBuffer(
  src: Uint32Array,
  srcW: number,
  srcH: number,
  canvasW: number,
  canvasH: number,
  params: AffineResampleParams,
  rotSpriteBuf?: RotSpriteBuffer,
  crispBuf?: CrispStructure,
  refineCrisp = true
): { pixels: Uint32Array; overscan?: LayerOverscan } {
  const out = new Uint32Array(canvasW * canvasH);
  if (srcW <= 0 || srcH <= 0 || canvasW <= 0 || canvasH <= 0) {
    return { pixels: out };
  }

  const sx = Math.max(0.001, Math.abs(params.scaleX)) * (params.flipX ? -1 : 1);
  const sy = Math.max(0.001, Math.abs(params.scaleY)) * (params.flipY ? -1 : 1);
  const rad = (params.angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const tanX = Math.tan((Math.max(-80, Math.min(80, params.skewXDeg)) * Math.PI) / 180);
  const tanY = Math.tan((Math.max(-80, Math.min(80, params.skewYDeg)) * Math.PI) / 180);

  // Forward matrix M = R * Shear * Scale:
  //   [ m00 m01 ] = [ cos -sin ] * [ 1    tanX ] * [ sx 0  ]
  //   [ m10 m11 ]   [ sin  cos ]   [ tanY 1    ]   [ 0  sy ]
  const a00 = sx;
  const a01 = tanX * sy;
  const a10 = tanY * sx;
  const a11 = sy;

  const m00 = cos * a00 - sin * a10;
  const m01 = cos * a01 - sin * a11;
  const m10 = sin * a00 + cos * a10;
  const m11 = sin * a01 + cos * a11;

  const det = m00 * m11 - m01 * m10;
  if (Math.abs(det) < 1e-6) {
    return { pixels: out };
  }

  // Inverse matrix for destination -> source sampling
  const inv00 = m11 / det;
  const inv01 = -m01 / det;
  const inv10 = -m10 / det;
  const inv11 = m00 / det;

  const pivotSrcX = params.anchorX * srcW;
  const pivotSrcY = params.anchorY * srcH;

  // Map normalized local [0..1] coordinates to world coordinates through the affine frame
  const localNormToWorld = (u: number, v: number): { x: number; y: number } => {
    const lu = params.flipX ? 1 - u : u;
    const lv = params.flipY ? 1 - v : v;
    const lx = lu * srcW - pivotSrcX;
    const ly = lv * srcH - pivotSrcY;
    return {
      x: params.x + m00 * lx + m01 * ly,
      y: params.y + m10 * lx + m11 * ly,
    };
  };

  // Nonlinear paths: Bicubic Bezier Warp Mesh or Projective Quad (Distort)
  const hasWarp = params.warp && !isIdentityWarpMesh(params.warp);
  const hasQuad = !hasWarp && params.quad && !isIdentityQuad(params.quad);

  if (hasWarp || hasQuad) {
    let bx0 = Infinity;
    let by0 = Infinity;
    let bx1 = -Infinity;
    let by1 = -Infinity;

    const worldWarp = hasWarp
      ? transformWarpMeshPoints(params.warp!, (p) => localNormToWorld(p.x, p.y))
      : null;
    const worldQuad = hasQuad
      ? transformQuadPoints(params.quad!, (p) => localNormToWorld(p.x, p.y))
      : null;

    if (worldWarp) {
      const b = computeWarpMeshBounds(worldWarp);
      bx0 = b.minX;
      by0 = b.minY;
      bx1 = b.maxX;
      by1 = b.maxY;
    } else if (worldQuad) {
      for (const c of [worldQuad.nw, worldQuad.ne, worldQuad.se, worldQuad.sw]) {
        if (c.x < bx0) bx0 = c.x;
        if (c.y < by0) by0 = c.y;
        if (c.x > bx1) bx1 = c.x;
        if (c.y > by1) by1 = c.y;
      }
    }

    const pad = 2;
    const startX = Math.floor(bx0) - pad;
    const startY = Math.floor(by0) - pad;
    const endX = Math.ceil(bx1) + pad;
    const endY = Math.ceil(by1) + pad;
    const regionW = endX - startX + 1;
    const regionH = endY - startY + 1;
    if (regionW <= 0 || regionH <= 0 || regionW * regionH > 4096 * 4096) {
      return { pixels: out };
    }

    const hMat = worldQuad ? solveUnitSquareHomography(worldQuad) : null;
    const hInv = hMat ? invertHomography(hMat) : null;
    if (worldQuad && (!hMat || !hInv)) {
      return { pixels: out };
    }

    const uvField = worldWarp
      ? rasterizeWarpUvField(
          worldWarp,
          startX,
          startY,
          endX,
          endY,
          refineCrisp ? 14 : 9
        )
      : null;

    const uvScratch = { x: 0, y: 0 };
    const jacScratch: WarpEvalJacobian = {
      x: 0,
      y: 0,
      dxds: 0,
      dyds: 0,
      dxdt: 0,
      dydt: 0,
    };

    const inverseMap: CrispInverseMap = (wx, wy, pOut) => {
      if (hInv) {
        const res = applyHomography(hInv, wx, wy, uvScratch);
        if (!res) return false;
        pOut.fx = res.x * srcW;
        pOut.fy = res.y * srcH;
        return true;
      }
      if (!uvField || !worldWarp) return false;
      const ix = Math.floor(wx) - uvField.minX;
      const iy = Math.floor(wy) - uvField.minY;
      if (ix < 0 || iy < 0 || ix >= uvField.width || iy >= uvField.height) {
        return false;
      }
      const idx = iy * uvField.width + ix;
      if (uvField.covered[idx] === 0) return false;
      let u = uvField.uv[idx * 2];
      let v = uvField.uv[idx * 2 + 1];
      if (refineCrisp) {
        if (
          refineWarpInverse(
            worldWarp,
            wx,
            wy,
            u,
            v,
            3,
            uvScratch,
            jacScratch
          )
        ) {
          u = uvScratch.x;
          v = uvScratch.y;
        }
      }
      pOut.fx = u * srcW;
      pOut.fy = v * srcH;
      return true;
    };

    const forwardMap: CrispForwardMap = (sx, sy, pOut) => {
      const u = sx / Math.max(1, srcW);
      const v = sy / Math.max(1, srcH);
      if (hMat) {
        const res = applyHomography(hMat, u, v, uvScratch);
        if (!res) return false;
        pOut.fx = res.x;
        pOut.fy = res.y;
        return true;
      }
      if (worldWarp) {
        evalWarpMesh(worldWarp, u, v, uvScratch);
        pOut.fx = uvScratch.x;
        pOut.fy = uvScratch.y;
        return true;
      }
      return false;
    };

    let hasOutsideOpaque = false;
    let ovMinX = endX;
    let ovMinY = endY;
    let ovMaxX = startX - 1;
    let ovMaxY = startY - 1;
    const outsideEntries: Array<[number, number, number]> = [];

    const writeOut = (wx: number, wy: number, col: number): void => {
      if (wx >= 0 && wx < canvasW && wy >= 0 && wy < canvasH) {
        out[wy * canvasW + wx] = col;
      } else {
        hasOutsideOpaque = true;
        if (wx < ovMinX) ovMinX = wx;
        if (wy < ovMinY) ovMinY = wy;
        if (wx > ovMaxX) ovMaxX = wx;
        if (wy > ovMaxY) ovMaxY = wy;
        outsideEntries.push([wx, wy, col]);
      }
    };

    if (params.sampler === "crisp") {
      const cs = crispBuf ?? buildCrispStructure(src, srcW, srcH);
      renderCrispRegion(cs, {
        minX: startX,
        maxX: endX,
        minY: startY,
        maxY: endY,
        inverseMap,
        forwardMap,
        refine: refineCrisp,
        writePixel: writeOut,
      });
    } else {
      const rs =
        params.sampler === "rotsprite"
          ? (rotSpriteBuf ?? buildRotSpriteBuffer(src, srcW, srcH))
          : null;
      const rsFactor = rs ? rs.factor : 1;
      const p0 = { fx: 0, fy: 0 };
      const px = { fx: 0, fy: 0 };
      const py = { fx: 0, fy: 0 };

      for (let wy = startY; wy <= endY; wy++) {
        const cy = wy + 0.5;
        for (let wx = startX; wx <= endX; wx++) {
          const cx = wx + 0.5;
          if (!inverseMap(cx, cy, p0)) continue;

          let col: number;
          if (params.sampler === "rotsprite" && rs) {
            const okX = inverseMap(cx + 1, cy, px);
            const okY = inverseMap(cx, cy + 1, py);
            const stepXx = okX ? (px.fx - p0.fx) * rsFactor : rsFactor;
            const stepXy = okX ? (px.fy - p0.fy) * rsFactor : 0;
            const stepYx = okY ? (py.fx - p0.fx) * rsFactor : 0;
            const stepYy = okY ? (py.fy - p0.fy) * rsFactor : rsFactor;
            col = sampleRotSpriteMode(
              rs.pixels,
              rs.width,
              rs.height,
              p0.fx * rsFactor,
              p0.fy * rsFactor,
              stepXx,
              stepXy,
              stepYx,
              stepYy
            );
          } else if (params.sampler === "bilinear") {
            col = sampleBilinear(src, srcW, srcH, p0.fx, p0.fy);
          } else if (params.sampler === "bicubic") {
            col = sampleBicubic(src, srcW, srcH, p0.fx, p0.fy);
          } else {
            col = sampleNearest(src, srcW, srcH, p0.fx, p0.fy);
          }

          if (col !== 0) writeOut(wx, wy, col);
        }
      }
    }

    if (!hasOutsideOpaque || outsideEntries.length === 0) {
      return { pixels: out };
    }
    const ovW = ovMaxX - ovMinX + 1;
    const ovH = ovMaxY - ovMinY + 1;
    if (ovW * ovH > 4096 * 4096) {
      return { pixels: out };
    }
    const ovPixels = new Uint32Array(ovW * ovH);
    for (let i = 0; i < outsideEntries.length; i++) {
      const [wx, wy, col] = outsideEntries[i];
      ovPixels[(wy - ovMinY) * ovW + (wx - ovMinX)] = col;
    }
    return {
      pixels: out,
      overscan: {
        offsetX: -ovMinX,
        offsetY: -ovMinY,
        width: ovW,
        height: ovH,
        pixels: ovPixels,
      },
    };
  }

  // Fast path: 1:1 unrotated/unskewed copy (rounded to integer pixels so odd
  // source dimensions never trigger Scale2x / sub-pixel voting distortion).
  const isPureTranslate =
    Math.abs(m00 - 1) < 1e-5 &&
    Math.abs(m11 - 1) < 1e-5 &&
    Math.abs(m01) < 1e-5 &&
    Math.abs(m10) < 1e-5;

  if (isPureTranslate) {
    const ox = Math.round(params.x - pivotSrcX);
    const oy = Math.round(params.y - pivotSrcY);
    const minX = Math.min(0, ox);
    const minY = Math.min(0, oy);
    const maxX = Math.max(canvasW, ox + srcW);
    const maxY = Math.max(canvasH, oy + srcH);

    // Copy visible canvas slice
    const sxStart = Math.max(0, -ox);
    const syStart = Math.max(0, -oy);
    const sxEnd = Math.min(srcW, canvasW - ox);
    const syEnd = Math.min(srcH, canvasH - oy);
    for (let y = syStart; y < syEnd; y++) {
      const dstRow = (y + oy) * canvasW + ox;
      const srcRow = y * srcW;
      for (let x = sxStart; x < sxEnd; x++) {
        out[dstRow + x] = src[srcRow + x];
      }
    }

    const hasOutside = ox < 0 || oy < 0 || ox + srcW > canvasW || oy + srcH > canvasH;
    if (!hasOutside) {
      return { pixels: out };
    }

    // Build overscan only if any non-transparent pixel falls outside canvas bounds
    let ovMinX = maxX;
    let ovMinY = maxY;
    let ovMaxX = minX - 1;
    let ovMaxY = minY - 1;
    for (let y = 0; y < srcH; y++) {
      const wy = y + oy;
      const srcRow = y * srcW;
      for (let x = 0; x < srcW; x++) {
        const wx = x + ox;
        if (wx >= 0 && wx < canvasW && wy >= 0 && wy < canvasH) continue;
        if (src[srcRow + x] === 0) continue;
        if (wx < ovMinX) ovMinX = wx;
        if (wy < ovMinY) ovMinY = wy;
        if (wx > ovMaxX) ovMaxX = wx;
        if (wy > ovMaxY) ovMaxY = wy;
      }
    }
    if (ovMaxX < ovMinX || ovMaxY < ovMinY) {
      return { pixels: out };
    }

    const ovW = ovMaxX - ovMinX + 1;
    const ovH = ovMaxY - ovMinY + 1;
    const ovPixels = new Uint32Array(ovW * ovH);
    for (let y = 0; y < srcH; y++) {
      const wy = y + oy;
      if (wy < ovMinY || wy > ovMaxY) continue;
      const srcRow = y * srcW;
      const ovRow = (wy - ovMinY) * ovW;
      for (let x = 0; x < srcW; x++) {
        const wx = x + ox;
        if (wx < ovMinX || wx > ovMaxX) continue;
        if (wx >= 0 && wx < canvasW && wy >= 0 && wy < canvasH) continue;
        ovPixels[ovRow + (wx - ovMinX)] = src[srcRow + x];
      }
    }
    return {
      pixels: out,
      overscan: {
        offsetX: -ovMinX,
        offsetY: -ovMinY,
        width: ovW,
        height: ovH,
        pixels: ovPixels,
      },
    };
  }

  // Compute world bounding box of transformed source corners (with small padding for filters)
  const pad = params.sampler === "bicubic" ? 2 : params.sampler === "bilinear" ? 1 : 1;
  const corners: Array<[number, number]> = [
    [-pivotSrcX, -pivotSrcY],
    [srcW - pivotSrcX, -pivotSrcY],
    [srcW - pivotSrcX, srcH - pivotSrcY],
    [-pivotSrcX, srcH - pivotSrcY],
  ];
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  for (const [lx, ly] of corners) {
    const wx = params.x + m00 * lx + m01 * ly;
    const wy = params.y + m10 * lx + m11 * ly;
    if (wx < bx0) bx0 = wx;
    if (wy < by0) by0 = wy;
    if (wx > bx1) bx1 = wx;
    if (wy > by1) by1 = wy;
  }

  const startX = Math.floor(bx0) - pad;
  const startY = Math.floor(by0) - pad;
  const endX = Math.ceil(bx1) + pad;
  const endY = Math.ceil(by1) + pad;

  const normAngle = ((params.angleDeg % 360) + 360) % 360;
  const isOrthoNoSkew =
    Math.abs(params.skewXDeg) < 1e-4 &&
    Math.abs(params.skewYDeg) < 1e-4 &&
    (Math.abs(normAngle) < 1e-4 ||
      Math.abs(normAngle - 90) < 1e-4 ||
      Math.abs(normAngle - 180) < 1e-4 ||
      Math.abs(normAngle - 270) < 1e-4);
  const isCrisp = params.sampler === "crisp" && !isOrthoNoSkew;
  const isRotSprite = params.sampler === "rotsprite" && !isOrthoNoSkew;

  // Track opaque pixels outside the canvas for compact overscan storage
  let hasOutsideOpaque = false;
  let ovMinX = endX;
  let ovMinY = endY;
  let ovMaxX = startX - 1;
  let ovMaxY = startY - 1;
  const outsideEntries: Array<[number, number, number]> = [];

  if (isCrisp) {
    const cs = crispBuf ?? buildCrispStructure(src, srcW, srcH);
    renderCrispRegion(cs, {
      minX: startX,
      maxX: endX,
      minY: startY,
      maxY: endY,
      inverseMap: (wx, wy, p) => {
        const dx = wx - params.x;
        const dy = wy - params.y;
        p.fx = pivotSrcX + inv00 * dx + inv01 * dy;
        p.fy = pivotSrcY + inv10 * dx + inv11 * dy;
        return true;
      },
      refine: refineCrisp,
      writePixel: (wx, wy, col) => {
        if (wx >= 0 && wx < canvasW && wy >= 0 && wy < canvasH) {
          out[wy * canvasW + wx] = col;
        } else {
          hasOutsideOpaque = true;
          if (wx < ovMinX) ovMinX = wx;
          if (wy < ovMinY) ovMinY = wy;
          if (wx > ovMaxX) ovMaxX = wx;
          if (wy > ovMaxY) ovMaxY = wy;
          outsideEntries.push([wx, wy, col]);
        }
      },
    });
  } else {
    const rs = isRotSprite ? (rotSpriteBuf ?? buildRotSpriteBuffer(src, srcW, srcH)) : null;
    const rsFactor = rs ? rs.factor : 1;
    const rsStepXx = inv00 * rsFactor;
    const rsStepXy = inv10 * rsFactor;
    const rsStepYx = inv01 * rsFactor;
    const rsStepYy = inv11 * rsFactor;

    const sampleAt = (fx: number, fy: number): number => {
      if (params.sampler === "rotsprite" && rs) {
        return sampleRotSpriteMode(
          rs.pixels,
          rs.width,
          rs.height,
          fx * rsFactor,
          fy * rsFactor,
          rsStepXx,
          rsStepXy,
          rsStepYx,
          rsStepYy
        );
      }
      if (params.sampler === "bilinear") {
        return sampleBilinear(src, srcW, srcH, fx, fy);
      }
      if (params.sampler === "bicubic") {
        return sampleBicubic(src, srcW, srcH, fx, fy);
      }
      return sampleNearest(src, srcW, srcH, fx, fy);
    };

    for (let wy = startY; wy <= endY; wy++) {
      const dy = wy + 0.5 - params.y;
      const inCanvasY = wy >= 0 && wy < canvasH;
      const rowOffset = wy * canvasW;
      for (let wx = startX; wx <= endX; wx++) {
        const dx = wx + 0.5 - params.x;
        const fx = pivotSrcX + inv00 * dx + inv01 * dy;
        const fy = pivotSrcY + inv10 * dx + inv11 * dy;
        const col = sampleAt(fx, fy);
        if (col === 0) continue;

        if (inCanvasY && wx >= 0 && wx < canvasW) {
          out[rowOffset + wx] = col;
        } else {
          hasOutsideOpaque = true;
          if (wx < ovMinX) ovMinX = wx;
          if (wy < ovMinY) ovMinY = wy;
          if (wx > ovMaxX) ovMaxX = wx;
          if (wy > ovMaxY) ovMaxY = wy;
          outsideEntries.push([wx, wy, col]);
        }
      }
    }
  }

  if (!hasOutsideOpaque || outsideEntries.length === 0) {
    return { pixels: out };
  }

  const ovW = ovMaxX - ovMinX + 1;
  const ovH = ovMaxY - ovMinY + 1;
  // Safety cap to prevent accidental runaway memory allocation on extreme scales
  if (ovW * ovH > 4096 * 4096) {
    return { pixels: out };
  }
  const ovPixels = new Uint32Array(ovW * ovH);
  for (let i = 0; i < outsideEntries.length; i++) {
    const [wx, wy, col] = outsideEntries[i];
    ovPixels[(wy - ovMinY) * ovW + (wx - ovMinX)] = col;
  }

  return {
    pixels: out,
    overscan: {
      offsetX: -ovMinX,
      offsetY: -ovMinY,
      width: ovW,
      height: ovH,
      pixels: ovPixels,
    },
  };
}
