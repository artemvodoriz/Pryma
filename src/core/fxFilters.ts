import { packRgba, type LayerFxItem } from "./types";

export interface FxPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const ZERO_FX_PADDING: FxPadding = { top: 0, right: 0, bottom: 0, left: 0 };
export const MAX_FX_PADDING = 192;

/**
 * Computes the extra transparent padding required around a node buffer so
 * enabled blur (and future outer style) effects never clip at edges.
 */
export function computeFxPadding(fx?: LayerFxItem[] | null): FxPadding {
  if (!fx || fx.length === 0) return ZERO_FX_PADDING;
  let fTop = 0;
  let fRight = 0;
  let fBottom = 0;
  let fLeft = 0;
  let sTop = 0;
  let sRight = 0;
  let sBottom = 0;
  let sLeft = 0;

  for (const item of fx) {
    if (!item.enabled) continue;
    if (item.kind === "gaussian-blur") {
      const p = Math.min(MAX_FX_PADDING, Math.ceil(Math.max(0, item.params.radius) * 3));
      fTop += p;
      fRight += p;
      fBottom += p;
      fLeft += p;
    } else if (item.kind === "motion-blur") {
      const dist = Math.max(0, item.params.distance);
      const rad = (item.params.angleDeg * Math.PI) / 180;
      const px = Math.min(MAX_FX_PADDING, Math.ceil(Math.abs(Math.cos(rad)) * dist * 0.5) + 1);
      const py = Math.min(MAX_FX_PADDING, Math.ceil(Math.abs(Math.sin(rad)) * dist * 0.5) + 1);
      fLeft += px;
      fRight += px;
      fTop += py;
      fBottom += py;
    } else if (item.kind === "outline") {
      const sz = Math.max(0, Math.ceil(item.params.size));
      if (item.params.position === "outside") {
        sTop = Math.max(sTop, sz);
        sRight = Math.max(sRight, sz);
        sBottom = Math.max(sBottom, sz);
        sLeft = Math.max(sLeft, sz);
      }
    } else if (item.kind === "shadow-glow" && item.params.mode === "outer") {
      const blurPad =
        Math.ceil(Math.max(0, item.params.blur) * 3) +
        Math.max(0, Math.ceil(item.params.spread));
      const ox = Math.round(item.params.offsetX);
      const oy = Math.round(item.params.offsetY);
      sLeft = Math.max(sLeft, Math.max(0, blurPad - ox));
      sRight = Math.max(sRight, Math.max(0, blurPad + ox));
      sTop = Math.max(sTop, Math.max(0, blurPad - oy));
      sBottom = Math.max(sBottom, Math.max(0, blurPad + oy));
    }
  }

  return {
    top: Math.min(MAX_FX_PADDING, fTop + sTop),
    right: Math.min(MAX_FX_PADDING, fRight + sRight),
    bottom: Math.min(MAX_FX_PADDING, fBottom + sBottom),
    left: Math.min(MAX_FX_PADDING, fLeft + sLeft),
  };
}

export function hasFxPadding(pad: FxPadding): boolean {
  return pad.top > 0 || pad.right > 0 || pad.bottom > 0 || pad.left > 0;
}

/**
 * Returns true if the node has at least one enabled filter entry.
 */
export function hasEnabledFilters(fx?: LayerFxItem[] | null): boolean {
  if (!fx || fx.length === 0) return false;
  return fx.some((item) => item.enabled && item.category === "filter");
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Separable premultiplied-alpha Gaussian blur using 3-pass box blur
 * approximation for large radii (O(W*H) regardless of radius) and an exact
 * 1D Gaussian kernel for small radii.
 */
export function applyGaussianBlur(
  buf: Uint32Array,
  width: number,
  height: number,
  radius: number
): void {
  const sigma = Math.max(0, Math.min(64, radius));
  if (sigma < 0.1 || width <= 0 || height <= 0) return;

  const total = width * height;
  const rA = new Float32Array(total);
  const gA = new Float32Array(total);
  const bA = new Float32Array(total);
  const aA = new Float32Array(total);

  // Premultiply alpha to avoid dark halos around transparent sprites
  for (let i = 0; i < total; i++) {
    const px = buf[i];
    if (px === 0) continue;
    const a = ((px >>> 24) & 0xff) / 255;
    rA[i] = (px & 0xff) * a;
    gA[i] = ((px >>> 8) & 0xff) * a;
    bA[i] = ((px >>> 16) & 0xff) * a;
    aA[i] = a;
  }

  const tmpR = new Float32Array(total);
  const tmpG = new Float32Array(total);
  const tmpB = new Float32Array(total);
  const tmpA = new Float32Array(total);

  if (sigma <= 1.25) {
    // Exact 1D Gaussian kernel for crisp sub-pixel/1px blurs
    const half = Math.max(1, Math.ceil(sigma * 3));
    const kLen = half * 2 + 1;
    const kernel = new Float32Array(kLen);
    const inv2s2 = 1 / (2 * sigma * sigma);
    let sum = 0;
    for (let k = -half; k <= half; k++) {
      const w = Math.exp(-k * k * inv2s2);
      kernel[k + half] = w;
      sum += w;
    }
    for (let k = 0; k < kLen; k++) kernel[k] /= sum;

    // Horizontal pass
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        let sr = 0, sg = 0, sb = 0, sa = 0;
        for (let k = -half; k <= half; k++) {
          const sx = x + k;
          if (sx < 0 || sx >= width) continue;
          const idx = row + sx;
          const w = kernel[k + half];
          sr += rA[idx] * w;
          sg += gA[idx] * w;
          sb += bA[idx] * w;
          sa += aA[idx] * w;
        }
        const outIdx = row + x;
        tmpR[outIdx] = sr;
        tmpG[outIdx] = sg;
        tmpB[outIdx] = sb;
        tmpA[outIdx] = sa;
      }
    }

    // Vertical pass
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        let sr = 0, sg = 0, sb = 0, sa = 0;
        for (let k = -half; k <= half; k++) {
          const sy = y + k;
          if (sy < 0 || sy >= height) continue;
          const idx = sy * width + x;
          const w = kernel[k + half];
          sr += tmpR[idx] * w;
          sg += tmpG[idx] * w;
          sb += tmpB[idx] * w;
          sa += tmpA[idx] * w;
        }
        const outIdx = y * width + x;
        rA[outIdx] = sr;
        gA[outIdx] = sg;
        bA[outIdx] = sb;
        aA[outIdx] = sa;
      }
    }
  } else {
    // 3-pass sliding-window box blur approximating Gaussian in O(W * H)
    const boxes = computeBoxSizesForGauss(sigma, 3);
    for (let p = 0; p < 3; p++) {
      const boxR = (boxes[p] - 1) >> 1;
      if (boxR <= 0) continue;
      boxBlurH(rA, gA, bA, aA, tmpR, tmpG, tmpB, tmpA, width, height, boxR);
      boxBlurV(tmpR, tmpG, tmpB, tmpA, rA, gA, bA, aA, width, height, boxR);
    }
  }

  // Un-premultiply alpha back to packed ABGR
  for (let i = 0; i < total; i++) {
    const a = aA[i];
    if (a <= 1 / 510) {
      buf[i] = 0;
      continue;
    }
    const invA = 1 / a;
    buf[i] = packRgba(
      clampByte(rA[i] * invA),
      clampByte(gA[i] * invA),
      clampByte(bA[i] * invA),
      clampByte(a * 255)
    );
  }
}

function computeBoxSizesForGauss(sigma: number, n: number): number[] {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const mIdeal =
    (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  const sizes: number[] = [];
  for (let i = 0; i < n; i++) {
    sizes.push(i < m ? wl : wu);
  }
  return sizes;
}

function boxBlurH(
  srcR: Float32Array,
  srcG: Float32Array,
  srcB: Float32Array,
  srcA: Float32Array,
  dstR: Float32Array,
  dstG: Float32Array,
  dstB: Float32Array,
  dstA: Float32Array,
  w: number,
  h: number,
  r: number
): void {
  const inv = 1 / (r * 2 + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sumR = 0, sumG = 0, sumB = 0, sumA = 0;
    for (let x = -r; x <= r; x++) {
      if (x >= 0 && x < w) {
        const idx = row + x;
        sumR += srcR[idx];
        sumG += srcG[idx];
        sumB += srcB[idx];
        sumA += srcA[idx];
      }
    }
    for (let x = 0; x < w; x++) {
      const outIdx = row + x;
      dstR[outIdx] = sumR * inv;
      dstG[outIdx] = sumG * inv;
      dstB[outIdx] = sumB * inv;
      dstA[outIdx] = sumA * inv;

      const rem = x - r;
      if (rem >= 0 && rem < w) {
        const idx = row + rem;
        sumR -= srcR[idx];
        sumG -= srcG[idx];
        sumB -= srcB[idx];
        sumA -= srcA[idx];
      }
      const add = x + r + 1;
      if (add >= 0 && add < w) {
        const idx = row + add;
        sumR += srcR[idx];
        sumG += srcG[idx];
        sumB += srcB[idx];
        sumA += srcA[idx];
      }
    }
  }
}

function boxBlurV(
  srcR: Float32Array,
  srcG: Float32Array,
  srcB: Float32Array,
  srcA: Float32Array,
  dstR: Float32Array,
  dstG: Float32Array,
  dstB: Float32Array,
  dstA: Float32Array,
  w: number,
  h: number,
  r: number
): void {
  const inv = 1 / (r * 2 + 1);
  for (let x = 0; x < w; x++) {
    let sumR = 0, sumG = 0, sumB = 0, sumA = 0;
    for (let y = -r; y <= r; y++) {
      if (y >= 0 && y < h) {
        const idx = y * w + x;
        sumR += srcR[idx];
        sumG += srcG[idx];
        sumB += srcB[idx];
        sumA += srcA[idx];
      }
    }
    for (let y = 0; y < h; y++) {
      const outIdx = y * w + x;
      dstR[outIdx] = sumR * inv;
      dstG[outIdx] = sumG * inv;
      dstB[outIdx] = sumB * inv;
      dstA[outIdx] = sumA * inv;

      const rem = y - r;
      if (rem >= 0 && rem < h) {
        const idx = rem * w + x;
        sumR -= srcR[idx];
        sumG -= srcG[idx];
        sumB -= srcB[idx];
        sumA -= srcA[idx];
      }
      const add = y + r + 1;
      if (add >= 0 && add < h) {
        const idx = add * w + x;
        sumR += srcR[idx];
        sumG += srcG[idx];
        sumB += srcB[idx];
        sumA += srcA[idx];
      }
    }
  }
}

/**
 * Applies symmetric directional Motion Blur in premultiplied alpha space.
 */
export function applyMotionBlur(
  buf: Uint32Array,
  width: number,
  height: number,
  angleDeg: number,
  distance: number
): void {
  const dist = Math.max(0, Math.min(64, Math.round(distance)));
  if (dist <= 0 || width <= 0 || height <= 0) return;

  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const samples = Math.max(3, dist * 2 + 1);
  const half = (samples - 1) * 0.5;
  const inv = 1 / samples;

  const src = new Uint32Array(buf);

  for (let y = 0; y < height; y++) {
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let s = 0; s < samples; s++) {
        const off = (s - half) * (dist / samples);
        const sx = Math.round(x + dx * off);
        const sy = Math.round(y + dy * off);
        if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
        const px = src[sy * width + sx];
        if (px === 0) continue;
        const a = ((px >>> 24) & 0xff) / 255;
        sr += (px & 0xff) * a;
        sg += ((px >>> 8) & 0xff) * a;
        sb += ((px >>> 16) & 0xff) * a;
        sa += a;
      }
      sa *= inv;
      if (sa <= 1 / 510) {
        buf[dstRow + x] = 0;
      } else {
        const invA = inv / sa;
        buf[dstRow + x] = packRgba(
          clampByte(sr * invA),
          clampByte(sg * invA),
          clampByte(sb * invA),
          clampByte(sa * 255)
        );
      }
    }
  }
}

function hashNoise(x: number, y: number, seed: number, ch: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041 + ch * 2246822519) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  h = h ^ (h >>> 16);
  return ((h >>> 0) / 0xffffffff) * 2 - 1;
}

/**
 * Adds deterministic per-pixel noise to opaque/semi-transparent pixels.
 */
export function applyAddNoise(
  buf: Uint32Array,
  width: number,
  height: number,
  amount: number,
  monochrome: boolean,
  seed: number
): void {
  const amp = (Math.max(0, Math.min(100, amount)) / 100) * 128;
  if (amp <= 0 || width <= 0 || height <= 0) return;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const px = buf[idx];
      if (px === 0) continue;
      const r = px & 0xff;
      const g = (px >>> 8) & 0xff;
      const b = (px >>> 16) & 0xff;
      const a = (px >>> 24) & 0xff;
      if (monochrome) {
        const n = hashNoise(x, y, seed, 0) * amp;
        buf[idx] = packRgba(clampByte(r + n), clampByte(g + n), clampByte(b + n), a);
      } else {
        buf[idx] = packRgba(
          clampByte(r + hashNoise(x, y, seed, 0) * amp),
          clampByte(g + hashNoise(x, y, seed, 1) * amp),
          clampByte(b + hashNoise(x, y, seed, 2) * amp),
          a
        );
      }
    }
  }
}

/**
 * Quantizes RGB channels into discrete tonal steps.
 */
export function applyPosterize(buf: Uint32Array, levels: number): void {
  const n = Math.max(2, Math.min(16, Math.round(levels)));
  const scale = n - 1;
  for (let i = 0; i < buf.length; i++) {
    const px = buf[i];
    if (px === 0) continue;
    const r = Math.round(((px & 0xff) / 255) * scale) * (255 / scale);
    const g = Math.round((((px >>> 8) & 0xff) / 255) * scale) * (255 / scale);
    const b = Math.round((((px >>> 16) & 0xff) / 255) * scale) * (255 / scale);
    buf[i] = ((px & 0xff000000) | (clampByte(b) << 16) | (clampByte(g) << 8) | clampByte(r)) >>> 0;
  }
}

/**
 * Pixelates a buffer into uniform blocks using premultiplied-alpha averaging.
 */
export function applyMosaic(
  buf: Uint32Array,
  width: number,
  height: number,
  blockSize: number
): void {
  const bs = Math.max(2, Math.min(32, Math.round(blockSize)));
  if (width <= 0 || height <= 0) return;

  for (let by = 0; by < height; by += bs) {
    const ey = Math.min(height, by + bs);
    for (let bx = 0; bx < width; bx += bs) {
      const ex = Math.min(width, bx + bs);
      let sr = 0, sg = 0, sb = 0, sa = 0;
      let count = 0;
      for (let y = by; y < ey; y++) {
        const row = y * width;
        for (let x = bx; x < ex; x++) {
          count++;
          const px = buf[row + x];
          if (px === 0) continue;
          const a = ((px >>> 24) & 0xff) / 255;
          sr += (px & 0xff) * a;
          sg += ((px >>> 8) & 0xff) * a;
          sb += ((px >>> 16) & 0xff) * a;
          sa += a;
        }
      }
      const avgA = sa / Math.max(1, count);
      const packed =
        avgA <= 1 / 510
          ? 0
          : packRgba(
              clampByte(sr / sa),
              clampByte(sg / sa),
              clampByte(sb / sa),
              clampByte(avgA * 255)
            );
      for (let y = by; y < ey; y++) {
        const row = y * width;
        for (let x = bx; x < ex; x++) {
          buf[row + x] = packed;
        }
      }
    }
  }
}

/**
 * Applies a single filter FX item in place to a pixel buffer.
 */
export function applyFilterItem(
  buf: Uint32Array,
  width: number,
  height: number,
  item: LayerFxItem
): void {
  if (!item.enabled || item.category !== "filter") return;
  switch (item.kind) {
    case "gaussian-blur":
      applyGaussianBlur(buf, width, height, item.params.radius);
      break;
    case "motion-blur":
      applyMotionBlur(buf, width, height, item.params.angleDeg, item.params.distance);
      break;
    case "add-noise":
      applyAddNoise(buf, width, height, item.params.amount, item.params.monochrome, item.params.seed);
      break;
    case "posterize":
      applyPosterize(buf, item.params.levels);
      break;
    case "mosaic":
      applyMosaic(buf, width, height, item.params.blockSize);
      break;
  }
}

/**
 * Applies all enabled filter items in stack order to `buf`.
 */
export function applyNodeFilters(
  buf: Uint32Array,
  width: number,
  height: number,
  fx?: LayerFxItem[] | null
): void {
  if (!fx || fx.length === 0) return;
  for (const item of fx) {
    if (item.enabled && item.category === "filter") {
      applyFilterItem(buf, width, height, item);
    }
  }
}
