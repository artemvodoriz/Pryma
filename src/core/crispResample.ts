/**
 * Crisp — adaptive pixel-art resampler.
 *
 * Preserves sharp palette colors, thin 1px lines, exterior outlines, and
 * isolated 1px detail pixels during transforms while keeping interactive
 * dragging fast and committing a deeper refinement pass on release.
 *
 * Accepts any generalized `CrispInverseMap` (affine, skew, perspective, warp).
 */

export interface CrispPoint {
  fx: number;
  fy: number;
}

export type CrispInverseMap = (
  worldX: number,
  worldY: number,
  out: CrispPoint
) => boolean;

export interface CrispStructure {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint32Array;
  readonly upPixels: Uint32Array;
  readonly upWidth: number;
  readonly upHeight: number;
  readonly factor: number;
}

function canon(c: number): number {
  return (c >>> 24) === 0 ? 0 : c >>> 0;
}

/**
 * Groups closely related shades of the same hue while keeping saturated tones
 * separate from neutral/dark shadows. Scoped to the refinement pass so shaded
 * interiors retain distinct tones during base resampling.
 */
function sameFamily(a: number, b: number): boolean {
  if (a === b) return true;
  const aa = a >>> 24;
  const ab = b >>> 24;
  if (aa === 0 && ab === 0) return true;
  if (aa === 0 || ab === 0) return false;
  const da = aa - ab;
  if (da * da > 900) return false;

  const r1 = a & 0xff;
  const g1 = (a >>> 8) & 0xff;
  const b1 = (a >>> 16) & 0xff;
  const r2 = b & 0xff;
  const g2 = (b >>> 8) & 0xff;
  const b2 = (b >>> 16) & 0xff;

  const mx1 = r1 >= g1 ? (r1 >= b1 ? r1 : b1) : g1 >= b1 ? g1 : b1;
  const mn1 = r1 <= g1 ? (r1 <= b1 ? r1 : b1) : g1 <= b1 ? g1 : b1;
  const mx2 = r2 >= g2 ? (r2 >= b2 ? r2 : b2) : g2 >= b2 ? g2 : b2;
  const mn2 = r2 <= g2 ? (r2 <= b2 ? r2 : b2) : g2 <= b2 ? g2 : b2;

  const isSat1 = mx1 >= 28 && mx1 - mn1 >= mx1 * 0.35;
  const isSat2 = mx2 >= 28 && mx2 - mn2 >= mx2 * 0.35;

  if (isSat1 && isSat2) {
    const dot = r1 * r2 + g1 * g2 + b1 * b2;
    if (dot <= 0) return false;
    const n1Sq = r1 * r1 + g1 * g1 + b1 * b1;
    const n2Sq = r2 * r2 + g2 * g2 + b2 * b2;
    const maxHi = mx1 >= mx2 ? mx1 : mx2;
    const maxLo = mx1 <= mx2 ? mx1 : mx2;
    return dot * dot >= 0.94 * n1Sq * n2Sq && maxHi <= maxLo * 2.2;
  }

  if (isSat1 !== isSat2) return false;

  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const dy = 0.299 * dr + 0.587 * dg + 0.114 * db;
  const dcb = -0.1687 * dr - 0.3313 * dg + 0.5 * db;
  const dcr = 0.5 * dr - 0.4187 * dg - 0.0813 * db;
  return dy * dy * 2.2 + dcb * dcb + dcr * dcr + da * da * 1.5 <= 1200;
}

/**
 * Single 2x corner-preserving upscale pass using exact color equality so
 * shaded tones stay distinct across curves and gradients.
 */
function upscale2x(
  src: Uint32Array,
  w: number,
  h: number
): { pixels: Uint32Array; width: number; height: number } {
  const outW = w * 2;
  const outH = h * 2;
  const out = new Uint32Array(outW * outH);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    const o0 = y * 2 * outW;
    const o1 = o0 + outW;

    for (let x = 0; x < w; x++) {
      const p = src[row + x];
      const b = y > 0 ? src[row - w + x] : 0;
      const hNb = y < h - 1 ? src[row + w + x] : 0;
      const d = x > 0 ? src[row + x - 1] : 0;
      const f = x < w - 1 ? src[row + x + 1] : 0;

      let e0 = p;
      let e1 = p;
      let e2 = p;
      let e3 = p;

      if (b !== hNb && d !== f) {
        if (d === b) e0 = d;
        if (b === f) e1 = f;
        if (d === hNb) e2 = d;
        if (hNb === f) e3 = f;
      }

      const ox = x * 2;
      out[o0 + ox] = canon(e0);
      out[o0 + ox + 1] = canon(e1);
      out[o1 + ox] = canon(e2);
      out[o1 + ox + 1] = canon(e3);
    }
  }

  return { pixels: out, width: outW, height: outH };
}

/**
 * Builds an adaptive pre-scaled structure bounded by source area for fast
 * memory usage and interactive latency.
 */
export function buildCrispStructure(
  src: Uint32Array,
  w: number,
  h: number
): CrispStructure {
  const count = w * h;
  const pixels = new Uint32Array(count);
  for (let i = 0; i < count; i++) pixels[i] = canon(src[i]);

  if (w <= 0 || h <= 0) {
    return {
      width: w,
      height: h,
      pixels,
      upPixels: pixels,
      upWidth: w,
      upHeight: h,
      factor: 1,
    };
  }

  const area = w * h;
  let passes = 0;
  if (area <= 128 * 128) passes = 3; // 8x
  else if (area <= 256 * 256) passes = 2; // 4x
  else if (area <= 512 * 512) passes = 1; // 2x

  let upPixels: Uint32Array = pixels;
  let upW = w;
  let upH = h;
  let factor = 1;

  for (let i = 0; i < passes; i++) {
    const next = upscale2x(upPixels, upW, upH);
    upPixels = next.pixels;
    upW = next.width;
    upH = next.height;
    factor *= 2;
  }

  return {
    width: w,
    height: h,
    pixels,
    upPixels,
    upWidth: upW,
    upHeight: upH,
    factor,
  };
}

// Reusable scratch buffers for zero-allocation per-pixel voting
const VOTE_COLS = new Uint32Array(16);
const VOTE_WGTS = new Float32Array(16);
const VOTE_MIN_D2 = new Float32Array(16);

const SUB4_X = [
  -0.375, -0.125, 0.125, 0.375,
  -0.375, -0.125, 0.125, 0.375,
  -0.375, -0.125, 0.125, 0.375,
  -0.375, -0.125, 0.125, 0.375,
];
const SUB4_Y = [
  -0.375, -0.375, -0.375, -0.375,
  -0.125, -0.125, -0.125, -0.125,
  0.125, 0.125, 0.125, 0.125,
  0.375, 0.375, 0.375, 0.375,
];
const SUB4_D2 = SUB4_X.map((x, i) => x * x + SUB4_Y[i] * SUB4_Y[i]);
const SUB4_W = SUB4_D2.map((d2) => Math.exp(-d2 * 2.2));
let SUB4_W_SUM = 0;
for (let i = 0; i < SUB4_W.length; i++) SUB4_W_SUM += SUB4_W[i];

const SUB2_X = [-0.25, 0.25, -0.25, 0.25];
const SUB2_Y = [-0.25, -0.25, 0.25, 0.25];
const SUB2_D2 = [0.125, 0.125, 0.125, 0.125];
const SUB2_W = [1, 1, 1, 1];
const SUB2_W_SUM = 4;

export type CrispForwardMap = (
  srcX: number,
  srcY: number,
  out: CrispPoint
) => boolean;

export interface CrispRegionOptions {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  inverseMap: CrispInverseMap;
  /**
   * Optional explicit forward coordinate mapper `(srcX, srcY) -> (worldX, worldY)`.
   * Recommended for strong nonlinear deformations (e.g. Warp mesh) where local
   * Newton-Raphson inversion from the region center may fail to converge.
   */
  forwardMap?: CrispForwardMap;
  /**
   * When `true`, enables Stage 2 source-verified 1px line-thickness and gap
   * repair (heals broken multi-tone 1px lines, trims 2x2 clumps & L-jaggies
   * back to crisp 1px while keeping exact 8-connectivity and palette).
   * Intended for drag-end, numeric commits, Apply, and Smart Object renders.
   */
  refine?: boolean;
  acceptPixel?: (wx: number, wy: number) => boolean;
  writePixel: (wx: number, wy: number, color: number) => void;
}

/**
 * Renders a `CrispStructure` through an arbitrary inverse coordinate mapping
 * using weighted multi-sample voting, a balanced silhouette threshold, and
 * exterior spike cleanup.
 */
export function renderCrispRegion(
  st: CrispStructure,
  opts: CrispRegionOptions
): void {
  const { minX, maxX, minY, maxY, inverseMap, acceptPixel, writePixel } = opts;
  const rw = maxX - minX + 1;
  const rh = maxY - minY + 1;
  if (rw <= 0 || rh <= 0) return;

  const total = rw * rh;
  const outColors = new Uint32Array(total);
  const outMask = new Uint8Array(total);
  const outCov = new Float32Array(total);

  const upPixels = st.upPixels;
  const upW = st.upWidth;
  const upH = st.upHeight;
  const factor = st.factor;

  const useSub4 = total <= 384 * 384;
  const subX = useSub4 ? SUB4_X : SUB2_X;
  const subY = useSub4 ? SUB4_Y : SUB2_Y;
  const subD2 = useSub4 ? SUB4_D2 : SUB2_D2;
  const subW = useSub4 ? SUB4_W : SUB2_W;
  const wSum = useSub4 ? SUB4_W_SUM : SUB2_W_SUM;
  const subN = subX.length;

  const coord: CrispPoint = { fx: 0, fy: 0 };

  for (let ry = 0; ry < rh; ry++) {
    const wy = minY + ry;
    const row = ry * rw;
    for (let rx = 0; rx < rw; rx++) {
      const wx = minX + rx;
      if (acceptPixel && !acceptPixel(wx, wy)) continue;

      const idx = row + rx;
      outMask[idx] = 1;

      const cx = wx + 0.5;
      const cy = wy + 0.5;

      let uniq = 0;
      let opqW = 0;

      for (let s = 0; s < subN; s++) {
        if (!inverseMap(cx + subX[s], cy + subY[s], coord)) continue;
        const ux = Math.floor(coord.fx * factor);
        const uy = Math.floor(coord.fy * factor);
        const col =
          ux >= 0 && uy >= 0 && ux < upW && uy < upH
            ? upPixels[uy * upW + ux]
            : 0;
        const w = subW[s];
        const d2 = subD2[s];
        if (col !== 0) opqW += w;

        let found = false;
        for (let k = 0; k < uniq; k++) {
          if (VOTE_COLS[k] === col) {
            VOTE_WGTS[k] += w;
            if (d2 < VOTE_MIN_D2[k]) VOTE_MIN_D2[k] = d2;
            found = true;
            break;
          }
        }
        if (!found) {
          VOTE_COLS[uniq] = col;
          VOTE_WGTS[uniq] = w;
          VOTE_MIN_D2[uniq] = d2;
          uniq++;
        }
      }

      if (uniq === 0) continue;

      const alphaFrac = opqW / wSum;
      outCov[idx] = alphaFrac;

      // Balanced silhouette threshold (`>= 0.50`) prevents adjacent border
      // shades from losing to empty air without bloating rounded shapes.
      // Opaque candidates compete by exact palette color weight.
      const mustOpq = alphaFrac >= 0.5;
      let bestK = -1;
      if (!mustOpq) {
        bestK = 0;
        for (let k = 0; k < uniq; k++) {
          if (VOTE_COLS[k] === 0) {
            bestK = k;
            break;
          }
        }
      } else if (uniq === 1) {
        bestK = 0;
      } else {
        let bestColW = -1;
        for (let k = 0; k < uniq; k++) {
          if (VOTE_COLS[k] === 0) continue;
          const colW = VOTE_WGTS[k];
          if (
            colW > bestColW + 1e-6 ||
            (Math.abs(colW - bestColW) <= 1e-6 &&
              VOTE_MIN_D2[k] < VOTE_MIN_D2[bestK])
          ) {
            bestColW = colW;
            bestK = k;
          }
        }
        if (bestK === -1) bestK = 0;
      }

      outColors[idx] = VOTE_COLS[bestK];
    }
  }

  // Strictly exterior weak 1px spike polish (automatically active near <= 1:1 scale;
  // never modifies interior pixels, highlights, eyes, or strong claws).
  const pA: CrispPoint = { fx: 0, fy: 0 };
  const pB: CrispPoint = { fx: 0, fy: 0 };
  const pC: CrispPoint = { fx: 0, fy: 0 };
  const midX = (minX + maxX) * 0.5 + 0.5;
  const midY = (minY + maxY) * 0.5 + 0.5;
  let localSrcStep = 1;
  if (
    inverseMap(midX, midY, pA) &&
    inverseMap(midX + 1, midY, pB) &&
    inverseMap(midX, midY + 1, pC)
  ) {
    localSrcStep = Math.min(
      Math.hypot(pB.fx - pA.fx, pB.fy - pA.fy),
      Math.hypot(pC.fx - pA.fx, pC.fy - pA.fy)
    );
  }

  if (localSrcStep >= 0.8) {
    const drops: number[] = [];
    for (let ry = 1; ry < rh - 1; ry++) {
      const row = ry * rw;
      for (let rx = 1; rx < rw - 1; rx++) {
        const idx = row + rx;
        if (!outMask[idx] || outColors[idx] === 0) continue;
        if (outCov[idx] >= 0.6) continue;
        const bn = outColors[idx - rw] !== 0 ? 1 : 0;
        const bs = outColors[idx + rw] !== 0 ? 1 : 0;
        const be = outColors[idx + 1] !== 0 ? 1 : 0;
        const bw = outColors[idx - 1] !== 0 ? 1 : 0;
        if (bn + bs + be + bw === 0 && outCov[idx] < 0.68) {
          drops.push(idx);
          continue;
        }
        if (bn + bs + be + bw === 1) {
          const diagAway =
            (bn && (outColors[idx + rw - 1] !== 0 || outColors[idx + rw + 1] !== 0)) ||
            (bs && (outColors[idx - rw - 1] !== 0 || outColors[idx - rw + 1] !== 0)) ||
            (be && (outColors[idx - rw - 1] !== 0 || outColors[idx + rw - 1] !== 0)) ||
            (bw && (outColors[idx - rw + 1] !== 0 || outColors[idx + rw + 1] !== 0));
          if (!diagAway) drops.push(idx);
        }
      }
    }
    for (let i = 0; i < drops.length; i++) {
      outColors[drops[i]] = 0;
    }
  }

  // Stage 2: Source-verified 1px multi-tone line gap & thickness repair
  // Runs when dragging stops / numeric input / Apply / Smart Object render.
  if (opts.refine && localSrcStep >= 0.72 && localSrcStep <= 1.8) {
    refineCrispLines(
      outColors,
      outMask,
      minX,
      minY,
      rw,
      rh,
      st.pixels,
      st.width,
      st.height,
      inverseMap,
      opts.forwardMap
    );
  }

  for (let ry = 0; ry < rh; ry++) {
    const wy = minY + ry;
    const row = ry * rw;
    for (let rx = 0; rx < rw; rx++) {
      const idx = row + rx;
      if (!outMask[idx]) continue;
      const c = outColors[idx];
      if (c === 0) continue;
      writePixel(minX + rx, wy, c);
    }
  }
}

function isIn2x2Fam(
  px: Uint32Array,
  w: number,
  h: number,
  x: number,
  y: number,
  ref: number
): boolean {
  const n = y > 0 && sameFamily(px[(y - 1) * w + x], ref);
  const s = y < h - 1 && sameFamily(px[(y + 1) * w + x], ref);
  const e = x < w - 1 && sameFamily(px[y * w + x + 1], ref);
  const wn = x > 0 && sameFamily(px[y * w + x - 1], ref);
  return (
    (n && e && x < w - 1 && y > 0 && sameFamily(px[(y - 1) * w + x + 1], ref)) ||
    (n && wn && x > 0 && y > 0 && sameFamily(px[(y - 1) * w + x - 1], ref)) ||
    (s && e && x < w - 1 && y < h - 1 && sameFamily(px[(y + 1) * w + x + 1], ref)) ||
    (s && wn && x > 0 && y < h - 1 && sameFamily(px[(y + 1) * w + x - 1], ref))
  );
}

function isSourceThinLine(
  px: Uint32Array,
  w: number,
  h: number,
  x: number,
  y: number
): boolean {
  const c = px[y * w + x];
  if (c === 0 || isIn2x2Fam(px, w, h, x, y, c)) return false;
  const n = y > 0 ? px[(y - 1) * w + x] : 0;
  const s = y < h - 1 ? px[(y + 1) * w + x] : 0;
  const e = x < w - 1 ? px[y * w + x + 1] : 0;
  const wn = x > 0 ? px[y * w + x - 1] : 0;
  const bn = sameFamily(n, c);
  const bs = sameFamily(s, c);
  const be = sameFamily(e, c);
  const bw = sameFamily(wn, c);
  const c4 = (bn ? 1 : 0) + (bs ? 1 : 0) + (be ? 1 : 0) + (bw ? 1 : 0);
  let cDiag = 0;
  if (y > 0 && x > 0 && sameFamily(px[(y - 1) * w + x - 1], c) && !bn && !bw) cDiag++;
  if (y > 0 && x < w - 1 && sameFamily(px[(y - 1) * w + x + 1], c) && !bn && !be) cDiag++;
  if (y < h - 1 && x > 0 && sameFamily(px[(y + 1) * w + x - 1], c) && !bs && !bw) cDiag++;
  if (y < h - 1 && x < w - 1 && sameFamily(px[(y + 1) * w + x + 1], c) && !bs && !be) cDiag++;
  return c4 <= 2 && c4 + cDiag >= 2;
}

const RING_8_OX = [-1, 0, 1, 1, 1, 0, -1, -1];
const RING_8_OY = [-1, -1, -1, 0, 1, 1, 1, 0];

/**
 * Exact 8-connectivity simplicity check: returns true if removing `(x, y)` keeps
 * all remaining same-family pixels in its 3x3 ring connected via 8-adjacency.
 */
function canTrimWithoutBreak(
  px: Uint32Array,
  w: number,
  h: number,
  x: number,
  y: number,
  ref: number
): boolean {
  const ptsX = new Int32Array(8);
  const ptsY = new Int32Array(8);
  let n = 0;
  for (let d = 0; d < 8; d++) {
    const nx = x + RING_8_OX[d];
    const ny = y + RING_8_OY[d];
    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
    if (sameFamily(px[ny * w + nx], ref)) {
      ptsX[n] = nx;
      ptsY[n] = ny;
      n++;
    }
  }
  if (n < 2) return false;
  let vis = 1; // bitmask of visited nodes (node 0)
  const stack = new Int32Array(8);
  let sp = 0;
  stack[sp++] = 0;
  let reached = 1;
  while (sp > 0) {
    const cur = stack[--sp];
    const cx = ptsX[cur];
    const cy = ptsY[cur];
    for (let j = 0; j < n; j++) {
      if ((vis & (1 << j)) !== 0) continue;
      if (Math.abs(ptsX[j] - cx) <= 1 && Math.abs(ptsY[j] - cy) <= 1) {
        vis |= 1 << j;
        reached++;
        stack[sp++] = j;
      }
    }
  }
  return reached === n;
}

const S2_SUB = [-0.375, -0.125, 0.125, 0.375];

/**
 * Stage 2 — Source-verified 1px line, outline, and detail refinement.
 *
 * 1. Heals 1px gaps along broken thin lines verified against the source.
 * 2. Trims redundant 2x2 clumps and L-shaped doubles on thin lines while
 *    preserving 8-connectivity.
 * 3. Smoothly refines defective high-contrast lines and exterior outlines.
 */
function refineCrispLines(
  dst: Uint32Array,
  mask: Uint8Array,
  minX: number,
  minY: number,
  rw: number,
  rh: number,
  src: Uint32Array,
  sw: number,
  sh: number,
  inverseMap: CrispInverseMap,
  forwardMap?: CrispForwardMap
): void {
  const sTotal = sw * sh;
  const srcThin = new Uint8Array(sTotal);
  const srcIn2x2 = new Uint8Array(sTotal);
  for (let y = 0; y < sh; y++) {
    const row = y * sw;
    for (let x = 0; x < sw; x++) {
      const i = row + x;
      if (src[i] === 0) continue;
      if (isIn2x2Fam(src, sw, sh, x, y, src[i])) srcIn2x2[i] = 1;
      else if (isSourceThinLine(src, sw, sh, x, y)) srcThin[i] = 1;
    }
  }

  // Precompute local source contrast so Stage 2 trims focus on true high-contrast
  // 1px lines/trims and leave subtle interior armor/cloak shading untouched.
  const srcThinContrast = new Float32Array(sTotal);
  for (let y = 0; y < sh; y++) {
    const row = y * sw;
    for (let x = 0; x < sw; x++) {
      const i = row + x;
      if (!srcThin[i]) continue;
      const c = src[i];
      let cSum = 0;
      let cCnt = 0;
      if (y > 0 && !sameFamily(src[i - sw], c)) { cSum += visualContrast(c, src[i - sw]); cCnt++; }
      if (y < sh - 1 && !sameFamily(src[i + sw], c)) { cSum += visualContrast(c, src[i + sw]); cCnt++; }
      if (x > 0 && !sameFamily(src[i - 1], c)) { cSum += visualContrast(c, src[i - 1]); cCnt++; }
      if (x < sw - 1 && !sameFamily(src[i + 1], c)) { cSum += visualContrast(c, src[i + 1]); cCnt++; }
      srcThinContrast[i] = cCnt > 0 ? cSum / cCnt : 0;
    }
  }

  const invPt: CrispPoint = { fx: 0, fy: 0 };

  const famCoverage = (
    rx: number,
    ry: number,
    ref: number
  ): {
    cov: number;
    bestCol: number;
    isThinSrc: boolean;
    isFillSrc: boolean;
    avgContrast: number;
  } => {
    const cx = minX + rx + 0.5;
    const cy = minY + ry + 0.5;
    let cov = 0;
    let bestCol = 0;
    let bestD2 = 1e9;
    let thinHits = 0;
    let fillHits = 0;
    let cSum = 0;

    for (let iy = 0; iy < 4; iy++) {
      const oy = S2_SUB[iy];
      for (let ix = 0; ix < 4; ix++) {
        const ox = S2_SUB[ix];
        if (!inverseMap(cx + ox, cy + oy, invPt)) continue;
        const sx = Math.floor(invPt.fx);
        const sy = Math.floor(invPt.fy);
        if (sx < 0 || sy < 0 || sx >= sw || sy >= sh) continue;
        const si = sy * sw + sx;
        const sc = src[si];
        if (sameFamily(sc, ref)) {
          cov += 1 / 16;
          const d2 = ox * ox + oy * oy;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestCol = sc;
          }
          if (srcThin[si]) {
            thinHits++;
            cSum += srcThinContrast[si];
          }
          if (srcIn2x2[si]) fillHits++;
        }
      }
    }
    return {
      cov,
      bestCol,
      isThinSrc: thinHits >= 2,
      isFillSrc: fillHits >= 3,
      avgContrast: thinHits > 0 ? cSum / thinHits : 0,
    };
  };

  const pickBackground = (
    rx: number,
    ry: number,
    ref: number,
    blocked?: Set<number>,
    allowZero = false
  ): number => {
    const i = ry * rw + rx;
    // Never punch transparent holes on interior line trims: only collect opaque
    // non-family cardinal neighbors unless `allowZero` is explicitly enabled
    // for exterior outlines bordering transparent air. When `blocked` is
    // provided (e.g. a newly placed refined line), ignore neighbors across that
    // barrier so background colors never bleed from the opposite side of a line.
    const nbs: number[] = [];
    const tryPush = (idx: number) => {
      if (blocked && blocked.has(idx)) return;
      const nc = dst[idx];
      if (!sameFamily(nc, ref) && (allowZero || nc !== 0)) nbs.push(nc);
    };
    if (ry > 0) tryPush(i - rw);
    if (ry < rh - 1) tryPush(i + rw);
    if (rx > 0) tryPush(i - 1);
    if (rx < rw - 1) tryPush(i + 1);
    if (nbs.length === 0) return dst[i];

    // If all unblocked neighbors belong to a single color family (e.g. only red
    // on this side of the gold trim, or only transparent air outside a border),
    // return it immediately without letting sub-pixel source samples override it.
    let singleFam = true;
    for (let a = 1; a < nbs.length; a++) {
      if (!sameFamily(nbs[a], nbs[0])) {
        singleFam = false;
        break;
      }
    }
    if (singleFam) return nbs[0];

    // Otherwise, score ONLY among the unblocked same-side neighbor candidates
    const cx = minX + rx + 0.5;
    const cy = minY + ry + 0.5;
    let bestC = nbs[0];
    let bestScore = -1;

    for (let a = 0; a < nbs.length; a++) {
      const nc = nbs[a];
      let dup = false;
      for (let p = 0; p < a; p++) if (nbs[p] === nc) { dup = true; break; }
      if (dup) continue;

      let score = 0;
      for (let iy = 0; iy < 4; iy++) {
        const oy = S2_SUB[iy];
        for (let ix = 0; ix < 4; ix++) {
          const ox = S2_SUB[ix];
          if (!inverseMap(cx + ox, cy + oy, invPt)) continue;
          const sx = Math.floor(invPt.fx);
          const sy = Math.floor(invPt.fy);
          const sc =
            sx >= 0 && sy >= 0 && sx < sw && sy < sh ? src[sy * sw + sx] : 0;
          if (sameFamily(sc, nc)) score += 1;
        }
      }
      let cnt = 0;
      for (let b = 0; b < nbs.length; b++) if (nbs[b] === nc) cnt++;
      score += cnt * 0.5;
      if (score > bestScore) {
        bestScore = score;
        bestC = nc;
      }
    }
    return bestC;
  };

  // Step 0: Recover strict-majority 1px thin-line pixels pinched below 50%.
  // Surgical: ONLY fires on high-contrast thin lines (`srcThinContrast >= 100`) that
  // already have a same-family neighbor in `dst` (fixes genuine pinched breaks like
  // a 3px gap on gold trim while leaving grey armor/face/shading 100% untouched).
  const pinched: Array<[number, number]> = [];
  for (let ry = 0; ry < rh; ry++) {
    const row = ry * rw;
    for (let rx = 0; rx < rw; rx++) {
      const i = row + rx;
      if (!mask[i]) continue;
      const cur = dst[i];
      if (cur === 0) continue;

      const cx = minX + rx + 0.5;
      const cy = minY + ry + 0.5;
      let thinSample = 0;
      let uniq = 0;
      for (let iy = 0; iy < 4; iy++) {
        const oy = S2_SUB[iy];
        for (let ix = 0; ix < 4; ix++) {
          const ox = S2_SUB[ix];
          if (!inverseMap(cx + ox, cy + oy, invPt)) continue;
          const sx = Math.floor(invPt.fx);
          const sy = Math.floor(invPt.fy);
          if (sx < 0 || sy < 0 || sx >= sw || sy >= sh) continue;
          const si = sy * sw + sx;
          const sc = src[si];
          if (sc === 0 || !srcThin[si] || srcIn2x2[si] || srcThinContrast[si] < 100) {
            continue;
          }
          thinSample++;
          let found = false;
          for (let k = 0; k < uniq; k++) {
            if (VOTE_COLS[k] === sc) {
              VOTE_WGTS[k] += 1;
              const d2 = ox * ox + oy * oy;
              if (d2 < VOTE_MIN_D2[k]) VOTE_MIN_D2[k] = d2;
              found = true;
              break;
            }
          }
          if (!found) {
            VOTE_COLS[uniq] = sc;
            VOTE_WGTS[uniq] = 1;
            VOTE_MIN_D2[uniq] = ox * ox + oy * oy;
            uniq++;
          }
        }
      }
      if (thinSample < 9) continue;

      let bestK = -1;
      let bestFamCnt = 0;
      let bestColCnt = 0;
      for (let k = 0; k < uniq; k++) {
        const col = VOTE_COLS[k];
        let famCnt = VOTE_WGTS[k];
        for (let j = 0; j < uniq; j++) {
          if (j !== k && sameFamily(col, VOTE_COLS[j])) famCnt += VOTE_WGTS[j];
        }
        if (
          famCnt > bestFamCnt ||
          (famCnt === bestFamCnt &&
            (VOTE_WGTS[k] > bestColCnt ||
              (VOTE_WGTS[k] === bestColCnt && VOTE_MIN_D2[k] < VOTE_MIN_D2[bestK])))
        ) {
          bestFamCnt = famCnt;
          bestColCnt = VOTE_WGTS[k];
          bestK = k;
        }
      }
      if (bestK === -1 || bestFamCnt < 9) continue;
      const winCol = VOTE_COLS[bestK];
      if (sameFamily(cur, winCol)) continue;
      // Only restore if connected to an existing pixel of the same line family
      let hasFamNb = false;
      for (let dy = -1; dy <= 1 && !hasFamNb; dy++) {
        const ny = ry + dy;
        if (ny < 0 || ny >= rh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = rx + dx;
          if (nx < 0 || nx >= rw) continue;
          if (sameFamily(dst[ny * rw + nx], winCol)) {
            hasFamNb = true;
            break;
          }
        }
      }
      if (!hasFamNb) continue;
      if (famCoverage(rx, ry, winCol).isFillSrc) continue;
      pinched.push([i, winCol]);
    }
  }
  for (let k = 0; k < pinched.length; k++) {
    dst[pinched[k][0]] = pinched[k][1];
  }

  // Step 1: Heal 1px gaps along thin multi-tone lines (both straight/diagonal
  // AND knight's-move `dx=±1, dy=±2` / `dx=±2, dy=±1` breaks verified against `src`).
  const heals: Array<[number, number]> = [];
  for (let ry = 1; ry < rh - 1; ry++) {
    const row = ry * rw;
    for (let rx = 1; rx < rw - 1; rx++) {
      const i = row + rx;
      if (!mask[i]) continue;
      const cur = dst[i];
      const pairA = [i - 1, i - rw, i - rw - 1, i - rw + 1];
      const pairB = [i + 1, i + rw, i + rw + 1, i + rw - 1];
      let healedHere = false;
      for (let p = 0; p < 4; p++) {
        const a = pairA[p];
        const b = pairB[p];
        const ca = dst[a];
        const cb = dst[b];
        if (ca === 0 || cb === 0) continue;
        if (!sameFamily(ca, cb) || sameFamily(cur, ca)) continue;
        const ax = a % rw;
        const ay = (a - ax) / rw;
        const bx = b % rw;
        const by = (b - bx) / rw;
        if (isIn2x2Fam(dst, rw, rh, ax, ay, ca) && isIn2x2Fam(dst, rw, rh, bx, by, ca)) {
          continue;
        }
        const info = famCoverage(rx, ry, ca);
        if (
          info.isThinSrc &&
          !info.isFillSrc &&
          info.avgContrast >= 100 &&
          info.cov >= 0.16 &&
          info.bestCol !== 0
        ) {
          heals.push([i, info.bestCol]);
          healedHere = true;
          break;
        }
      }
      if (healedHere) continue;

      // Also catch knight's-move gaps (e.g. a 1px vertical break between (x, y-1) and (x+1, y+1))
      // ONLY when neither candidate bridge cell already contains the family AND
      // the original source strongly confirms the 1px line passes right through this cell.
      // All 8 symmetric knight's-move gap orientations (covers every 2:1 / 1:2 break angle)
      const kPairs: ReadonlyArray<readonly [number, number, number, number]> = [
        [0, -1, 1, 1],
        [0, -1, -1, 1],
        [0, 1, 1, -1],
        [0, 1, -1, -1],
        [-1, 0, 1, 1],
        [-1, 0, 1, -1],
        [1, 0, -1, 1],
        [1, 0, -1, -1],
      ];
      for (let p = 0; p < kPairs.length; p++) {
        const [axOff, ayOff, bxOff, byOff] = kPairs[p];
        const ax = rx + axOff;
        const ay = ry + ayOff;
        const bx = rx + bxOff;
        const by = ry + byOff;
        if (ax < 0 || ay < 0 || ax >= rw || ay >= rh) continue;
        if (bx < 0 || by < 0 || bx >= rw || by >= rh) continue;
        const ca = dst[ay * rw + ax];
        const cb = dst[by * rw + bx];
        if (ca === 0 || cb === 0) continue;
        if (!sameFamily(ca, cb) || sameFamily(cur, ca)) continue;
        // Skip if already connected via the other diagonal intermediate pixel
        const mid2x = ax === rx ? bx : rx;
        const mid2y = ay === ry ? by : ry;
        if (sameFamily(dst[mid2y * rw + mid2x], ca)) continue;
        if (isIn2x2Fam(dst, rw, rh, ax, ay, ca) && isIn2x2Fam(dst, rw, rh, bx, by, ca)) {
          continue;
        }
        const info = famCoverage(rx, ry, ca);
        if (
          info.isThinSrc &&
          !info.isFillSrc &&
          info.avgContrast >= 100 &&
          info.cov >= 0.2 &&
          info.bestCol !== 0
        ) {
          heals.push([i, info.bestCol]);
          break;
        }
      }
    }
  }
  for (let k = 0; k < heals.length; k++) {
    dst[heals[k][0]] = heals[k][1];
  }

  // Step 2: Trim 2x2 double-thickness clumps on high-contrast 1px source lines
  for (let ry = 0; ry < rh - 1; ry++) {
    const row = ry * rw;
    for (let rx = 0; rx < rw - 1; rx++) {
      const i00 = row + rx;
      if (!mask[i00]) continue;
      const c = dst[i00];
      if (c === 0) continue;
      const i10 = i00 + 1;
      const i01 = i00 + rw;
      const i11 = i01 + 1;
      if (
        !sameFamily(dst[i10], c) ||
        !sameFamily(dst[i01], c) ||
        !sameFamily(dst[i11], c)
      ) {
        continue;
      }

      const qIdx = [i00, i10, i01, i11];
      const qX = [rx, rx + 1, rx, rx + 1];
      const qY = [ry, ry, ry + 1, ry + 1];
      let allThin = true;
      let weakest = -1;
      let weakestCov = 999;

      for (let q = 0; q < 4; q++) {
        if (!mask[qIdx[q]]) {
          allThin = false;
          break;
        }
        const info = famCoverage(qX[q], qY[q], c);
        if (info.isFillSrc || !info.isThinSrc || info.avgContrast < 100) {
          allThin = false;
          break;
        }
        if (info.cov < weakestCov && canTrimWithoutBreak(dst, rw, rh, qX[q], qY[q], c)) {
          weakestCov = info.cov;
          weakest = q;
        }
      }
      if (!allThin || weakest === -1) continue;
      dst[qIdx[weakest]] = pickBackground(qX[weakest], qY[weakest], c);
    }
  }

  // Step 3: Trim L-shaped corner doubles & weak side T-bumps ONLY on high-contrast
  // 1px lines where source coverage is genuinely weak (leaves healthy shading alone).
  for (let ry = 1; ry < rh - 1; ry++) {
    const row = ry * rw;
    for (let rx = 1; rx < rw - 1; rx++) {
      const i = row + rx;
      if (!mask[i]) continue;
      const c = dst[i];
      if (c === 0) continue;

      const bn = sameFamily(dst[i - rw], c);
      const bs = sameFamily(dst[i + rw], c);
      const be = sameFamily(dst[i + 1], c);
      const bw = sameFamily(dst[i - 1], c);
      const c4 = (bn ? 1 : 0) + (bs ? 1 : 0) + (be ? 1 : 0) + (bw ? 1 : 0);

      if (c4 === 3) {
        if (!canTrimWithoutBreak(dst, rw, rh, rx, ry, c)) continue;
        const infoSelf = famCoverage(rx, ry, c);
        if (
          infoSelf.isFillSrc ||
          !infoSelf.isThinSrc ||
          infoSelf.avgContrast < 100 ||
          infoSelf.cov >= 0.4
        ) {
          continue;
        }
        dst[i] = pickBackground(rx, ry, c);
        continue;
      }

      if (c4 !== 2) continue;
      if ((bn && bs) || (be && bw)) continue;

      let innerSame = false;
      let adjAx = rx;
      let adjAy = ry;
      let adjBx = rx;
      let adjBy = ry;
      if (bn && be) {
        innerSame = sameFamily(dst[i - rw + 1], c);
        adjAy = ry - 1;
        adjBx = rx + 1;
      } else if (bn && bw) {
        innerSame = sameFamily(dst[i - rw - 1], c);
        adjAy = ry - 1;
        adjBx = rx - 1;
      } else if (bs && be) {
        innerSame = sameFamily(dst[i + rw + 1], c);
        adjAy = ry + 1;
        adjBx = rx + 1;
      } else {
        innerSame = sameFamily(dst[i + rw - 1], c);
        adjAy = ry + 1;
        adjBx = rx - 1;
      }
      if (innerSame) continue;

      if (!canTrimWithoutBreak(dst, rw, rh, rx, ry, c)) continue;

      const infoSelf = famCoverage(rx, ry, c);
      if (
        infoSelf.isFillSrc ||
        !infoSelf.isThinSrc ||
        infoSelf.avgContrast < 100 ||
        infoSelf.cov >= 0.56
      ) {
        continue;
      }

      const infoA = famCoverage(adjAx, adjAy, c);
      const infoB = famCoverage(adjBx, adjBy, c);
      // Only trim an L-corner when it is clearly weaker than both neighbors
      if (infoSelf.cov > infoA.cov + 0.04 || infoSelf.cov > infoB.cov + 0.04) continue;

      dst[i] = pickBackground(rx, ry, c);
    }
  }

  // Step 4: Selective, defect-gated line and outline refinement (handles
  // slanted staircases, arcs, closed loops, and substantial exterior 1px
  // outlines ONLY where real defects remain).
  const lineInfo = reconstructSourceLines(
    dst,
    mask,
    minX,
    minY,
    rw,
    rh,
    src,
    sw,
    sh,
    srcIn2x2,
    inverseMap,
    pickBackground,
    forwardMap
  );

  // Exterior L-corner fallback: trim any remaining high-contrast exterior
  // L-double bordering transparent air (preserves exact 8-connectivity).
  for (let ry = 1; ry < rh - 1; ry++) {
    const row = ry * rw;
    for (let rx = 1; rx < rw - 1; rx++) {
      const i = row + rx;
      if (!mask[i] || lineInfo.protectedIdx.has(i)) continue;
      const c = dst[i];
      if (c === 0) continue;

      const bn = sameFamily(dst[i - rw], c);
      const bs = sameFamily(dst[i + rw], c);
      const be = sameFamily(dst[i + 1], c);
      const bw = sameFamily(dst[i - 1], c);
      if ((bn ? 1 : 0) + (bs ? 1 : 0) + (be ? 1 : 0) + (bw ? 1 : 0) !== 2) {
        continue;
      }
      if ((bn && bs) || (be && bw)) continue;
      const inner =
        (bn && be && sameFamily(dst[i - rw + 1], c)) ||
        (bn && bw && sameFamily(dst[i - rw - 1], c)) ||
        (bs && be && sameFamily(dst[i + rw + 1], c)) ||
        (bs && bw && sameFamily(dst[i + rw - 1], c));
      if (inner || !canTrimWithoutBreak(dst, rw, rh, rx, ry, c)) continue;

      if (
        dst[i - rw] !== 0 &&
        dst[i + rw] !== 0 &&
        dst[i - 1] !== 0 &&
        dst[i + 1] !== 0
      ) {
        continue;
      }

      const info = famCoverage(rx, ry, c);
      if (
        info.isFillSrc ||
        !info.isThinSrc ||
        info.avgContrast < 100 ||
        info.cov >= 0.72
      ) {
        continue;
      }

      const aX = rx + (be ? 1 : bw ? -1 : 0);
      const aY = ry + (bn ? -1 : bs ? 1 : 0);
      const infoA = famCoverage(aX, ry, c);
      const infoB = famCoverage(rx, aY, c);
      if (info.cov <= infoA.cov + 0.05 && info.cov <= infoB.cov + 0.05) {
        dst[i] = pickBackground(rx, ry, c, undefined, true);
      }
    }
  }

  // Step 5: Symmetric bright + dark 1px contrast point preservation (runs
  // AFTER line refinement so thin-blade glints, eyes, pupils, rivets, gems,
  // and buckle dots are never overwritten by reconstructed lines).
  if (lineInfo.fwd) {
    preserveContrastPoints(
      dst,
      mask,
      minX,
      minY,
      rw,
      rh,
      src,
      sw,
      sh,
      lineInfo.inLineSrc,
      lineInfo.protectedIdx,
      lineInfo.closedOutlineIdx,
      lineInfo.fwd,
      inverseMap
    );
  }
}

interface SrcLinePt {
  x: number;
  y: number;
  col: number;
}

function visualContrast(a: number, b: number): number {
  const aa = a >>> 24;
  const ab = b >>> 24;
  if (aa === 0 && ab === 0) return 0;
  if (aa === 0 || ab === 0) return 140;
  const r1 = a & 0xff;
  const g1 = (a >>> 8) & 0xff;
  const b1 = (a >>> 16) & 0xff;
  const r2 = b & 0xff;
  const g2 = (b >>> 8) & 0xff;
  const b2 = (b >>> 16) & 0xff;
  const y1 = 0.299 * r1 + 0.587 * g1 + 0.114 * b1;
  const y2 = 0.299 * r2 + 0.587 * g2 + 0.114 * b2;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.abs(y1 - y2) + 0.35 * Math.hypot(dr, dg, db);
}

/**
 * Anchor-constrained, corner-preserving path smoothing for 1px source chains.
 * Pins sharp corners, relaxes intermediate points within their own pixel
 * cell, and resamples the resulting path for crisp pixel projection.
 */
function smoothChainPath(pts: SrcLinePt[], isClosed: boolean): SrcLinePt[] {
  const n = pts.length;
  if (n < 4) return pts;

  const pinned = new Uint8Array(n);
  if (!isClosed) {
    pinned[0] = 1;
    pinned[n - 1] = 1;
  }
  const k = Math.min(3, Math.floor((n - 1) / 2));
  for (let i = 0; i < n; i++) {
    if (!isClosed && (i < k || i >= n - k)) continue;
    const prev = pts[(i - k + n) % n];
    const cur = pts[i];
    const next = pts[(i + k) % n];
    const v1x = prev.x - cur.x;
    const v1y = prev.y - cur.y;
    const v2x = next.x - cur.x;
    const v2y = next.y - cur.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-3 || l2 < 1e-3) continue;
    // Angle < ~115 deg (cos > -0.42) -> preserve as sharp corner
    if ((v1x * v2x + v1y * v2y) / (l1 * l2) > -0.42) {
      pinned[i] = 1;
    }
  }

  let cur: SrcLinePt[] = pts.map((p) => ({ x: p.x, y: p.y, col: p.col }));
  const alpha = 0.22;
  const maxShift = 0.46;
  for (let iter = 0; iter < 18; iter++) {
    const next: SrcLinePt[] = cur.map((p) => ({ x: p.x, y: p.y, col: p.col }));
    for (let i = 0; i < n; i++) {
      if (pinned[i]) continue;
      if (!isClosed && (i === 0 || i === n - 1)) continue;
      const a = cur[(i - 1 + n) % n];
      const b = cur[(i + 1) % n];
      const lapX = 0.5 * (a.x + b.x);
      const lapY = 0.5 * (a.y + b.y);
      const tx = (1 - alpha) * lapX + alpha * pts[i].x;
      const ty = (1 - alpha) * lapY + alpha * pts[i].y;
      const dx = tx - pts[i].x;
      const dy = ty - pts[i].y;
      const dist = Math.hypot(dx, dy);
      if (dist > maxShift) {
        next[i].x = pts[i].x + (dx / dist) * maxShift;
        next[i].y = pts[i].y + (dy / dist) * maxShift;
      } else {
        next[i].x = tx;
        next[i].y = ty;
      }
    }
    cur = next;
  }

  const dense: SrcLinePt[] = [];
  const segs = isClosed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = cur[isClosed ? (i - 1 + n) % n : Math.max(0, i - 1)];
    const p1 = cur[i];
    const p2 = cur[(i + 1) % n];
    const p3 = cur[isClosed ? (i + 2) % n : Math.min(n - 1, i + 2)];
    for (let s = 0; s < 4; s++) {
      const t = s / 4;
      if (pinned[i] || pinned[(i + 1) % n]) {
        dense.push({
          x: p1.x + (p2.x - p1.x) * t,
          y: p1.y + (p2.y - p1.y) * t,
          col: t < 0.5 ? p1.col : p2.col,
        });
      } else {
        const t2 = t * t;
        const t3 = t2 * t;
        dense.push({
          x:
            0.5 *
            (2 * p1.x +
              (-p0.x + p2.x) * t +
              (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
              (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
          y:
            0.5 *
            (2 * p1.y +
              (-p0.y + p2.y) * t +
              (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
              (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
          col: t < 0.5 ? p1.col : p2.col,
        });
      }
    }
  }
  if (!isClosed) dense.push(cur[n - 1]);
  return dense;
}

function stripLCorners(
  pts: Array<[number, number]>,
  isClosed = false
): Array<[number, number]> {
  if (pts.length <= 2) return pts;
  const out: Array<[number, number]> = [pts[0]];
  let i = 1;
  while (i < pts.length - 1) {
    const a = out[out.length - 1];
    const b = pts[i];
    const c = pts[i + 1];
    if (
      Math.abs(a[0] - c[0]) === 1 &&
      Math.abs(a[1] - c[1]) === 1 &&
      Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) === 1 &&
      Math.abs(b[0] - c[0]) + Math.abs(b[1] - c[1]) === 1
    ) {
      i++;
      continue;
    }
    out.push(b);
    i++;
  }
  out.push(pts[pts.length - 1]);
  if (isClosed && out.length >= 3) {
    const a = out[out.length - 2];
    const b = out[out.length - 1];
    const c = out[0];
    if (
      Math.abs(a[0] - c[0]) === 1 &&
      Math.abs(a[1] - c[1]) === 1 &&
      Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) === 1 &&
      Math.abs(b[0] - c[0]) + Math.abs(b[1] - c[1]) === 1
    ) {
      out.pop();
    }
    if (out.length >= 3) {
      const a2 = out[out.length - 1];
      const b2 = out[0];
      const c2 = out[1];
      if (
        Math.abs(a2[0] - c2[0]) === 1 &&
        Math.abs(a2[1] - c2[1]) === 1 &&
        Math.abs(a2[0] - b2[0]) + Math.abs(a2[1] - b2[1]) === 1 &&
        Math.abs(b2[0] - c2[0]) + Math.abs(b2[1] - c2[1]) === 1
      ) {
        out.shift();
      }
    }
  }
  return out;
}

/**
 * Locally inverts a smooth `CrispInverseMap` so line refinement works for
 * affine, skew, perspective, and nonlinear transforms without requiring an
 * explicit forward-transform callback.
 */
function makeForwardProjector(
  minX: number,
  minY: number,
  rw: number,
  rh: number,
  inverseMap: CrispInverseMap
): ((sx: number, sy: number, out: CrispPoint) => boolean) | null {
  const midX = minX + rw * 0.5;
  const midY = minY + rh * 0.5;
  const p0: CrispPoint = { fx: 0, fy: 0 };
  const px: CrispPoint = { fx: 0, fy: 0 };
  const py: CrispPoint = { fx: 0, fy: 0 };
  if (
    !inverseMap(midX, midY, p0) ||
    !inverseMap(midX + 1, midY, px) ||
    !inverseMap(midX, midY + 1, py)
  ) {
    return null;
  }
  const j00 = px.fx - p0.fx;
  const j01 = py.fx - p0.fx;
  const j10 = px.fy - p0.fy;
  const j11 = py.fy - p0.fy;
  const det0 = j00 * j11 - j01 * j10;
  if (Math.abs(det0) < 1e-6) return null;

  const invJ00 = j11 / det0;
  const invJ01 = -j01 / det0;
  const invJ10 = -j10 / det0;
  const invJ11 = j00 / det0;

  const cur: CrispPoint = { fx: 0, fy: 0 };
  const dxPt: CrispPoint = { fx: 0, fy: 0 };
  const dyPt: CrispPoint = { fx: 0, fy: 0 };

  return (sx: number, sy: number, out: CrispPoint): boolean => {
    const d0x = sx - p0.fx;
    const d0y = sy - p0.fy;
    let wx = midX + invJ00 * d0x + invJ01 * d0y;
    let wy = midY + invJ10 * d0x + invJ11 * d0y;

    for (let iter = 0; iter < 4; iter++) {
      if (!inverseMap(wx, wy, cur)) return false;
      const ex = sx - cur.fx;
      const ey = sy - cur.fy;
      if (ex * ex + ey * ey < 1e-6) {
        out.fx = wx;
        out.fy = wy;
        return true;
      }
      if (!inverseMap(wx + 0.5, wy, dxPt) || !inverseMap(wx, wy + 0.5, dyPt)) {
        return false;
      }
      const a = (dxPt.fx - cur.fx) * 2;
      const b = (dyPt.fx - cur.fx) * 2;
      const c = (dxPt.fy - cur.fy) * 2;
      const d = (dyPt.fy - cur.fy) * 2;
      const det = a * d - b * c;
      if (Math.abs(det) < 1e-6) return false;
      wx += (d * ex - b * ey) / det;
      wy += (-c * ex + a * ey) / det;
    }
    if (!inverseMap(wx, wy, cur)) return false;
    const ex = sx - cur.fx;
    const ey = sy - cur.fy;
    if (ex * ex + ey * ey > 0.25) return false;
    out.fx = wx;
    out.fy = wy;
    return true;
  };
}

interface LineReconstructionResult {
  fwd: ((sx: number, sy: number, out: CrispPoint) => boolean) | null;
  inLineSrc: Set<number>;
  protectedIdx: Set<number>;
  closedOutlineIdx: Set<number>;
}

function reconstructSourceLines(
  dst: Uint32Array,
  mask: Uint8Array,
  minX: number,
  minY: number,
  rw: number,
  rh: number,
  src: Uint32Array,
  sw: number,
  sh: number,
  srcIn2x2: Uint8Array,
  inverseMap: CrispInverseMap,
  pickBackground: (
    rx: number,
    ry: number,
    ref: number,
    blocked?: Set<number>,
    allowZero?: boolean
  ) => number,
  forwardMap?: CrispForwardMap
): LineReconstructionResult {
  const inLineSrc = new Set<number>();
  const protectedIdx = new Set<number>();
  const closedOutlineIdx = new Set<number>();
  const fwd = forwardMap ?? makeForwardProjector(minX, minY, rw, rh, inverseMap);
  if (!fwd) {
    return { fwd: null, inLineSrc, protectedIdx, closedOutlineIdx };
  }

  const getThinNeighbors = (x: number, y: number, ref: number): number[] => {
    const res: number[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= sh) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= sw) continue;
        const ni = ny * sw + nx;
        if (srcIn2x2[ni] || src[ni] === 0) continue;
        if (!sameFamily(src[ni], ref)) continue;
        // Skip redundant diagonal bridge when an orthogonal thin pixel connects them
        if (dx !== 0 && dy !== 0) {
          const i1 = y * sw + nx;
          const i2 = ny * sw + x;
          if (
            (!srcIn2x2[i1] && sameFamily(src[i1], ref)) ||
            (!srcIn2x2[i2] && sameFamily(src[i2], ref))
          ) {
            continue;
          }
        }
        res.push(ni);
      }
    }
    return res;
  };

  const sTotal = sw * sh;
  const deg = new Int32Array(sTotal);
  const nodes: number[] = [];
  for (let y = 0; y < sh; y++) {
    const row = y * sw;
    for (let x = 0; x < sw; x++) {
      const i = row + x;
      if (src[i] === 0 || srcIn2x2[i]) continue;
      const nbs = getThinNeighbors(x, y, src[i]);
      deg[i] = nbs.length;
      if (nbs.length > 0) nodes.push(i);
    }
  }
  if (nodes.length === 0) {
    return { fwd, inLineSrc, protectedIdx, closedOutlineIdx };
  }

  const usedEdge = new Set<number>();
  const edgeKey = (a: number, b: number): number =>
    a < b ? a * sTotal + b : b * sTotal + a;

  interface QualifiedChain {
    ref: number;
    pts: SrcLinePt[];
    closed: boolean;
    exterior: boolean;
    contrast: number;
  }
  const chains: QualifiedChain[] = [];

  const traceFrom = (start: number, firstNb: number) => {
    const ref = src[start];
    const indices: number[] = [start];
    const pts: SrcLinePt[] = [
      {
        x: (start % sw) + 0.5,
        y: Math.floor(start / sw) + 0.5,
        col: src[start],
      },
    ];
    usedEdge.add(edgeKey(start, firstNb));
    let prev = start;
    let cur = firstNb;
    while (true) {
      const cx = cur % sw;
      const cy = Math.floor(cur / sw);
      indices.push(cur);
      pts.push({ x: cx + 0.5, y: cy + 0.5, col: src[cur] });
      if (deg[cur] !== 2) break;
      const nbs = getThinNeighbors(cx, cy, ref);
      let next = -1;
      for (let k = 0; k < nbs.length; k++) {
        const ni = nbs[k];
        if (ni !== prev && !usedEdge.has(edgeKey(cur, ni))) {
          next = ni;
          break;
        }
      }
      if (next === -1) break;
      usedEdge.add(edgeKey(cur, next));
      prev = cur;
      cur = next;
    }

    // Require length >= 5 so dots, eyes, and short speckles remain untouched
    if (pts.length < 5) return;
    for (let k = 0; k < indices.length; k++) inLineSrc.add(indices[k]);

    const closed =
      Math.hypot(
        pts[pts.length - 1].x - pts[0].x,
        pts[pts.length - 1].y - pts[0].y
      ) < 1.5;
    if (closed) pts.pop();

    let cSum = 0;
    let cCnt = 0;
    let extCnt = 0;
    for (let k = 0; k < pts.length; k++) {
      const px = Math.floor(pts[k].x);
      const py = Math.floor(pts[k].y);
      let touchesTransp = false;
      for (let d = 0; d < 4; d++) {
        const nx = px + (d === 0 ? -1 : d === 1 ? 1 : 0);
        const ny = py + (d === 2 ? -1 : d === 3 ? 1 : 0);
        const nc = nx >= 0 && ny >= 0 && nx < sw && ny < sh ? src[ny * sw + nx] : 0;
        if (nc === 0) touchesTransp = true;
        if (!sameFamily(nc, ref)) {
          cSum += visualContrast(pts[k].col, nc);
          cCnt++;
        }
      }
      if (touchesTransp) extCnt++;
    }
    const avgContrast = cCnt > 0 ? cSum / cCnt : 0;
    const extFrac = extCnt / pts.length;
    if (avgContrast < 100) return;

    if (extFrac < 0.6) {
      chains.push({ ref, pts, closed, exterior: false, contrast: avgContrast });
    } else if (closed || pts.length >= 10) {
      // Also refine substantial exterior 1px outlines (closed box/character
      // borders and long clean strokes) so angled straight borders do not
      // turn into doubled L-staircases at angles like 20°-35°.
      chains.push({ ref, pts, closed, exterior: true, contrast: avgContrast });
    }
  };

  for (let i = 0; i < nodes.length; i++) {
    const ni = nodes[i];
    if (deg[ni] === 2) continue;
    const nbs = getThinNeighbors(ni % sw, Math.floor(ni / sw), src[ni]);
    for (let k = 0; k < nbs.length; k++) {
      if (!usedEdge.has(edgeKey(ni, nbs[k]))) traceFrom(ni, nbs[k]);
    }
  }
  for (let i = 0; i < nodes.length; i++) {
    const ni = nodes[i];
    if (deg[ni] !== 2) continue;
    const nbs = getThinNeighbors(ni % sw, Math.floor(ni / sw), src[ni]);
    for (let k = 0; k < nbs.length; k++) {
      if (!usedEdge.has(edgeKey(ni, nbs[k]))) traceFrom(ni, nbs[k]);
    }
  }

  if (chains.length === 0) {
    return { fwd, inLineSrc, protectedIdx, closedOutlineIdx };
  }
  // Paint stronger/longer lines last so major trims win any shared junction
  chains.sort((a, b) => a.pts.length - b.pts.length || a.contrast - b.contrast);

  const pa: CrispPoint = { fx: 0, fy: 0 };

  for (let cIdx = 0; cIdx < chains.length; cIdx++) {
    const chain = chains[cIdx];
    const ref = chain.ref;
    const smooth = smoothChainPath(chain.pts, chain.closed);
    if (smooth.length < 2) continue;

    // 1. Project the smoothed path through `inverseMap`
    const rawPts: Array<[number, number]> = [];
    const rawCols: number[] = [];
    let totalGaps = 0;
    let ok = true;

    for (let s = 0; s < smooth.length; s++) {
      if (!fwd(smooth[s].x, smooth[s].y, pa)) {
        ok = false;
        break;
      }
      const fx = pa.fx - minX;
      const fy = pa.fy - minY;
      const rx = Math.floor(fx);
      const ry = Math.floor(fy);
      if (rx < 0 || ry < 0 || rx >= rw || ry >= rh) continue;

      // Track gaps along the continuous curve right in the post-Steps-0-3 buffer
      let hit = false;
      for (let oy = -1; oy <= 1 && !hit; oy++) {
        const ty = ry + oy;
        if (ty < 0 || ty >= rh) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const tx = rx + ox;
          if (tx < 0 || tx >= rw) continue;
          if (!sameFamily(dst[ty * rw + tx], ref)) continue;
          if (Math.hypot(tx + 0.5 - fx, ty + 0.5 - fy) <= 0.96) {
            hit = true;
            break;
          }
        }
      }
      if (!hit) totalGaps++;

      if (rawPts.length > 0) {
        const last = rawPts[rawPts.length - 1];
        if (last[0] === rx && last[1] === ry) continue;
        if (Math.abs(rx - last[0]) > 1 || Math.abs(ry - last[1]) > 1) {
          rawPts.push([
            Math.round((rx + last[0]) / 2),
            Math.round((ry + last[1]) / 2),
          ]);
          rawCols.push(smooth[s].col);
        }
      }
      rawPts.push([rx, ry]);
      rawCols.push(smooth[s].col);
    }

    if (!ok || rawPts.length < 2) continue;

    // 2. Whole-chain health gate: count 2x2 clumps, L-doubles, and off-curve
    // wobble (e.g. a 13° line flipping back and forth between two columns even
    // when it has zero gaps!). Healthy chains keep their exact Stage 1 pixels.
    let totalClumps = 0;
    let totalLDoubles = 0;
    let offLineCount = 0;
    const countedLD = new Set<number>();
    const countedClump = new Set<number>();
    const rawSet = new Set<number>();
    for (let k = 0; k < rawPts.length; k++) {
      rawSet.add(rawPts[k][1] * rw + rawPts[k][0]);
    }

    for (let k = 0; k < rawPts.length; k++) {
      const cx = rawPts[k][0];
      const cy = rawPts[k][1];
      for (let oy = -1; oy <= 1; oy++) {
        const ry = cy + oy;
        if (ry < 0 || ry >= rh) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const rx = cx + ox;
          if (rx < 0 || rx >= rw) continue;
          const idx = ry * rw + rx;
          if (!mask[idx] || !sameFamily(dst[idx], ref)) continue;
          if ((ox !== 0 || oy !== 0) && !rawSet.has(idx) && !countedLD.has(-idx - 1)) {
            countedLD.add(-idx - 1);
            offLineCount++;
          }
          if (rx < rw - 1 && ry < rh - 1 && !countedClump.has(idx)) {
            if (
              sameFamily(dst[idx + 1], ref) &&
              sameFamily(dst[idx + rw], ref) &&
              sameFamily(dst[idx + rw + 1], ref)
            ) {
              countedClump.add(idx);
              totalClumps++;
            }
          }
          if (rx > 0 && ry > 0 && rx < rw - 1 && ry < rh - 1 && !countedLD.has(idx)) {
            const bn = sameFamily(dst[idx - rw], ref);
            const bs = sameFamily(dst[idx + rw], ref);
            const be = sameFamily(dst[idx + 1], ref);
            const bw = sameFamily(dst[idx - 1], ref);
            const c4 = (bn ? 1 : 0) + (bs ? 1 : 0) + (be ? 1 : 0) + (bw ? 1 : 0);
            if (c4 === 2 && !((bn && bs) || (be && bw))) {
              const inner =
                (bn && be && sameFamily(dst[idx - rw + 1], ref)) ||
                (bn && bw && sameFamily(dst[idx - rw - 1], ref)) ||
                (bs && be && sameFamily(dst[idx + rw + 1], ref)) ||
                (bs && bw && sameFamily(dst[idx + rw - 1], ref));
              if (!inner) {
                countedLD.add(idx);
                totalLDoubles++;
              }
            }
          }
        }
      }
    }

    const needsRebuild = chain.exterior
      ? totalGaps >= 1 ||
        totalClumps >= 1 ||
        totalLDoubles >= 1 ||
        offLineCount >= 2
      : totalGaps >= 1 ||
        totalClumps >= 1 ||
        totalLDoubles >= 2 ||
        offLineCount >= 3;
    if (!needsRebuild) continue;

    // 3. Strip L-corners for a crisp, pixel-perfect 1px curve with exact source palette colors
    const clean = stripLCorners(rawPts, chain.closed);
    const targetPixels = new Map<number, number>();
    for (let k = 0; k < clean.length; k++) {
      const px = clean[k][0];
      const py = clean[k][1];
      const idx = py * rw + px;
      if (!mask[idx]) continue;
      let bestCol = ref;
      let bestD = 1e9;
      for (let j = 0; j < rawPts.length; j++) {
        const d = Math.abs(rawPts[j][0] - px) + Math.abs(rawPts[j][1] - py);
        if (d < bestD) {
          bestD = d;
          bestCol = rawCols[j];
        }
      }
      targetPixels.set(idx, bestCol);
    }
    if (targetPixels.size === 0) continue;

    // 4. Write the new refined line FIRST so it acts as a hard barrier, then
    // replace wobbly off-line duplicates strictly from same-side neighbors
    // (prevents colors like black shadow from leaking across a gold trim onto red).
    const clearList: number[] = [];
    const seenClear = new Set<number>();
    for (let p = 0; p < chain.pts.length; p++) {
      if (!fwd(chain.pts[p].x, chain.pts[p].y, pa)) continue;
      const bx = Math.floor(pa.fx) - minX;
      const by = Math.floor(pa.fy) - minY;
      for (let oy = -1; oy <= 1; oy++) {
        const ry = by + oy;
        if (ry < 0 || ry >= rh) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const rx = bx + ox;
          if (rx < 0 || rx >= rw) continue;
          const idx = ry * rw + rx;
          if (
            seenClear.has(idx) ||
            targetPixels.has(idx) ||
            protectedIdx.has(idx) ||
            !mask[idx]
          ) {
            continue;
          }
          if (!sameFamily(dst[idx], ref)) continue;
          let nearTarget = false;
          for (let dy = -1; dy <= 1 && !nearTarget; dy++) {
            const ty = ry + dy;
            if (ty < 0 || ty >= rh) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const tx = rx + dx;
              if (tx < 0 || tx >= rw) continue;
              if (targetPixels.has(ty * rw + tx)) {
                nearTarget = true;
                break;
              }
            }
          }
          if (nearTarget) {
            seenClear.add(idx);
            clearList.push(idx);
          }
        }
      }
    }

    targetPixels.forEach((col, idx) => {
      dst[idx] = col;
      protectedIdx.add(idx);
      if (chain.closed && chain.exterior) closedOutlineIdx.add(idx);
    });

    // Clear off-line duplicates strictly using non-line, non-cleared neighbors
    const barrier = new Set<number>(protectedIdx);
    for (let k = 0; k < clearList.length; k++) barrier.add(clearList[k]);

    for (let k = 0; k < clearList.length; k++) {
      const idx = clearList[k];
      const rx = idx % rw;
      const ry = (idx - rx) / rw;
      dst[idx] = pickBackground(rx, ry, ref, barrier, chain.exterior);
      barrier.delete(idx);
    }
  }

  // Trim 1px corner "horns" sticking strictly into empty air on closed
  // exterior outlines (leaves open blade/claw/hair endpoints untouched).
  if (closedOutlineIdx.size > 0) {
    for (let pass = 0; pass < 2; pass++) {
      const drops: number[] = [];
      closedOutlineIdx.forEach((idx) => {
        const rx = idx % rw;
        const ry = (idx - rx) / rw;
        if (rx < 1 || ry < 1 || rx >= rw - 1 || ry >= rh - 1) return;
        const c = dst[idx];
        if (c === 0) return;

        let same8 = 0;
        let same4 = 0;
        let zero4 = 0;
        let oppDiagOpq = 0;
        let diagX = 0;
        let diagY = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nc = dst[(ry + dy) * rw + (rx + dx)];
            if (sameFamily(nc, c)) {
              same8++;
              if (dx === 0 || dy === 0) same4++;
              else {
                diagX = dx;
                diagY = dy;
              }
            }
            if ((dx === 0 || dy === 0) && nc === 0) zero4++;
          }
        }
        if (same8 === 1 && same4 === 0 && zero4 >= 3) {
          drops.push(idx);
          return;
        }
        // Tightened corner-horn case: single diagonal outline neighbor whose
        // two orthogonal bridge cells are already occupied by the outline or
        // interior fill, while the opposite diagonal outside this pixel is air.
        if (same8 === 1 && same4 === 0 && zero4 >= 2) {
          const b1 = dst[ry * rw + (rx + diagX)];
          const b2 = dst[(ry + diagY) * rw + rx];
          oppDiagOpq = dst[(ry - diagY) * rw + (rx - diagX)] !== 0 ? 1 : 0;
          if (b1 !== 0 && b2 !== 0 && oppDiagOpq === 0) {
            drops.push(idx);
          }
        }
      });
      if (drops.length === 0) break;
      for (let k = 0; k < drops.length; k++) {
        const idx = drops[k];
        dst[idx] = 0;
        closedOutlineIdx.delete(idx);
        protectedIdx.delete(idx);
      }
    }
  }

  // Final barrier-leak cleanup: remove isolated 1px foreign specks trapped
  // right beside a reconstructed line (e.g. a single black dot stranded on the
  // red cloak side across a rotated gold trim).
  if (protectedIdx.size > 0) {
    const leakFixes: Array<[number, number]> = [];
    for (let ry = 1; ry < rh - 1; ry++) {
      const row = ry * rw;
      for (let rx = 1; rx < rw - 1; rx++) {
        const idx = row + rx;
        if (!mask[idx] || protectedIdx.has(idx)) continue;
        const c = dst[idx];
        if (c === 0) continue;

        const nbs = [idx - rw, idx + rw, idx - 1, idx + 1];
        let touchesLine = false;
        let sameCard = 0;
        const otherCols: number[] = [];
        for (let d = 0; d < 4; d++) {
          const ni = nbs[d];
          if (protectedIdx.has(ni)) {
            touchesLine = true;
            continue;
          }
          const nc = dst[ni];
          if (nc === 0) continue;
          if (sameFamily(nc, c)) sameCard++;
          else otherCols.push(nc);
        }
        if (!touchesLine || sameCard > 0 || otherCols.length < 2) continue;
        // Require unanimous background family among all non-line neighbors
        let allSameOther = true;
        for (let d = 1; d < otherCols.length; d++) {
          if (!sameFamily(otherCols[d], otherCols[0])) {
            allSameOther = false;
            break;
          }
        }
        if (!allSameOther) continue;
        // Only heal if the cell does NOT have strong 8-connected same-family support
        // (preserves real 1px diagonal strokes ending at a trim)
        let sameDiag = 0;
        for (let dy = -1; dy <= 1; dy += 2) {
          for (let dx = -1; dx <= 1; dx += 2) {
            const ni = (ry + dy) * rw + (rx + dx);
            if (!protectedIdx.has(ni) && dst[ni] !== 0 && sameFamily(dst[ni], c)) {
              sameDiag++;
            }
          }
        }
        if (sameDiag === 0) {
          leakFixes.push([idx, otherCols[0]]);
        }
      }
    }
    for (let k = 0; k < leakFixes.length; k++) {
      dst[leakFixes[k][0]] = leakFixes[k][1];
    }
  }

  return { fwd, inLineSrc, protectedIdx, closedOutlineIdx };
}

/**
 * Symmetric bright + dark `1px` contrast point-detail preservation.
 *
 * Uses `visualContrast` (`|dLuma| + 0.35 * rgbDist`), so bright glints/gems/eyes
 * and dark pupils/rivets/buckle-dots/notches are detected identically:
 * - Strictly isolated (`0` same-family 8-neighbors in `src`) and not on any
 *   `1px` line chain (`len >= 5`).
 * - Adaptive surround threshold (`4/4`: `avg >= 80, min >= 60`; `3/4`:
 *   `avg >= 100, min >= 65`; `2/4`: `avg >= 145, min >= 100`; thin `2px` part
 *   with `2/2` matching opaque cardinal and `>= 2` opaque diagonal neighbors:
 *   `avg >= 115, min >= 95`).
 * - Collapses doubled blots back to `1px`, restores vanished points strictly
 *   onto their matching opaque background family (never overwriting closed
 *   exterior outlines), and gently prunes accidental stray `1px` specks that
 *   have no matching pixel in the `3x3` inverse source neighborhood.
 */
function preserveContrastPoints(
  dst: Uint32Array,
  mask: Uint8Array,
  minX: number,
  minY: number,
  rw: number,
  rh: number,
  src: Uint32Array,
  sw: number,
  sh: number,
  inLineSrc: Set<number>,
  protectedLineIdx: Set<number>,
  closedOutlineIdx: Set<number>,
  fwd: (sx: number, sy: number, out: CrispPoint) => boolean,
  inverseMap: CrispInverseMap
): void {
  interface ContrastFeature {
    x: number;
    y: number;
    col: number;
    bg: number;
  }
  const feats: ContrastFeature[] = [];

  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const i = y * sw + x;
      const c = src[i];
      if (c === 0 || inLineSrc.has(i)) continue;

      let famN = 0;
      for (let dy = -1; dy <= 1 && famN === 0; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (sameFamily(src[(y + dy) * sw + (x + dx)], c)) {
            famN++;
            break;
          }
        }
      }
      if (famN > 0) continue;

      const card: number[] = [];
      const nC = src[i - sw];
      const sC = src[i + sw];
      const wC = src[i - 1];
      const eC = src[i + 1];
      if (wC !== 0) card.push(wC);
      if (eC !== 0) card.push(eC);
      if (nC !== 0) card.push(nC);
      if (sC !== 0) card.push(sC);
      if (card.length < 2) continue;

      let bestBg = card[0];
      let bestBgCnt = 0;
      for (let a = 0; a < card.length; a++) {
        let cnt = 0;
        for (let b = 0; b < card.length; b++) {
          if (sameFamily(card[a], card[b])) cnt++;
        }
        if (cnt > bestBgCnt) {
          bestBgCnt = cnt;
          bestBg = card[a];
        }
      }

      let cSum = 0;
      let minC = 1e9;
      for (let k = 0; k < card.length; k++) {
        const cv = visualContrast(c, card[k]);
        cSum += cv;
        if (cv < minC) minC = cv;
      }
      const avgC = cSum / card.length;

      let accepted = false;
      if (card.length >= 3) {
        if (bestBgCnt === 4 && avgC >= 80 && minC >= 60) accepted = true;
        else if (bestBgCnt === 3 && avgC >= 100 && minC >= 65) accepted = true;
        else if (bestBgCnt === 2 && avgC >= 145 && minC >= 100) accepted = true;
      } else if (card.length === 2 && bestBgCnt === 2 && avgC >= 115 && minC >= 95) {
        let diagOpq = 0;
        if (src[(y - 1) * sw + (x - 1)] !== 0) diagOpq++;
        if (src[(y - 1) * sw + (x + 1)] !== 0) diagOpq++;
        if (src[(y + 1) * sw + (x - 1)] !== 0) diagOpq++;
        if (src[(y + 1) * sw + (x + 1)] !== 0) diagOpq++;
        if (diagOpq >= 2) accepted = true;
      }

      if (accepted) {
        feats.push({ x: x + 0.5, y: y + 0.5, col: c, bg: bestBg });
      }
    }
  }

  const protectedPts = new Set<number>();
  const fp: CrispPoint = { fx: 0, fy: 0 };

  for (let fIdx = 0; fIdx < feats.length; fIdx++) {
    const f = feats[fIdx];
    if (!fwd(f.x, f.y, fp)) continue;
    const fx = fp.fx - minX;
    const fy = fp.fy - minY;
    const tx = Math.floor(fx);
    const ty = Math.floor(fy);
    if (tx < 1 || ty < 1 || tx >= rw - 1 || ty >= rh - 1) continue;

    let foundIdx = -1;
    let bestD = 1e9;
    const matches: number[] = [];

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = tx + dx;
        const ny = ty + dy;
        const ni = ny * rw + nx;
        if (mask[ni] && dst[ni] !== 0 && sameFamily(dst[ni], f.col)) {
          matches.push(ni);
          const d = Math.hypot(nx + 0.5 - fx, ny + 0.5 - fy);
          if (d < bestD) {
            bestD = d;
            foundIdx = ni;
          }
        }
      }
    }

    if (foundIdx !== -1) {
      // Collapse duplicate 2px blot back to the single closest pixel
      for (let k = 0; k < matches.length; k++) {
        const ni = matches[k];
        if (ni === foundIdx || protectedPts.has(ni) || protectedLineIdx.has(ni)) {
          continue;
        }
        const nx = ni % rw;
        const ny = (ni - nx) / rw;
        if (nx < 1 || ny < 1 || nx >= rw - 1 || ny >= rh - 1) continue;
        let bgCnt = 0;
        if (sameFamily(dst[ni - rw], f.bg)) bgCnt++;
        if (sameFamily(dst[ni + rw], f.bg)) bgCnt++;
        if (sameFamily(dst[ni - 1], f.bg)) bgCnt++;
        if (sameFamily(dst[ni + 1], f.bg)) bgCnt++;
        if (bgCnt >= 2) dst[ni] = f.bg;
      }
      protectedPts.add(foundIdx);
      continue;
    }

    // Restore missing point strictly onto a matching opaque background cell
    let bestCand = -1;
    let bestCandD = 0.95 + 1e-6;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = tx + dx;
        const ny = ty + dy;
        const ni = ny * rw + nx;
        if (!mask[ni] || protectedPts.has(ni) || closedOutlineIdx.has(ni)) {
          continue;
        }
        if (dst[ni] === 0 || !sameFamily(dst[ni], f.bg)) continue;
        const d = Math.hypot(nx + 0.5 - fx, ny + 0.5 - fy);
        if (d < bestCandD) {
          bestCandD = d;
          bestCand = ni;
        }
      }
    }
    if (bestCand !== -1) {
      dst[bestCand] = f.col;
      protectedPts.add(bestCand);
    }
  }

  // Prune accidental stray 1px specks (bright or dark) that are surrounded
  // 4/4 by a single uniform opaque family and have no matching source pixel
  // in their 3x3 inverse neighborhood.
  const invPt: CrispPoint = { fx: 0, fy: 0 };
  for (let ry = 1; ry < rh - 1; ry++) {
    const row = ry * rw;
    for (let rx = 1; rx < rw - 1; rx++) {
      const i = row + rx;
      if (!mask[i] || protectedPts.has(i) || protectedLineIdx.has(i)) continue;
      const c = dst[i];
      if (c === 0) continue;

      let same8 = 0;
      for (let dy = -1; dy <= 1 && same8 === 0; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (sameFamily(dst[(ry + dy) * rw + (rx + dx)], c)) {
            same8++;
            break;
          }
        }
      }
      if (same8 > 0) continue;

      const n = dst[i - rw];
      const s = dst[i + rw];
      const e = dst[i + 1];
      const w = dst[i - 1];
      if (n === 0 || s === 0 || e === 0 || w === 0) continue;
      if (!sameFamily(n, s) || !sameFamily(n, e) || !sameFamily(n, w)) continue;
      if (sameFamily(c, n)) continue;

      if (!inverseMap(minX + rx + 0.5, minY + ry + 0.5, invPt)) continue;
      const sx0 = Math.floor(invPt.fx);
      const sy0 = Math.floor(invPt.fy);
      let hasSrcMatch = false;
      for (let dy = -1; dy <= 1 && !hasSrcMatch; dy++) {
        const sy = sy0 + dy;
        if (sy < 0 || sy >= sh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const sx = sx0 + dx;
          if (sx < 0 || sx >= sw) continue;
          if (sameFamily(src[sy * sw + sx], c)) {
            hasSrcMatch = true;
            break;
          }
        }
      }
      if (!hasSrcMatch) {
        dst[i] = n;
      }
    }
  }
}
