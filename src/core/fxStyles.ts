import { oklchToRgb, rgbToOklab, rgbToOklch, type OklabColor } from "./colorMath";
import {
  packRgba,
  type BlendMode,
  type LayerFxItem,
  type OutlineAdaptPalette,
  type OutlineCornerMode,
  type OutlineStyle,
  type OverlayStyle,
  type PackedColor,
  type ShadowGlowStyle,
} from "./types";

/**
 * Alpha threshold (<= ~1% of 255) for faint helper pixels filled directly by
 * outside outlines instead of spawning an extra halo ring around them.
 */
const FAINT_ALPHA_FILL_MAX = 3;

const DEFAULT_ADAPT_COLORS = 4;
const DEFAULT_ADAPT_GROUP = 60;
const DEFAULT_ADAPT_LIGHTNESS = -55;
const DEFAULT_ADAPT_CHROMA = 15;
const DEFAULT_LIGHT_ANGLE = 225;
const DEFAULT_LIGHT_COLOR = packRgba(255, 230, 168, 255);
const DEFAULT_LIGHT_STRENGTH = 60;
/** Lightness weight in OKLab tone clustering so hue/material dominates over shading steps. */
const ADAPT_LIGHTNESS_WEIGHT = 0.2;
const ADAPT_MAX_MERGE_DIST = 0.16;
const ADAPT_MAX_EXACT_COLORS = 192;
const FIXED_PALETTE_LIGHTNESS_WEIGHT = 0.35;

type FixedPaletteId = Exclude<OutlineAdaptPalette, "auto">;
interface FixedPaletteSpec {
  hues: number;
  tiers: ReadonlyArray<{ l: number; c: number }>;
  neutrals: ReadonlyArray<number>;
  explicit?: ReadonlyArray<{ l: number; c: number; h: number }>;
}

const FIXED_PALETTE_SPECS: Record<FixedPaletteId, FixedPaletteSpec> = {
  p2: {
    hues: 0,
    tiers: [],
    neutrals: [],
    explicit: [
      { l: 64, c: 0.09, h: 45 },  // Warm
      { l: 40, c: 0.09, h: 245 }, // Cool
    ],
  },
  p4: {
    hues: 0,
    tiers: [],
    neutrals: [],
    explicit: [
      { l: 62, c: 0.1, h: 42 },  // Warm (skin, red, orange, gold)
      { l: 54, c: 0.1, h: 155 }, // Green / Teal
      { l: 46, c: 0.1, h: 255 }, // Cool (blue, armor, violet)
      { l: 32, c: 0, h: 0 },     // Neutral dark / gray
    ],
  },
  p12: {
    hues: 10,
    tiers: [{ l: 64, c: 0.1 }],
    neutrals: [30, 76],
  },
  p24: {
    hues: 11,
    tiers: [
      { l: 44, c: 0.11 },
      { l: 72, c: 0.1 },
    ],
    neutrals: [28, 74],
  },
  p32: {
    hues: 14,
    tiers: [
      { l: 44, c: 0.11 },
      { l: 72, c: 0.1 },
    ],
    neutrals: [18, 40, 62, 84],
  },
};

const fixedPaletteCache = new Map<FixedPaletteId, OklabColor[]>();

/**
 * Returns a deterministic, perceptually uniform OKLab reference palette of
 * exactly 2, 4, 12, 24, or 32 colors for cross-animation/cross-file stability.
 */
function getFixedAdaptivePalette(id: FixedPaletteId): OklabColor[] {
  const cached = fixedPaletteCache.get(id);
  if (cached) return cached;

  const spec = FIXED_PALETTE_SPECS[id];
  const entries: OklabColor[] = [];
  if (spec.explicit) {
    for (let i = 0; i < spec.explicit.length; i++) {
      const e = spec.explicit[i];
      const rgb = oklchToRgb(e.l, e.c, e.h);
      entries.push(rgbToOklab(clampByte(rgb.r), clampByte(rgb.g), clampByte(rgb.b)));
    }
  } else {
    const hueStep = 360 / spec.hues;
    for (let hi = 0; hi < spec.hues; hi++) {
      const h = (hi * hueStep + 20) % 360;
      for (let ti = 0; ti < spec.tiers.length; ti++) {
        const tier = spec.tiers[ti];
        const rgb = oklchToRgb(tier.l, tier.c, h);
        entries.push(rgbToOklab(clampByte(rgb.r), clampByte(rgb.g), clampByte(rgb.b)));
      }
    }
    for (let ni = 0; ni < spec.neutrals.length; ni++) {
      const rgb = oklchToRgb(spec.neutrals[ni], 0, 0);
      entries.push(rgbToOklab(clampByte(rgb.r), clampByte(rgb.g), clampByte(rgb.b)));
    }
  }

  fixedPaletteCache.set(id, entries);
  return entries;
}

function labToOutlineRgb(
  lab: OklabColor,
  pivotL: number,
  contrastFactor: number,
  adaptLightness: number,
  adaptHueShift: number,
  adaptChroma: number
): [number, number, number] {
  const baseL = Math.max(0, Math.min(100, lab.L * 100));
  const contrastedL = Math.max(0, Math.min(100, pivotL + (baseL - pivotL) * contrastFactor));
  const baseC = Math.max(0, Math.min(0.4, Math.hypot(lab.a, lab.b)));
  const baseH = baseC > 1e-4 ? (Math.atan2(lab.b, lab.a) * (180 / Math.PI) + 360) % 360 : 0;
  const targetL =
    adaptLightness < 0
      ? contrastedL * (1 + adaptLightness / 100)
      : contrastedL + (100 - contrastedL) * (adaptLightness / 100);
  const targetH = ((baseH + adaptHueShift) % 360 + 360) % 360;
  const targetC = Math.max(0, baseC * (1 + adaptChroma / 100));
  const out = oklchToRgb(targetL, targetC, targetH);
  return [clampByte(out.r), clampByte(out.g), clampByte(out.b)];
}

/**
 * Builds the deterministic outline color centroids for a fixed shared palette
 * using a constant `pivotL = 50` so colors never drift across animations or files.
 */
function buildFixedPaletteCentroids(
  id: FixedPaletteId,
  adaptLightness: number,
  adaptContrast: number,
  adaptHueShift: number,
  adaptChroma: number
): Array<{ lab: OklabColor; rgb: [number, number, number] }> {
  const labs = getFixedAdaptivePalette(id);
  const contrastFactor =
    adaptContrast >= 0
      ? 1 + (adaptContrast / 100) * 1.5
      : Math.max(0, 1 + adaptContrast / 100);
  const centroids = new Array<{ lab: OklabColor; rgb: [number, number, number] }>(labs.length);
  for (let i = 0; i < labs.length; i++) {
    centroids[i] = {
      lab: labs[i],
      rgb: labToOutlineRgb(labs[i], 50, contrastFactor, adaptLightness, adaptHueShift, adaptChroma),
    };
  }
  return centroids;
}

function outlineNeedsBasePixels(params: OutlineStyle): boolean {
  return params.colorMode === "adaptive" || Boolean(params.lightEnabled);
}

export type BlendRgbFn = (
  dr: number,
  dg: number,
  db: number,
  sr: number,
  sg: number,
  sb: number,
  mode: BlendMode
) => [number, number, number];

export type SampleGradientFn = (
  stops: Array<{ position: number; color: PackedColor }>,
  t: number
) => PackedColor;

/**
 * Returns true if the node has at least one enabled style FX entry.
 */
export function hasEnabledStyles(fx?: LayerFxItem[] | null): boolean {
  if (!fx || fx.length === 0) return false;
  return fx.some((item) => item.enabled && item.category === "style");
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Porter-Duff source-over composite of a single blended pixel onto a destination pixel.
 */
function compositeSourceOver(
  dst: PackedColor,
  sr: number,
  sg: number,
  sb: number,
  sa: number,
  mode: BlendMode,
  blendRgb: BlendRgbFn
): PackedColor {
  if (sa <= 0) return dst;
  if (dst === 0) {
    return packRgba(sr, sg, sb, clampByte(sa * 255));
  }
  const dr = dst & 0xff;
  const dg = (dst >>> 8) & 0xff;
  const db = (dst >>> 16) & 0xff;
  const da = ((dst >>> 24) & 0xff) / 255;

  const [br, bg, bb] =
    mode === "normal" || mode === "pass-through"
      ? [sr, sg, sb]
      : blendRgb(dr, dg, db, sr, sg, sb, mode);

  const invSa = 1 - sa;
  const outA = sa + da * invSa;
  if (outA <= 0) return 0;

  const mixR = (1 - da) * sr + da * br;
  const mixG = (1 - da) * sg + da * bg;
  const mixB = (1 - da) * sb + da * bb;

  const outR = (mixR * sa + dr * da * invSa) / outA;
  const outG = (mixG * sa + dg * da * invSa) / outA;
  const outB = (mixB * sa + db * da * invSa) / outA;
  return packRgba(clampByte(outR), clampByte(outG), clampByte(outB), clampByte(outA * 255));
}

function isMaskMatchAt(
  srcAlpha: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  matchOpaque: boolean,
  alphaThreshold: number
): boolean {
  if (x < 0 || y < 0 || x >= w || y >= h) return !matchOpaque;
  return (srcAlpha[y * w + x] > alphaThreshold) === matchOpaque;
}

/**
 * Returns true if candidate pixel `(x, y)` sits diagonally outside a true 90°
 * corner oriented toward `(sx, sy)` (solid arms at least 2px long and open
 * outside flanks so 1-1-1 diagonals, curves, and 1px tips stay rounded).
 */
function isSmart90Corner(
  srcAlpha: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  sx: number,
  sy: number,
  matchOpaque: boolean,
  alphaThreshold: number
): boolean {
  // Anchor pixel and its two perpendicular arms must match the silhouette side.
  if (
    !isMaskMatchAt(srcAlpha, w, h, x + sx, y + sy, matchOpaque, alphaThreshold) ||
    !isMaskMatchAt(srcAlpha, w, h, x + 2 * sx, y + sy, matchOpaque, alphaThreshold) ||
    !isMaskMatchAt(srcAlpha, w, h, x + sx, y + 2 * sy, matchOpaque, alphaThreshold)
  ) {
    return false;
  }
  // Both outside flanks must stay open so circular/curved steps are not filled.
  return (
    !isMaskMatchAt(srcAlpha, w, h, x + sx, y, matchOpaque, alphaThreshold) &&
    !isMaskMatchAt(srcAlpha, w, h, x + 2 * sx, y, matchOpaque, alphaThreshold) &&
    !isMaskMatchAt(srcAlpha, w, h, x, y + sy, matchOpaque, alphaThreshold) &&
    !isMaskMatchAt(srcAlpha, w, h, x, y + 2 * sy, matchOpaque, alphaThreshold)
  );
}

/**
 * Computes minimum distance to a matching pixel (alpha > threshold == matchOpaque)
 * within `maxRadius`, supporting `round` (4-way for 1px, Euclidean for >1px),
 * `sharp` (8-way / Chebyshev), and `smart` (Euclidean + sharp 90° corners).
 * When `nearestIdxOut` is provided, records the index of the closest matching
 * pixel in the same pass for Sel-Out color sampling and highlight checks.
 */
function computeMinDistanceMask(
  srcAlpha: Uint8Array,
  w: number,
  h: number,
  matchOpaque: boolean,
  maxRadius: number,
  corners: OutlineCornerMode = "round",
  alphaThreshold = 0,
  nearestIdxOut?: Int32Array | null
): Float32Array {
  const dist = new Float32Array(w * h);
  const inf = maxRadius + 2;
  const rCeil = Math.ceil(maxRadius);

  const useFast1 = maxRadius === 1;
  const useChebyshev = corners === "sharp";

  if (nearestIdxOut) {
    nearestIdxOut.fill(-1);
  }

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      const isOpaque = srcAlpha[idx] > alphaThreshold;
      if (isOpaque === matchOpaque) {
        dist[idx] = 0;
        if (nearestIdxOut) nearestIdxOut[idx] = idx;
        continue;
      }

      if (useFast1) {
        let bestIdx = -1;
        if (x > 0 && (srcAlpha[idx - 1] > alphaThreshold) === matchOpaque) bestIdx = idx - 1;
        else if (x + 1 < w && (srcAlpha[idx + 1] > alphaThreshold) === matchOpaque) bestIdx = idx + 1;
        else if (y > 0 && (srcAlpha[idx - w] > alphaThreshold) === matchOpaque) bestIdx = idx - w;
        else if (y + 1 < h && (srcAlpha[idx + w] > alphaThreshold) === matchOpaque) bestIdx = idx + w;

        let hit = bestIdx !== -1 || (!matchOpaque && (x === 0 || y === 0 || x === w - 1 || y === h - 1));

        if (!hit && useChebyshev) {
          if (x > 0 && y > 0 && (srcAlpha[idx - w - 1] > alphaThreshold) === matchOpaque) bestIdx = idx - w - 1;
          else if (x + 1 < w && y > 0 && (srcAlpha[idx - w + 1] > alphaThreshold) === matchOpaque) bestIdx = idx - w + 1;
          else if (x > 0 && y + 1 < h && (srcAlpha[idx + w - 1] > alphaThreshold) === matchOpaque) bestIdx = idx + w - 1;
          else if (x + 1 < w && y + 1 < h && (srcAlpha[idx + w + 1] > alphaThreshold) === matchOpaque) bestIdx = idx + w + 1;
          hit = bestIdx !== -1;
        } else if (!hit && corners === "smart") {
          const dirs: ReadonlyArray<[number, number]> = [
            [1, 1],
            [-1, 1],
            [1, -1],
            [-1, -1],
          ];
          for (let di = 0; di < 4; di++) {
            const sx = dirs[di][0];
            const sy = dirs[di][1];
            if (isSmart90Corner(srcAlpha, w, h, x, y, sx, sy, matchOpaque, alphaThreshold)) {
              bestIdx = (y + sy) * w + (x + sx);
              hit = true;
              break;
            }
          }
        }
        dist[idx] = hit ? 1 : inf;
        if (nearestIdxOut && bestIdx !== -1) nearestIdxOut[idx] = bestIdx;
        continue;
      }

      if (useChebyshev) {
        let best = inf;
        let bestIdx = -1;
        if (!matchOpaque) {
          const edgeDist = Math.min(x + 1, y + 1, w - x, h - y);
          if (edgeDist <= rCeil) best = Math.min(best, edgeDist);
        }
        const y0 = Math.max(0, y - rCeil);
        const y1 = Math.min(h - 1, y + rCeil);
        const x0 = Math.max(0, x - rCeil);
        const x1 = Math.min(w - 1, x + rCeil);

        for (let sy = y0; sy <= y1; sy++) {
          const dy = Math.abs(sy - y);
          if (dy >= best) continue;
          const sRow = sy * w;
          for (let sx = x0; sx <= x1; sx++) {
            if ((srcAlpha[sRow + sx] > alphaThreshold) !== matchOpaque) continue;
            const d = Math.max(Math.abs(sx - x), dy);
            if (d < best) {
              best = d;
              bestIdx = sRow + sx;
            }
          }
        }
        dist[idx] = best;
        if (nearestIdxOut && bestIdx !== -1) nearestIdxOut[idx] = bestIdx;
        continue;
      }

      let bestSq = inf * inf;
      let bestIdx = -1;
      if (!matchOpaque) {
        const edgeDist = Math.min(x + 1, y + 1, w - x, h - y);
        if (edgeDist <= rCeil) bestSq = Math.min(bestSq, edgeDist * edgeDist);
      }

      const y0 = Math.max(0, y - rCeil);
      const y1 = Math.min(h - 1, y + rCeil);
      const x0 = Math.max(0, x - rCeil);
      const x1 = Math.min(w - 1, x + rCeil);

      for (let sy = y0; sy <= y1; sy++) {
        const dy = sy - y;
        const dySq = dy * dy;
        if (dySq >= bestSq) continue;
        const sRow = sy * w;
        for (let sx = x0; sx <= x1; sx++) {
          if ((srcAlpha[sRow + sx] > alphaThreshold) !== matchOpaque) continue;
          const dx = sx - x;
          const dSq = dx * dx + dySq;
          if (dSq < bestSq) {
            bestSq = dSq;
            bestIdx = sRow + sx;
          }
        }
      }
      dist[idx] = Math.sqrt(bestSq);
      if (nearestIdxOut && bestIdx !== -1) nearestIdxOut[idx] = bestIdx;
    }
  }

  // Project Chebyshev distance into the outer quadrant of each true 90° corner.
  if (corners === "smart" && !useFast1) {
    const dirs: ReadonlyArray<[number, number]> = [
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ];
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const d0 = dist[row + x];
        // A convex outer corner pixel is diagonally adjacent (dist === √2).
        if (d0 < 1.35 || d0 > 1.5) continue;
        for (let di = 0; di < 4; di++) {
          const sx = dirs[di][0];
          const sy = dirs[di][1];
          if (!isSmart90Corner(srcAlpha, w, h, x, y, sx, sy, matchOpaque, alphaThreshold)) {
            continue;
          }
          const ax = x + sx;
          const ay = y + sy;
          const anchorIdx = ay * w + ax;
          for (let ky = 1; ky <= rCeil; ky++) {
            const py = ay - ky * sy;
            if (py < 0 || py >= h) break;
            const pRow = py * w;
            for (let kx = 1; kx <= rCeil; kx++) {
              const px = ax - kx * sx;
              if (px < 0 || px >= w) break;
              const pIdx = pRow + px;
              const cheb = kx > ky ? kx : ky;
              if (dist[pIdx] > 0 && cheb < dist[pIdx]) {
                dist[pIdx] = cheb;
                if (nearestIdxOut) nearestIdxOut[pIdx] = anchorIdx;
              }
            }
          }
        }
      }
    }
  }

  return dist;
}

/**
 * Computes a smoothed outward unit normal pointing away from the silhouette
 * (`matchOpaque = true` for outside outlines, `false` for inside outlines).
 */
function computeSmoothedNormal(
  srcAlpha: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  radius: number,
  matchOpaque: boolean,
  alphaThreshold: number
): [number, number] {
  const y0 = Math.max(0, y - radius);
  const y1 = Math.min(h - 1, y + radius);
  const x0 = Math.max(0, x - radius);
  const x1 = Math.min(w - 1, x + radius);
  const sign = matchOpaque ? 1 : -1;
  let nx = 0;
  let ny = 0;

  for (let sy = y0; sy <= y1; sy++) {
    const dy = y - sy;
    const sRow = sy * w;
    for (let sx = x0; sx <= x1; sx++) {
      if (sx === x && sy === y) continue;
      if ((srcAlpha[sRow + sx] > alphaThreshold) !== matchOpaque) continue;
      const dx = x - sx;
      const dSq = dx * dx + dy * dy;
      const weight = 1 / dSq;
      nx += dx * weight * sign;
      ny += dy * weight * sign;
    }
  }

  const len = Math.hypot(nx, ny);
  if (len <= 1e-5) return [0, 0];
  return [nx / len, ny / len];
}

function extractAlphaMask(buf: Uint32Array): Uint8Array {
  const alpha = new Uint8Array(buf.length);
  for (let i = 0; i < buf.length; i++) {
    alpha[i] = (buf[i] >>> 24) & 0xff;
  }
  return alpha;
}

function combineExteriorAndInterior(
  out: Uint32Array,
  exterior: Uint32Array,
  interior: Uint32Array,
  blendRgb: BlendRgbFn
): void {
  const total = out.length;
  for (let i = 0; i < total; i++) {
    const under = exterior[i];
    const over = interior[i];
    if (under === 0) {
      out[i] = over;
    } else if (over === 0) {
      out[i] = under;
    } else {
      out[i] = compositeSourceOver(
        under,
        over & 0xff,
        (over >>> 8) & 0xff,
        (over >>> 16) & 0xff,
        ((over >>> 24) & 0xff) / 255,
        "normal",
        blendRgb
      );
    }
  }
}

function toneDistance(x: OklabColor, y: OklabColor): number {
  const dL = (x.L - y.L) * ADAPT_LIGHTNESS_WEIGHT;
  const da = x.a - y.a;
  const db = x.b - y.b;
  return Math.sqrt(dL * dL + da * da + db * db);
}

function quantizeRgb24(rgb24: number): number {
  const r = rgb24 & 0xf8;
  const g = (rgb24 >>> 8) & 0xf8;
  const b = (rgb24 >>> 16) & 0xf8;
  return r | (g << 8) | (b << 16);
}

interface ToneCluster {
  count: number;
  sumL: number;
  sumA: number;
  sumB: number;
  lab: OklabColor;
  members: number[];
}

/**
 * Groups sampled outline-neighbor colors into a cohesive pixel-art palette
 * using tone-weighted OKLab agglomerative clustering (merging shading steps
 * of the same material into one shared OKLCH-shifted outline color).
 */
function buildAdaptivePaletteMap(
  colorCounts: Map<number, number>,
  maxColors: number,
  groupPct: number,
  adaptLightness: number,
  adaptContrast: number,
  adaptHueShift: number,
  adaptChroma: number
): {
  palette: Map<number, [number, number, number]>;
  centroids: Array<{ lab: OklabColor; rgb: [number, number, number] }>;
  quantized: boolean;
} {
  const quantized = colorCounts.size > ADAPT_MAX_EXACT_COLORS;
  const workingCounts = new Map<number, number>();
  if (quantized) {
    for (const [rgb24, cnt] of colorCounts) {
      const q = quantizeRgb24(rgb24);
      workingCounts.set(q, (workingCounts.get(q) ?? 0) + cnt);
    }
  } else {
    for (const [rgb24, cnt] of colorCounts) {
      workingCounts.set(rgb24, cnt);
    }
  }

  const clusters: ToneCluster[] = [];
  for (const [rgb24, count] of workingCounts) {
    const lab = rgbToOklab(rgb24 & 0xff, (rgb24 >>> 8) & 0xff, (rgb24 >>> 16) & 0xff);
    clusters.push({
      count,
      sumL: lab.L * count,
      sumA: lab.a * count,
      sumB: lab.b * count,
      lab,
      members: [rgb24],
    });
  }

  const cap = Math.max(1, Math.min(16, Math.round(maxColors)));
  const mergeThreshold = (Math.max(0, Math.min(100, groupPct)) / 100) * ADAPT_MAX_MERGE_DIST;

  while (clusters.length > 1) {
    let bestI = 0;
    let bestJ = 1;
    let bestDist = Infinity;

    for (let i = 0; i < clusters.length; i++) {
      const li = clusters[i].lab;
      for (let j = i + 1; j < clusters.length; j++) {
        const d = toneDistance(li, clusters[j].lab);
        if (d < bestDist) {
          bestDist = d;
          bestI = i;
          bestJ = j;
        }
      }
    }

    if (clusters.length <= cap && bestDist > mergeThreshold) {
      break;
    }

    const ci = clusters[bestI];
    const cj = clusters[bestJ];
    const nextCount = ci.count + cj.count;
    ci.count = nextCount;
    ci.sumL += cj.sumL;
    ci.sumA += cj.sumA;
    ci.sumB += cj.sumB;
    ci.lab = {
      L: ci.sumL / nextCount,
      a: ci.sumA / nextCount,
      b: ci.sumB / nextCount,
    };
    for (let m = 0; m < cj.members.length; m++) {
      ci.members.push(cj.members[m]);
    }
    clusters.splice(bestJ, 1);
  }

  let totalWeight = 0;
  let weightedL = 0;
  for (let i = 0; i < clusters.length; i++) {
    weightedL += clusters[i].lab.L * 100 * clusters[i].count;
    totalWeight += clusters[i].count;
  }
  const pivotL = totalWeight > 0 ? weightedL / totalWeight : 50;
  const contrastFactor =
    adaptContrast >= 0
      ? 1 + (adaptContrast / 100) * 1.5
      : Math.max(0, 1 + adaptContrast / 100);

  const palette = new Map<number, [number, number, number]>();
  const centroids: Array<{ lab: OklabColor; rgb: [number, number, number] }> = [];
  for (let i = 0; i < clusters.length; i++) {
    const cl = clusters[i];
    const baseL = Math.max(0, Math.min(100, cl.lab.L * 100));
    const contrastedL = Math.max(0, Math.min(100, pivotL + (baseL - pivotL) * contrastFactor));
    const baseC = Math.max(0, Math.min(0.4, Math.hypot(cl.lab.a, cl.lab.b)));
    const baseH =
      baseC > 1e-4 ? (Math.atan2(cl.lab.b, cl.lab.a) * (180 / Math.PI) + 360) % 360 : 0;
    const targetL =
      adaptLightness < 0
        ? contrastedL * (1 + adaptLightness / 100)
        : contrastedL + (100 - contrastedL) * (adaptLightness / 100);
    const targetH = ((baseH + adaptHueShift) % 360 + 360) % 360;
    const targetC = Math.max(0, baseC * (1 + adaptChroma / 100));
    const out = oklchToRgb(targetL, targetC, targetH);
    const rgb: [number, number, number] = [
      clampByte(out.r),
      clampByte(out.g),
      clampByte(out.b),
    ];
    centroids.push({ lab: cl.lab, rgb });
    for (let m = 0; m < cl.members.length; m++) {
      palette.set(cl.members[m], rgb);
    }
  }

  return { palette, centroids, quantized };
}

function renderOutlineInto(
  baseAlpha: Uint8Array,
  basePixels: Uint32Array,
  exterior: Uint32Array,
  interior: Uint32Array,
  w: number,
  h: number,
  params: OutlineStyle,
  blendRgb: BlendRgbFn,
  referenceColorCounts?: Map<number, number> | null
): void {
  const size = Math.max(1, Math.min(32, Math.round(params.size)));
  const opacity = Math.max(0, Math.min(1, params.opacity / 100));
  if (opacity <= 0 || w <= 0 || h <= 0) return;

  const baseR = params.color & 0xff;
  const baseG = (params.color >>> 8) & 0xff;
  const baseB = (params.color >>> 16) & 0xff;
  const crisp = params.pixelMode === "crisp";
  const corners: OutlineCornerMode = params.corners ?? "round";
  const blendMode = params.blendMode ?? "normal";
  const total = w * h;

  const isAdaptive = params.colorMode === "adaptive";
  const adaptPaletteMode: OutlineAdaptPalette = params.adaptPalette ?? "auto";
  const isFixedPalette = isAdaptive && adaptPaletteMode !== "auto";
  const adaptColors = params.adaptColors ?? DEFAULT_ADAPT_COLORS;
  const adaptGroup = params.adaptGroup ?? DEFAULT_ADAPT_GROUP;
  const adaptLightness = params.adaptLightness ?? DEFAULT_ADAPT_LIGHTNESS;
  const adaptContrast = Math.max(-100, Math.min(100, params.adaptContrast ?? 0));
  const adaptHueShift = params.adaptHueShift ?? 0;
  const adaptChroma = params.adaptChroma ?? DEFAULT_ADAPT_CHROMA;

  const lightEnabled = Boolean(params.lightEnabled);
  const lightRad = ((params.lightAngle ?? DEFAULT_LIGHT_ANGLE) * Math.PI) / 180;
  const lightX = Math.cos(lightRad);
  const lightY = Math.sin(lightRad);
  const lightColor = params.lightColor ?? DEFAULT_LIGHT_COLOR;
  const lightR = lightColor & 0xff;
  const lightG = (lightColor >>> 8) & 0xff;
  const lightB = (lightColor >>> 16) & 0xff;
  const lightStrength = Math.max(0, Math.min(100, params.lightStrength ?? DEFAULT_LIGHT_STRENGTH)) / 100;
  const litBreak = Math.max(0, Math.min(100, params.litBreak ?? 0));
  const litBreakCutoff = 1 - (litBreak / 100) * 1.4;
  const skipHighlights = Math.max(0, Math.min(100, params.skipHighlights ?? 0));
  const highlightThreshold = 100 - skipHighlights;
  const normalRadius = Math.max(2, Math.min(4, size + 1));

  const isOutside = params.position === "outside";
  const needsNearest = isOutside && (isAdaptive || (lightEnabled && skipHighlights > 0));
  const alphaThreshold = isOutside ? FAINT_ALPHA_FILL_MAX : 0;
  const nearestIdx = needsNearest ? new Int32Array(total) : null;

  const distMask = computeMinDistanceMask(
    baseAlpha,
    w,
    h,
    isOutside,
    size,
    corners,
    alphaThreshold,
    nearestIdx
  );

  const maxDist = size + (crisp ? 0 : 0.5);
  const dirs8: ReadonlyArray<[number, number]> = [
    [-1, 0], [1, 0], [0, -1], [0, 1],
    [-1, -1], [1, -1], [-1, 1], [1, 1],
  ];

  // Ensure 1% corner helper pixels also resolve their diagonal neighbor for adaptive colors.
  if (isOutside && nearestIdx) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const a = baseAlpha[i];
        if (a <= 0 || a > FAINT_ALPHA_FILL_MAX || nearestIdx[i] !== -1) continue;
        for (let di = 0; di < 8; di++) {
          const nx = x + dirs8[di][0];
          const ny = y + dirs8[di][1];
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const ni = ny * w + nx;
          if (baseAlpha[ni] > FAINT_ALPHA_FILL_MAX) {
            nearestIdx[i] = ni;
            break;
          }
        }
      }
    }
  }

  let adaptivePalette: Map<number, [number, number, number]> | null = null;
  let adaptiveCentroids: Array<{ lab: OklabColor; rgb: [number, number, number] }> | null = null;
  let adaptiveQuantized = false;
  if (isFixedPalette) {
    // Fixed shared palette: constant pivotL = 50 guarantees identical output across all files.
    adaptivePalette = new Map<number, [number, number, number]>();
    adaptiveCentroids = buildFixedPaletteCentroids(
      adaptPaletteMode as FixedPaletteId,
      adaptLightness,
      adaptContrast,
      adaptHueShift,
      adaptChroma
    );
  } else if (isAdaptive) {
    let colorCounts: Map<number, number>;
    if (referenceColorCounts && referenceColorCounts.size > 0) {
      // Folder-wide shared histogram keeps adaptive outline colors identical across frames.
      colorCounts = referenceColorCounts;
    } else {
      colorCounts = new Map<number, number>();
      for (let i = 0; i < total; i++) {
        const a = baseAlpha[i];
        if (isOutside) {
          const isFaint = a > 0 && a <= FAINT_ALPHA_FILL_MAX;
          if (!isFaint && (distMask[i] <= 0 || distMask[i] > maxDist)) continue;
        } else {
          if (a <= 0 || distMask[i] <= 0 || distMask[i] > maxDist) continue;
        }
        const nIdx = isOutside ? (nearestIdx ? nearestIdx[i] : -1) : i;
        if (nIdx < 0) continue;
        const samplePacked = basePixels[nIdx];
        if (((samplePacked >>> 24) & 0xff) <= alphaThreshold) continue;
        const rgb24 = samplePacked & 0xffffff;
        colorCounts.set(rgb24, (colorCounts.get(rgb24) ?? 0) + 1);
      }
    }
    const built = buildAdaptivePaletteMap(
      colorCounts,
      adaptColors,
      adaptGroup,
      adaptLightness,
      adaptContrast,
      adaptHueShift,
      adaptChroma
    );
    adaptivePalette = built.palette;
    adaptiveCentroids = built.centroids;
    adaptiveQuantized = built.quantized;
  }

  const resolvePixelRgb = (
    idx: number,
    x: number,
    y: number,
    allowHardBreaks: boolean
  ): [number, number, number] | null => {
    const wantsSample = isAdaptive || (lightEnabled && skipHighlights > 0);
    if (!wantsSample && !lightEnabled) return [baseR, baseG, baseB];

    const nIdx = isOutside ? (nearestIdx ? nearestIdx[idx] : -1) : idx;
    const samplePacked = nIdx >= 0 ? basePixels[nIdx] : 0;
    const hasSample = nIdx >= 0 && ((samplePacked >>> 24) & 0xff) > alphaThreshold;

    if (allowHardBreaks && lightEnabled && skipHighlights > 0 && hasSample) {
      const nOklch = rgbToOklch(
        samplePacked & 0xff,
        (samplePacked >>> 8) & 0xff,
        (samplePacked >>> 16) & 0xff
      );
      if (nOklch.l >= highlightThreshold) return null;
    }

    let facing = 0;
    if (lightEnabled) {
      const [nx, ny] = computeSmoothedNormal(
        baseAlpha,
        w,
        h,
        x,
        y,
        normalRadius,
        isOutside,
        alphaThreshold
      );
      facing = nx * lightX + ny * lightY;
      if (allowHardBreaks && litBreak > 0 && facing > litBreakCutoff) {
        return null;
      }
    }

    let r = baseR;
    let g = baseG;
    let b = baseB;
    if (isAdaptive && adaptivePalette && hasSample) {
      const key = adaptiveQuantized ? quantizeRgb24(samplePacked & 0xffffff) : samplePacked & 0xffffff;
      let mapped = adaptivePalette.get(key);
      if (!mapped && adaptiveCentroids && adaptiveCentroids.length > 0) {
        const lab = rgbToOklab(
          samplePacked & 0xff,
          (samplePacked >>> 8) & 0xff,
          (samplePacked >>> 16) & 0xff
        );
        let bestDist = Infinity;
        let bestRgb = adaptiveCentroids[0].rgb;
        const lWeight = isFixedPalette ? FIXED_PALETTE_LIGHTNESS_WEIGHT : ADAPT_LIGHTNESS_WEIGHT;
        for (let ci = 0; ci < adaptiveCentroids.length; ci++) {
          const cl = adaptiveCentroids[ci].lab;
          const dL = (lab.L - cl.L) * lWeight;
          const da = lab.a - cl.a;
          const db = lab.b - cl.b;
          const d = dL * dL + da * da + db * db;
          if (d < bestDist) {
            bestDist = d;
            bestRgb = adaptiveCentroids[ci].rgb;
          }
        }
        mapped = bestRgb;
        adaptivePalette.set(key, bestRgb);
      }
      if (mapped) {
        r = mapped[0];
        g = mapped[1];
        b = mapped[2];
      }
    }

    if (lightEnabled && lightStrength > 0 && facing > 0) {
      const t = Math.min(1, facing) * lightStrength;
      r = clampByte(r + (lightR - r) * t);
      g = clampByte(g + (lightG - g) * t);
      b = clampByte(b + (lightB - b) * t);
    }

    return [r, g, b];
  };

  if (isOutside) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const a = baseAlpha[i];
        // Photoshop-style 1% corner pixel hack: fill faint pixels directly instead
        // of wrapping them in an extra outline ring.
        if (a > 0 && a <= FAINT_ALPHA_FILL_MAX) {
          const rgb = resolvePixelRgb(i, x, y, false);
          if (rgb) {
            exterior[i] = compositeSourceOver(
              exterior[i],
              rgb[0],
              rgb[1],
              rgb[2],
              opacity,
              blendMode,
              blendRgb
            );
            interior[i] = 0;
          }
          continue;
        }
        if (distMask[i] <= 0 || distMask[i] > maxDist) continue;
        const cov = crisp
          ? 1
          : Math.max(0, Math.min(1, size + 0.5 - distMask[i]));
        const strokeA = cov * opacity;
        if (strokeA <= 0) continue;
        const rgb = resolvePixelRgb(i, x, y, true);
        if (!rgb) continue;
        exterior[i] = compositeSourceOver(
          exterior[i],
          rgb[0],
          rgb[1],
          rgb[2],
          strokeA,
          blendMode,
          blendRgb
        );
      }
    }
    return;
  }

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      const da = baseAlpha[i] / 255;
      if (da <= 0 || distMask[i] <= 0 || distMask[i] > maxDist) continue;
      const cov = crisp
        ? 1
        : Math.max(0, Math.min(1, size + 0.5 - distMask[i]));
      const strokeA = cov * opacity * da;
      if (strokeA <= 0) continue;
      const rgb = resolvePixelRgb(i, x, y, true);
      if (!rgb) continue;
      interior[i] = compositeSourceOver(
        interior[i],
        rgb[0],
        rgb[1],
        rgb[2],
        strokeA,
        blendMode,
        blendRgb
      );
    }
  }
}

/**
 * Applies an Outline (Stroke) style with crisp pixel-art or smooth anti-aliased edges.
 */
export function applyOutlineStyle(
  buf: Uint32Array,
  w: number,
  h: number,
  params: OutlineStyle,
  blendRgb: BlendRgbFn
): void {
  const baseAlpha = extractAlphaMask(buf);
  const basePixels = outlineNeedsBasePixels(params) ? new Uint32Array(buf) : buf;
  const exterior = new Uint32Array(w * h);
  const interior = new Uint32Array(buf);
  renderOutlineInto(baseAlpha, basePixels, exterior, interior, w, h, params, blendRgb);
  combineExteriorAndInterior(buf, exterior, interior, blendRgb);
}

function renderOverlayInto(
  baseAlpha: Uint8Array,
  interior: Uint32Array,
  w: number,
  h: number,
  params: OverlayStyle,
  blendRgb: BlendRgbFn,
  sampleGradient: SampleGradientFn
): void {
  const opacity = Math.max(0, Math.min(1, params.opacity / 100));
  if (opacity <= 0 || w <= 0 || h <= 0) return;

  const mode = params.blendMode;

  if (params.mode === "solid") {
    const sr = params.color & 0xff;
    const sg = (params.color >>> 8) & 0xff;
    const sb = (params.color >>> 16) & 0xff;
    for (let i = 0; i < interior.length; i++) {
      if (baseAlpha[i] === 0) continue;
      const px = interior[i];
      if (px === 0) continue;
      const dr = px & 0xff;
      const dg = (px >>> 8) & 0xff;
      const db = (px >>> 16) & 0xff;
      const [br, bg, bb] =
        mode === "normal" || mode === "pass-through"
          ? [sr, sg, sb]
          : blendRgb(dr, dg, db, sr, sg, sb, mode);
      const outR = dr + (br - dr) * opacity;
      const outG = dg + (bg - dg) * opacity;
      const outB = db + (bb - db) * opacity;
      interior[i] =
        ((px & 0xff000000) | (clampByte(outB) << 16) | (clampByte(outG) << 8) | clampByte(outR)) >>> 0;
    }
    return;
  }

  // Gradient mode: project strictly over original opaque sprite bounds
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (baseAlpha[row + x] > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return;

  const stops =
    params.stops && params.stops.length >= 2
      ? params.stops
      : [
          { position: 0, color: params.color },
          { position: 1, color: packRgba(255, 255, 255, 255) },
        ];
  const rad = ((params.angleDeg ?? 90) * Math.PI) / 180;
  const dirX = Math.cos(rad);
  const dirY = Math.sin(rad);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const halfSpan = Math.max(
    1,
    (Math.abs(dirX) * (maxX - minX) + Math.abs(dirY) * (maxY - minY)) * 0.5
  );

  for (let y = minY; y <= maxY; y++) {
    const row = y * w;
    for (let x = minX; x <= maxX; x++) {
      const idx = row + x;
      if (baseAlpha[idx] === 0) continue;
      const px = interior[idx];
      if (px === 0) continue;
      const proj = (x - cx) * dirX + (y - cy) * dirY;
      const t = Math.max(0, Math.min(1, proj / (halfSpan * 2) + 0.5));
      const gCol = sampleGradient(stops, t);
      const sr = gCol & 0xff;
      const sg = (gCol >>> 8) & 0xff;
      const sb = (gCol >>> 16) & 0xff;
      const dr = px & 0xff;
      const dg = (px >>> 8) & 0xff;
      const db = (px >>> 16) & 0xff;
      const [br, bg, bb] =
        mode === "normal" || mode === "pass-through"
          ? [sr, sg, sb]
          : blendRgb(dr, dg, db, sr, sg, sb, mode);
      const outR = dr + (br - dr) * opacity;
      const outG = dg + (bg - dg) * opacity;
      const outB = db + (bb - db) * opacity;
      interior[idx] =
        ((px & 0xff000000) | (clampByte(outB) << 16) | (clampByte(outG) << 8) | clampByte(outR)) >>> 0;
    }
  }
}

/**
 * Applies a Solid or Gradient Overlay clipped to the node's alpha silhouette.
 */
export function applyOverlayStyle(
  buf: Uint32Array,
  w: number,
  h: number,
  params: OverlayStyle,
  blendRgb: BlendRgbFn,
  sampleGradient: SampleGradientFn
): void {
  const baseAlpha = extractAlphaMask(buf);
  renderOverlayInto(baseAlpha, buf, w, h, params, blendRgb, sampleGradient);
}

function dilateAlphaMask(
  src: Float32Array,
  w: number,
  h: number,
  radius: number
): Float32Array {
  const r = Math.max(0, Math.ceil(radius));
  if (r <= 0) return src;
  const rSq = r * r;
  const dst = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      let maxA = 0;
      for (let sy = y0; sy <= y1; sy++) {
        const dy = sy - y;
        const sRow = sy * w;
        for (let sx = x0; sx <= x1; sx++) {
          const dx = sx - x;
          if (dx * dx + dy * dy > rSq) continue;
          const v = src[sRow + sx];
          if (v > maxA) {
            maxA = v;
            if (maxA >= 1) break;
          }
        }
        if (maxA >= 1) break;
      }
      dst[y * w + x] = maxA;
    }
  }
  return dst;
}

function boxBlurScalarH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const inv = 1 / (r * 2 + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -r; x <= r; x++) {
      if (x >= 0 && x < w) sum += src[row + x];
    }
    for (let x = 0; x < w; x++) {
      dst[row + x] = sum * inv;
      const rem = x - r;
      if (rem >= 0 && rem < w) sum -= src[row + rem];
      const add = x + r + 1;
      if (add >= 0 && add < w) sum += src[row + add];
    }
  }
}

function boxBlurScalarV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const inv = 1 / (r * 2 + 1);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) {
      if (y >= 0 && y < h) sum += src[y * w + x];
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum * inv;
      const rem = y - r;
      if (rem >= 0 && rem < h) sum -= src[rem * w + x];
      const add = y + r + 1;
      if (add >= 0 && add < h) sum += src[add * w + x];
    }
  }
}

function blurAlphaMask(mask: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma < 0.25) return mask;
  const cur = new Float32Array(mask);
  const tmp = new Float32Array(w * h);
  const r = Math.max(1, Math.round(sigma));
  for (let p = 0; p < 3; p++) {
    boxBlurScalarH(cur, tmp, w, h, r);
    boxBlurScalarV(tmp, cur, w, h, r);
  }
  return cur;
}

function renderShadowGlowInto(
  baseAlpha: Uint8Array,
  exterior: Uint32Array,
  interior: Uint32Array,
  w: number,
  h: number,
  params: ShadowGlowStyle,
  blendRgb: BlendRgbFn
): void {
  const opacity = Math.max(0, Math.min(1, params.opacity / 100));
  if (opacity <= 0 || w <= 0 || h <= 0) return;

  const sr = params.color & 0xff;
  const sg = (params.color >>> 8) & 0xff;
  const sb = (params.color >>> 16) & 0xff;
  const ox = Math.round(params.offsetX);
  const oy = Math.round(params.offsetY);
  const spread = Math.max(0, Math.round(params.spread));
  const blur = Math.max(0, Math.min(32, params.blur));
  const total = w * h;

  const isInner = params.mode === "inner";
  let mask: Float32Array = new Float32Array(total);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const sx = x - ox;
      const sy = y - oy;
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) {
        mask[row + x] = isInner ? 1 : 0;
      } else {
        const a = baseAlpha[sy * w + sx] / 255;
        mask[row + x] = isInner ? 1 - a : a;
      }
    }
  }

  if (spread > 0) mask = dilateAlphaMask(mask, w, h, spread);
  if (blur > 0) mask = blurAlphaMask(mask, w, h, blur);

  if (isInner) {
    for (let i = 0; i < total; i++) {
      const da = baseAlpha[i] / 255;
      if (da <= 0) continue;
      const effA = mask[i] * opacity * da;
      if (effA <= 0) continue;
      interior[i] = compositeSourceOver(
        interior[i],
        sr,
        sg,
        sb,
        effA,
        params.blendMode,
        blendRgb
      );
    }
    return;
  }

  for (let i = 0; i < total; i++) {
    const effA = mask[i] * opacity;
    if (effA <= 1 / 510) continue;
    exterior[i] = compositeSourceOver(
      exterior[i],
      sr,
      sg,
      sb,
      effA,
      params.blendMode,
      blendRgb
    );
  }
}

/**
 * Unified Shadow / Glow style handling Drop Shadow, Outer Glow, Inner Shadow,
 * and Inner Glow via a single parameterized alpha-mask pipeline.
 */
export function applyShadowGlowStyle(
  buf: Uint32Array,
  w: number,
  h: number,
  params: ShadowGlowStyle,
  blendRgb: BlendRgbFn
): void {
  const baseAlpha = extractAlphaMask(buf);
  const exterior = new Uint32Array(w * h);
  const interior = new Uint32Array(buf);
  renderShadowGlowInto(baseAlpha, exterior, interior, w, h, params, blendRgb);
  combineExteriorAndInterior(buf, exterior, interior, blendRgb);
}

/**
 * Applies a single enabled style FX item to `buf` in place.
 */
export function applyStyleItem(
  buf: Uint32Array,
  w: number,
  h: number,
  item: LayerFxItem,
  blendRgb: BlendRgbFn,
  sampleGradient: SampleGradientFn
): void {
  if (!item.enabled || item.category !== "style") return;
  switch (item.kind) {
    case "outline":
      applyOutlineStyle(buf, w, h, item.params, blendRgb);
      break;
    case "overlay":
      applyOverlayStyle(buf, w, h, item.params, blendRgb, sampleGradient);
      break;
    case "shadow-glow":
      applyShadowGlowStyle(buf, w, h, item.params, blendRgb);
      break;
  }
}

/**
 * Applies all enabled style items independently against the base sprite
 * silhouette (`buf` prior to styles). Exterior styles (outside Outline, outer
 * Shadow/Glow) accumulate behind the sprite while interior styles (inside
 * Outline, Overlay, inner Shadow/Glow) accumulate on the sprite itself.
 */
export function applyNodeStyles(
  buf: Uint32Array,
  w: number,
  h: number,
  fx: LayerFxItem[] | undefined | null,
  blendRgb: BlendRgbFn,
  sampleGradient: SampleGradientFn,
  referenceColorCounts?: Map<number, number> | null
): void {
  if (!fx || fx.length === 0) return;
  const enabled = fx.filter((item) => item.enabled && item.category === "style");
  if (enabled.length === 0) return;

  const baseAlpha = extractAlphaMask(buf);
  const needsBasePixels = enabled.some(
    (item) => item.kind === "outline" && outlineNeedsBasePixels(item.params)
  );
  const basePixels = needsBasePixels ? new Uint32Array(buf) : buf;
  const exterior = new Uint32Array(w * h);
  const interior = new Uint32Array(buf);

  for (const item of enabled) {
    switch (item.kind) {
      case "outline":
        renderOutlineInto(
          baseAlpha,
          basePixels,
          exterior,
          interior,
          w,
          h,
          item.params,
          blendRgb,
          referenceColorCounts
        );
        break;
      case "overlay":
        renderOverlayInto(baseAlpha, interior, w, h, item.params, blendRgb, sampleGradient);
        break;
      case "shadow-glow":
        renderShadowGlowInto(baseAlpha, exterior, interior, w, h, item.params, blendRgb);
        break;
    }
  }

  combineExteriorAndInterior(buf, exterior, interior, blendRgb);
}
