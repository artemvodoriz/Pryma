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
export function scale2x(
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
