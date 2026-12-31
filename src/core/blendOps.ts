import {
  packRgba,
  type BlendMode,
  type DocumentNode,
  type GradientMapEffect,
  type GradientMapStop,
  type HsbEffect,
  type LayerFxItem,
  type LayerNode,
  type LevelsEffect,
  type MaskMode,
  type PackedColor,
} from "./types";
import { buildUnifiedLayerBuffer } from "./layerOverscan";
import { interpolateOklch, oklchToRgb, rgbToOklch } from "./colorMath";
import {
  applyNodeFilters,
  computeFxPadding,
  hasEnabledFilters,
  hasFxPadding,
  type FxPadding,
} from "./fxFilters";
import { applyNodeStyles, hasEnabledStyles } from "./fxStyles";
import { uint32ArraysEqual } from "./pixelBlobCodec";
import {
  getEffectiveNodeGradientMaps,
  getEffectiveNodeHsb,
  getEffectiveNodeLevels,
} from "./fxOps";
import type { TimelineNodeOverride } from "./timelineEval";

export const BLEND_MODE_LABELS: Record<BlendMode, string> = {
  "pass-through": "Pass Through",
  normal: "Normal",
  multiply: "Multiply",
  darken: "Darken",
  "deep-shadow": "Deep Shadow",
  screen: "Screen",
  "linear-dodge": "Linear Dodge (Add)",
  "surface-light": "Surface Light",
  neon: "Neon",
  overlay: "Overlay",
  "soft-light": "Soft Light",
  color: "Color",
  difference: "Difference",
  saturation: "Saturation",
};

export const MASK_MODE_LABELS: Record<MaskMode, string> = {
  normal: "No Mask",
  clip: "Clipping Mask",
  erase: "Erase Mask",
  "alpha-mask": "Reveal Mask",
};

export const DEFAULT_LEVELS: LevelsEffect = {
  inBlack: 0,
  gamma: 1,
  inWhite: 255,
  outBlack: 0,
  outWhite: 255,
};

export function cloneLevels(levels?: LevelsEffect | null): LevelsEffect {
  if (!levels) return { ...DEFAULT_LEVELS };
  return {
    inBlack: levels.inBlack,
    gamma: levels.gamma,
    inWhite: levels.inWhite,
    outBlack: levels.outBlack,
    outWhite: levels.outWhite,
  };
}

export function isDefaultLevels(levels?: LevelsEffect | null): boolean {
  if (!levels) return true;
  return (
    Math.round(levels.inBlack) === 0 &&
    Math.abs(levels.gamma - 1) < 0.005 &&
    Math.round(levels.inWhite) === 255 &&
    Math.round(levels.outBlack) === 0 &&
    Math.round(levels.outWhite) === 255
  );
}

function buildLevelsLut(levels: LevelsEffect): Uint8Array {
  const lut = new Uint8Array(256);
  const inB = Math.max(0, Math.min(253, Math.round(levels.inBlack)));
  const inW = Math.max(inB + 2, Math.min(255, Math.round(levels.inWhite)));
  const span = inW - inB;
  const g = Math.max(0.1, Math.min(9.99, levels.gamma));
  const invG = 1 / g;
  const outB = Math.max(0, Math.min(255, Math.round(levels.outBlack)));
  const outW = Math.max(0, Math.min(255, Math.round(levels.outWhite)));
  const outSpan = outW - outB;

  for (let v = 0; v < 256; v++) {
    let t = (v - inB) / span;
    if (t <= 0) t = 0;
    else if (t >= 1) t = 1;
    else if (invG !== 1) t = Math.pow(t, invG);
    const mapped = Math.round(outB + t * outSpan);
    lut[v] = mapped < 0 ? 0 : mapped > 255 ? 255 : mapped;
  }
  return lut;
}

export function applyLevelsToBuffer(
  buf: Uint32Array,
  levels?: LevelsEffect | null
): void {
  if (!levels || isDefaultLevels(levels)) return;
  const lut = buildLevelsLut(levels);
  for (let i = 0; i < buf.length; i++) {
    const px = buf[i];
    if (px === 0) continue;
    const r = lut[px & 0xff];
    const g = lut[(px >>> 8) & 0xff];
    const b = lut[(px >>> 16) & 0xff];
    buf[i] = ((px & 0xff000000) | (b << 16) | (g << 8) | r) >>> 0;
  }
}

export const DEFAULT_HSB: HsbEffect = {
  hue: 0,
  saturation: 0,
  brightness: 0,
};

export const DEFAULT_GRADIENT_MAP: GradientMapEffect = {
  stops: [
    { position: 0, color: packRgba(0, 0, 0, 255) },
    { position: 1, color: packRgba(255, 255, 255, 255) },
  ],
  opacity: 100,
  blendMode: "normal",
  steps: 0,
  artistic: false,
  hueShift: 0,
  dither: "none",
};

export function cloneGradientMap(
  effect?: GradientMapEffect | null
): GradientMapEffect {
  if (!effect || !Array.isArray(effect.stops) || effect.stops.length < 2) {
    return {
      stops: DEFAULT_GRADIENT_MAP.stops.map((s) => ({ ...s })),
      opacity: DEFAULT_GRADIENT_MAP.opacity,
      blendMode: DEFAULT_GRADIENT_MAP.blendMode,
      steps: 0,
      artistic: false,
      hueShift: 0,
      dither: "none",
    };
  }
  const rawSteps = effect.steps ?? 0;
  const steps = rawSteps >= 2 ? Math.max(2, Math.min(32, Math.round(rawSteps))) : 0;
  const hueShift = Math.max(-90, Math.min(90, Math.round(effect.hueShift ?? 0)));
  const dither =
    effect.dither === "bayer2" || effect.dither === "bayer4"
      ? effect.dither
      : "none";
  return {
    stops: effect.stops.map((s) => ({
      position: Math.max(0, Math.min(1, s.position)),
      color: s.color >>> 0,
    })),
    opacity: Math.max(0, Math.min(100, Math.round(effect.opacity))),
    blendMode: effect.blendMode ?? "normal",
    steps,
    artistic: Boolean(effect.artistic),
    hueShift,
    dither,
  };
}

const BAYER_2X2 = [0, 2, 3, 1];
const BAYER_4X4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

/**
 * Samples the interpolated RGB color from a Gradient Map stop list at `t` in [0, 1].
 * Supports OKLCH artistic interpolation and shadow-to-highlight hue shifting.
 */
export function sampleGradientMapColor(
  stops: GradientMapStop[],
  t: number,
  artistic = false,
  hueShift = 0
): PackedColor {
  const sorted = [...stops].sort((a, b) => a.position - b.position);
  if (sorted.length === 0) return packRgba(0, 0, 0, 255);
  const clamped = Math.max(0, Math.min(1, t));

  let baseColor: PackedColor;
  if (clamped <= sorted[0].position) {
    baseColor = sorted[0].color >>> 0;
  } else {
    const last = sorted[sorted.length - 1];
    if (clamped >= last.position) {
      baseColor = last.color >>> 0;
    } else {
      baseColor = last.color >>> 0;
      for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        if (clamped >= a.position && clamped <= b.position) {
          const span = b.position - a.position;
          const f = span > 1e-6 ? (clamped - a.position) / span : 0;
          const ar = a.color & 0xff;
          const ag = (a.color >>> 8) & 0xff;
          const ab = (a.color >>> 16) & 0xff;
          const br = b.color & 0xff;
          const bg = (b.color >>> 8) & 0xff;
          const bb = (b.color >>> 16) & 0xff;
          if (artistic) {
            const fromOklch = rgbToOklch(ar, ag, ab);
            const toOklch = rgbToOklch(br, bg, bb);
            const mid = interpolateOklch(fromOklch, toOklch, f);
            const rgb = oklchToRgb(mid.l, mid.c, mid.h);
            baseColor = packRgba(rgb.r, rgb.g, rgb.b, 255);
          } else {
            baseColor = packRgba(
              Math.round(ar + (br - ar) * f),
              Math.round(ag + (bg - ag) * f),
              Math.round(ab + (bb - ab) * f),
              255
            );
          }
          break;
        }
      }
    }
  }

  if (hueShift === 0) return baseColor;

  const r = baseColor & 0xff;
  const g = (baseColor >>> 8) & 0xff;
  const b = (baseColor >>> 16) & 0xff;
  const ok = rgbToOklch(r, g, b);
  const delta = (clamped - 0.5) * 2 * hueShift;
  // Slightly enrich mid-tone chroma when hue-shifting to keep artistic ramps vibrant
  const chromaBoost = 1 + (1 - Math.abs(clamped * 2 - 1)) * Math.min(0.28, Math.abs(hueShift) / 220);
  const shifted = oklchToRgb(
    ok.l,
    Math.min(0.36, Math.max(ok.c, ok.c * chromaBoost)),
    (ok.h + delta + 360) % 360
  );
  return packRgba(shifted.r, shifted.g, shifted.b, 255);
}

/**
 * Evaluates a normalized luminance value `t` through quantization steps and optional artistic/hue-shift mode.
 */
function buildGradientMapLut(effect: GradientMapEffect): Uint32Array {
  const lut = new Uint32Array(256);
  const sorted = [...effect.stops].sort((a, b) => a.position - b.position);
  const steps = effect.steps && effect.steps >= 2
    ? Math.max(2, Math.min(32, Math.round(effect.steps)))
    : 0;
  const artistic = Boolean(effect.artistic);
  const hueShift = effect.hueShift ?? 0;

  for (let i = 0; i < 256; i++) {
    let t = i / 255;
    if (steps >= 2) {
      t = Math.round(t * (steps - 1)) / (steps - 1);
    }
    lut[i] = sampleGradientMapColor(sorted, t, artistic, hueShift);
  }
  return lut;
}

/**
 * Applies a Gradient Map adjustment to a pixel buffer in place using perceived luminance.
 * Pass `width` so ordered Bayer dithering aligns cleanly to the pixel grid.
 */
export function applyGradientMapToBuffer(
  buf: Uint32Array,
  effect?: GradientMapEffect | null,
  width = 0
): void {
  if (!effect || effect.stops.length < 2 || effect.opacity <= 0) return;
  const lut = buildGradientMapLut(effect);
  const alphaMix = Math.max(0, Math.min(1, effect.opacity / 100));
  const mode = effect.blendMode;
  const steps = effect.steps && effect.steps >= 2
    ? Math.max(2, Math.min(32, Math.round(effect.steps)))
    : 0;
  const useDither =
    steps >= 2 &&
    width > 0 &&
    (effect.dither === "bayer2" || effect.dither === "bayer4");
  const ditherSpread = useDither ? 255 / steps : 0;

  for (let i = 0; i < buf.length; i++) {
    const px = buf[i];
    if (px === 0) continue;
    const dr = px & 0xff;
    const dg = (px >>> 8) & 0xff;
    const db = (px >>> 16) & 0xff;
    let lumVal = 0.299 * dr + 0.587 * dg + 0.114 * db;
    if (useDither) {
      const x = i % width;
      const y = (i / width) | 0;
      const bayer =
        effect.dither === "bayer2"
          ? BAYER_2X2[((y & 1) << 1) | (x & 1)] / 4 - 0.5
          : BAYER_4X4[((y & 3) << 2) | (x & 3)] / 16 - 0.5;
      lumVal += bayer * ditherSpread;
    }
    const lum = Math.min(255, Math.max(0, Math.round(lumVal)));
    const mapped = lut[lum];
    const sr = mapped & 0xff;
    const sg = (mapped >>> 8) & 0xff;
    const sb = (mapped >>> 16) & 0xff;

    let rr = sr;
    let rg = sg;
    let rb = sb;
    if (mode !== "normal" && mode !== "pass-through") {
      [rr, rg, rb] = blendRgb(dr, dg, db, sr, sg, sb, mode);
    }
    if (alphaMix < 1) {
      rr = Math.round(dr + (rr - dr) * alphaMix);
      rg = Math.round(dg + (rg - dg) * alphaMix);
      rb = Math.round(db + (rb - db) * alphaMix);
    }
    buf[i] = ((px & 0xff000000) | (rb << 16) | (rg << 8) | rr) >>> 0;
  }
}

function applyNodeAdjustments(
  buf: Uint32Array,
  width: number,
  effLevels: LevelsEffect | undefined,
  effHsb: HsbEffect | undefined,
  gradMaps: GradientMapEffect[]
): void {
  if (effLevels && !isDefaultLevels(effLevels)) applyLevelsToBuffer(buf, effLevels);
  if (effHsb && !isDefaultHsb(effHsb)) applyHsbToBuffer(buf, effHsb);
  for (const gm of gradMaps) {
    applyGradientMapToBuffer(buf, gm, width);
  }
}

interface FxFilterCacheEntry {
  key: string;
  srcSnapshot: Uint32Array;
  output: Uint32Array;
  bytes: number;
}

const MAX_FX_FILTER_CACHE_ENTRIES = 64;
const MAX_FX_FILTER_CACHE_BYTES = 128 * 1024 * 1024;
const fxFilterCache = new Map<string, FxFilterCacheEntry>();
let fxFilterCacheBytes = 0;

function deleteFxCacheEntry(nodeId: string): void {
  const prev = fxFilterCache.get(nodeId);
  if (!prev) return;
  fxFilterCacheBytes -= prev.bytes;
  fxFilterCache.delete(nodeId);
}

function setFxCacheEntry(nodeId: string, entry: FxFilterCacheEntry): void {
  deleteFxCacheEntry(nodeId);
  while (
    fxFilterCache.size > 0 &&
    (fxFilterCache.size >= MAX_FX_FILTER_CACHE_ENTRIES ||
      fxFilterCacheBytes + entry.bytes > MAX_FX_FILTER_CACHE_BYTES)
  ) {
    const oldestKey = fxFilterCache.keys().next().value;
    if (oldestKey === undefined) break;
    deleteFxCacheEntry(oldestKey);
  }
  if (entry.bytes <= MAX_FX_FILTER_CACHE_BYTES) {
    fxFilterCache.set(nodeId, entry);
    fxFilterCacheBytes += entry.bytes;
  }
}

function buildFxFilterKey(
  base: DocumentNode,
  width: number,
  height: number,
  dx: number,
  dy: number,
  effLevels: LevelsEffect | undefined,
  effHsb: HsbEffect | undefined,
  gradMaps: GradientMapEffect[]
): string {
  const activeFilters = (base.fx ?? []).filter(
    (i) => i.enabled && (i.category === "filter" || i.category === "style")
  );
  return JSON.stringify({
    w: width,
    h: height,
    dx,
    dy,
    f: activeFilters,
    l: effLevels ?? null,
    s: effHsb ?? null,
    g: gradMaps,
  });
}

function copyLayerIntoPaddedBuffer(
  layer: LayerNode,
  dst: Uint32Array,
  extW: number,
  extH: number,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number
): void {
  if (!layer.overscan) {
    for (let y = 0; y < height; y++) {
      const dy = y + offsetY;
      if (dy < 0 || dy >= extH) continue;
      const srcRow = y * width;
      const dstRow = dy * extW;
      for (let x = 0; x < width; x++) {
        const dx = x + offsetX;
        if (dx >= 0 && dx < extW) dst[dstRow + dx] = layer.pixels[srcRow + x];
      }
    }
    return;
  }
  const u = buildUnifiedLayerBuffer(layer.pixels, layer.overscan, width, height);
  const startX = u.minX + offsetX;
  const startY = u.minY + offsetY;
  for (let y = 0; y < extH; y++) {
    const uy = y - startY;
    if (uy < 0 || uy >= u.height) continue;
    const srcRow = uy * u.width;
    const dstRow = y * extW;
    for (let x = 0; x < extW; x++) {
      const ux = x - startX;
      if (ux >= 0 && ux < u.width) dst[dstRow + x] = u.pixels[srcRow + ux];
    }
  }
}

function extractCenterWindow(
  extBuf: Uint32Array,
  extW: number,
  outBuf: Uint32Array,
  width: number,
  height: number,
  pad: FxPadding
): void {
  for (let y = 0; y < height; y++) {
    const srcRow = (y + pad.top) * extW + pad.left;
    const dstRow = y * width;
    outBuf.set(extBuf.subarray(srcRow, srcRow + width), dstRow);
  }
}

/**
 * Renders a node's filtered + adjusted buffer with automatic padding (so blurs
 * never clip against canvas or layer bounds) and hash-validated caching.
 * Keeps `outW`/`outH` (target buffer) separate from `docW`/`docH` (source layer
 * pixel buffer dimensions) so padded folders never distort child layers.
 */
function hasAdaptiveOutline(fx?: LayerFxItem[] | null): boolean {
  if (!fx || fx.length === 0) return false;
  return fx.some(
    (item) =>
      item.enabled &&
      item.kind === "outline" &&
      item.params.colorMode === "adaptive" &&
      (item.params.adaptPalette ?? "auto") === "auto"
  );
}

/**
 * Collects a stable color histogram across all visible descendant layers of a
 * folder (ignoring timeline frame visibility) so an adaptive outline applied to
 * an animated folder keeps identical material clusters on every frame.
 */
function collectFolderAdaptiveColorCounts(
  folder: DocumentNode,
  effLevels: LevelsEffect | undefined,
  effHsb: HsbEffect | undefined,
  gradMaps: GradientMapEffect[]
): { counts: Map<number, number>; sig: string } | null {
  if (folder.kind !== "folder") return null;

  const layers: LayerNode[] = [];
  let totalPixels = 0;
  const gather = (nodes: DocumentNode[]) => {
    for (const node of nodes) {
      if (!node.visible || node.opacity <= 0) continue;
      if (node.kind === "layer") {
        layers.push(node);
        totalPixels += node.pixels.length;
        if (node.overscan) totalPixels += node.overscan.pixels.length;
      } else {
        gather(node.children);
      }
    }
  };
  gather(folder.children);
  if (layers.length === 0) return null;

  // Use a deterministic stride only on very large animated folders.
  const stride = totalPixels > 500_000 ? Math.ceil(totalPixels / 500_000) : 1;
  const rawCounts = new Map<number, number>();
  const scanBuf = (pxBuf: Uint32Array) => {
    for (let i = 0; i < pxBuf.length; i += stride) {
      const px = pxBuf[i];
      if (((px >>> 24) & 0xff) <= 3) continue;
      const rgb24 = px & 0xffffff;
      rawCounts.set(rgb24, (rawCounts.get(rgb24) ?? 0) + 1);
    }
  };
  for (const layer of layers) {
    scanBuf(layer.pixels);
    if (layer.overscan) scanBuf(layer.overscan.pixels);
  }
  if (rawCounts.size === 0) return null;

  const hasAdj =
    Boolean(effLevels && !isDefaultLevels(effLevels)) ||
    Boolean(effHsb && !isDefaultHsb(effHsb)) ||
    gradMaps.length > 0;
  let finalCounts = rawCounts;
  if (hasAdj) {
    // Apply the folder's own adjustments to each unique color so clusters match post-adjustment pixels.
    const entries = Array.from(rawCounts.entries());
    const tmp = new Uint32Array(entries.length);
    for (let i = 0; i < entries.length; i++) {
      tmp[i] = (0xff000000 | entries[i][0]) >>> 0;
    }
    applyNodeAdjustments(tmp, entries.length, effLevels, effHsb, gradMaps);
    const adjusted = new Map<number, number>();
    for (let i = 0; i < entries.length; i++) {
      const rgb24 = tmp[i] & 0xffffff;
      adjusted.set(rgb24, (adjusted.get(rgb24) ?? 0) + entries[i][1]);
    }
    finalCounts = adjusted;
  }

  let hash = 2166136261;
  for (const [rgb24, cnt] of finalCounts) {
    hash = Math.imul(hash ^ rgb24, 16777619) >>> 0;
    hash = Math.imul(hash ^ cnt, 16777619) >>> 0;
  }
  return { counts: finalCounts, sig: `${finalCounts.size}:${hash}` };
}

function renderNodeWithFilters(
  base: DocumentNode,
  outW: number,
  outH: number,
  docW: number,
  docH: number,
  dx: number,
  dy: number,
  overrides: Map<string, TimelineNodeOverride> | undefined,
  effLevels: LevelsEffect | undefined,
  effHsb: HsbEffect | undefined,
  gradMaps: GradientMapEffect[]
): Uint32Array {
  const pad = computeFxPadding(base.fx);
  const needsPad = hasFxPadding(pad);
  const extW = needsPad ? outW + pad.left + pad.right : outW;
  const extH = needsPad ? outH + pad.top + pad.bottom : outH;
  const folderAdaptive =
    base.kind === "folder" && hasAdaptiveOutline(base.fx)
      ? collectFolderAdaptiveColorCounts(base, effLevels, effHsb, gradMaps)
      : null;
  const key =
    buildFxFilterKey(base, outW, outH, dx, dy, effLevels, effHsb, gradMaps) +
    (folderAdaptive ? `|fa:${folderAdaptive.sig}` : "");

  // Build un-filtered source buffer (only hashed to validate cache)
  const extBuf = new Uint32Array(extW * extH);
  if (base.kind === "layer") {
    copyLayerIntoPaddedBuffer(
      base,
      extBuf,
      extW,
      extH,
      docW,
      docH,
      pad.left + dx,
      pad.top + dy
    );
  } else {
    compositeNodeTreeImpl(
      base.children,
      extBuf,
      extW,
      extH,
      docW,
      docH,
      1,
      overrides,
      pad.left + dx,
      pad.top + dy
    );
  }

  const cached = fxFilterCache.get(base.id);
  if (cached && cached.key === key && uint32ArraysEqual(cached.srcSnapshot, extBuf)) {
    // Refresh insertion order for LRU eviction.
    fxFilterCache.delete(base.id);
    fxFilterCache.set(base.id, cached);
    return cached.output;
  }

  // Capture the exact pre-FX source pixels so every edit or undo invalidates the cache.
  const srcSnapshot = new Uint32Array(extBuf);

  applyNodeFilters(extBuf, extW, extH, base.fx);
  applyNodeAdjustments(extBuf, extW, effLevels, effHsb, gradMaps);
  applyNodeStyles(
    extBuf,
    extW,
    extH,
    base.fx,
    blendRgb,
    sampleGradientMapColor,
    folderAdaptive?.counts ?? null
  );

  const outBuf = needsPad ? new Uint32Array(outW * outH) : extBuf;
  if (needsPad) {
    extractCenterWindow(extBuf, extW, outBuf, outW, outH, pad);
  }

  setFxCacheEntry(base.id, {
    key,
    srcSnapshot,
    output: outBuf,
    bytes: srcSnapshot.byteLength + outBuf.byteLength,
  });
  return outBuf;
}

export function cloneHsb(hsb?: HsbEffect | null): HsbEffect {
  if (!hsb) return { ...DEFAULT_HSB };
  return {
    hue: hsb.hue,
    saturation: hsb.saturation,
    brightness: hsb.brightness,
  };
}

export function isDefaultHsb(hsb?: HsbEffect | null): boolean {
  if (!hsb) return true;
  return (
    Math.round(hsb.hue) === 0 &&
    Math.round(hsb.saturation) === 0 &&
    Math.round(hsb.brightness) === 0
  );
}

export function applyHsbToBuffer(
  buf: Uint32Array,
  hsb?: HsbEffect | null
): void {
  if (!hsb || isDefaultHsb(hsb)) return;
  const hueShift = hsb.hue;
  const satAdj = Math.max(-100, Math.min(100, hsb.saturation)) / 100;
  const briAdj = Math.max(-100, Math.min(100, hsb.brightness)) / 100;

  for (let i = 0; i < buf.length; i++) {
    const px = buf[i];
    if (px === 0) continue;

    let r = (px & 0xff) / 255;
    let g = ((px >>> 8) & 0xff) / 255;
    let b = ((px >>> 16) & 0xff) / 255;

    if (hueShift !== 0 || satAdj !== 0) {
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const d = max - min;
      const l = (max + min) * 0.5;
      let s = 0;
      let h = 0;
      if (d > 1e-6) {
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
        else if (max === g) h = ((b - r) / d + 2) * 60;
        else h = ((r - g) / d + 4) * 60;
      }

      h = (((h + hueShift) % 360) + 360) % 360;
      if (satAdj > 0 && s > 0) {
        s = Math.min(1, s + (1 - s) * satAdj);
      } else if (satAdj < 0) {
        s = Math.max(0, s * (1 + satAdj));
      }

      if (s <= 1e-6) {
        r = g = b = l;
      } else {
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        const hueToRgb = (t: number) => {
          let tt = t;
          if (tt < 0) tt += 1;
          if (tt > 1) tt -= 1;
          if (tt < 1 / 6) return p + (q - p) * 6 * tt;
          if (tt < 1 / 2) return q;
          if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
          return p;
        };
        const hn = h / 360;
        r = hueToRgb(hn + 1 / 3);
        g = hueToRgb(hn);
        b = hueToRgb(hn - 1 / 3);
      }
    }

    if (briAdj > 0) {
      r = r + (1 - r) * briAdj;
      g = g + (1 - g) * briAdj;
      b = b + (1 - b) * briAdj;
    } else if (briAdj < 0) {
      const k = 1 + briAdj;
      r *= k;
      g *= k;
      b *= k;
    }

    const ri = Math.max(0, Math.min(255, Math.round(r * 255)));
    const gi = Math.max(0, Math.min(255, Math.round(g * 255)));
    const bi = Math.max(0, Math.min(255, Math.round(b * 255)));
    buf[i] = ((px & 0xff000000) | (bi << 16) | (gi << 8) | ri) >>> 0;
  }
}

/**
 * Composites a node tree bottom-to-top into `out` (Uint32Array of size width * height),
 * supporting Pass Through vs isolated folders, BlendModes, and MaskModes (Clip, Erase, Alpha Mask).
 */
export function compositeNodeTree(
  nodes: DocumentNode[],
  out: Uint32Array,
  width: number,
  height: number,
  parentOpacity = 1,
  overrides?: Map<string, TimelineNodeOverride>,
  parentDx = 0,
  parentDy = 0
): void {
  compositeNodeTreeImpl(
    nodes,
    out,
    width,
    height,
    width,
    height,
    parentOpacity,
    overrides,
    parentDx,
    parentDy
  );
}

function compositeNodeTreeImpl(
  nodes: DocumentNode[],
  out: Uint32Array,
  outW: number,
  outH: number,
  docW: number,
  docH: number,
  parentOpacity = 1,
  overrides?: Map<string, TimelineNodeOverride>,
  parentDx = 0,
  parentDy = 0
): void {
  const total = outW * outH;
  const dimsDiffer = outW !== docW || outH !== docH;

  let i = 0;
  while (i < nodes.length) {
    const base = nodes[i];

    // Collect any consecutive mask/clip nodes directly above `base`
    const maskNodes: DocumentNode[] = [];
    let j = i + 1;
    while (j < nodes.length && nodes[j].maskMode !== "normal") {
      maskNodes.push(nodes[j]);
      j++;
    }

    const baseOv = overrides?.get(base.id);
    const ownOpacity =
      baseOv?.opacityOverride !== undefined
        ? baseOv.opacityOverride
        : base.opacity / 100;
    const effOpacity = parentOpacity * ownOpacity;

    if (baseOv?.hiddenByTimeline || !base.visible || effOpacity <= 0) {
      i = j;
      continue;
    }

    const dx = parentDx + (baseOv?.dx ?? 0);
    const dy = parentDy + (baseOv?.dy ?? 0);

    // If base itself is an unattached mask node at index 0, apply directly to `out`
    if (base.maskMode === "erase" || base.maskMode === "alpha-mask") {
      const maskBuf = new Uint32Array(total);
      renderNodeRaw(
        base,
        maskBuf,
        outW,
        outH,
        docW,
        docH,
        effOpacity,
        overrides,
        parentDx,
        parentDy
      );
      applyMaskBuffer(out, maskBuf, base.maskMode);
      i = j;
      continue;
    }

    const effLevels = baseOv?.levelsOverride ?? getEffectiveNodeLevels(base);
    const hasLevels = Boolean(effLevels && !isDefaultLevels(effLevels));
    const effHsb = baseOv?.hsbOverride ?? getEffectiveNodeHsb(base);
    const hasHsb = Boolean(effHsb && !isDefaultHsb(effHsb));
    const gradMaps = getEffectiveNodeGradientMaps(base);
    const hasFilters = hasEnabledFilters(base.fx) || hasEnabledStyles(base.fx);
    const hasFilter = hasLevels || hasHsb || gradMaps.length > 0 || hasFilters;

    if (maskNodes.length === 0) {
      // Simple node without mask children above it
      if (base.kind === "folder" && base.blendMode === "pass-through" && !hasFilter) {
        compositeNodeTreeImpl(
          base.children,
          out,
          outW,
          outH,
          docW,
          docH,
          effOpacity,
          overrides,
          dx,
          dy
        );
      } else if (hasFilters) {
        const filteredBuf = renderNodeWithFilters(
          base,
          outW,
          outH,
          docW,
          docH,
          dx,
          dy,
          overrides,
          effLevels,
          effHsb,
          gradMaps
        );
        const blend =
          base.kind === "folder" && base.blendMode === "pass-through"
            ? "normal"
            : base.blendMode;
        blendBufferOnto(out, filteredBuf, blend, effOpacity);
      } else if (base.kind === "folder") {
        const folderBuf = new Uint32Array(total);
        compositeNodeTreeImpl(
          base.children,
          folderBuf,
          outW,
          outH,
          docW,
          docH,
          1,
          overrides,
          dx,
          dy
        );
        applyNodeAdjustments(folderBuf, outW, effLevels, effHsb, gradMaps);
        const folderBlend = base.blendMode === "pass-through" ? "normal" : base.blendMode;
        blendBufferOnto(out, folderBuf, folderBlend, effOpacity);
      } else if (dx !== 0 || dy !== 0 || dimsDiffer) {
        const shiftedBuf = new Uint32Array(total);
        copyLayerIntoPaddedBuffer(base, shiftedBuf, outW, outH, docW, docH, dx, dy);
        applyNodeAdjustments(shiftedBuf, outW, effLevels, effHsb, gradMaps);
        blendBufferOnto(out, shiftedBuf, base.blendMode, effOpacity);
      } else if (hasFilter) {
        const adjBuf = new Uint32Array(base.pixels);
        applyNodeAdjustments(adjBuf, outW, effLevels, effHsb, gradMaps);
        blendBufferOnto(out, adjBuf, base.blendMode, effOpacity);
      } else {
        blendBufferOnto(out, base.pixels, base.blendMode, effOpacity);
      }
      i = j;
      continue;
    }

    // Base has mask/clip children above it: render Base into isolated `baseBuf` first
    let baseBuf: Uint32Array;
    if (hasFilters) {
      baseBuf = new Uint32Array(
        renderNodeWithFilters(
          base,
          outW,
          outH,
          docW,
          docH,
          dx,
          dy,
          overrides,
          effLevels,
          effHsb,
          gradMaps
        )
      );
    } else {
      baseBuf = new Uint32Array(total);
      renderNodeRaw(base, baseBuf, outW, outH, docW, docH, 1, overrides, parentDx, parentDy);
      applyNodeAdjustments(baseBuf, outW, effLevels, effHsb, gradMaps);
    }

    for (const child of maskNodes) {
      const childOv = overrides?.get(child.id);
      const childOpacity =
        childOv?.opacityOverride !== undefined
          ? childOv.opacityOverride
          : child.opacity / 100;
      if (childOv?.hiddenByTimeline || !child.visible || childOpacity <= 0) continue;
      const childBuf = new Uint32Array(total);
      renderNodeRaw(
        child,
        childBuf,
        outW,
        outH,
        docW,
        docH,
        childOpacity,
        overrides,
        parentDx,
        parentDy
      );

      if (child.maskMode === "clip") {
        blendClippedOnto(baseBuf, childBuf, child.blendMode);
      } else if (child.maskMode === "erase" || child.maskMode === "alpha-mask") {
        applyMaskBuffer(baseBuf, childBuf, child.maskMode);
      }
    }

    blendBufferOnto(out, baseBuf, base.blendMode, effOpacity);
    i = j;
  }
}

function renderNodeRaw(
  node: DocumentNode,
  out: Uint32Array,
  outW: number,
  outH: number,
  docW: number,
  docH: number,
  opacityScale: number,
  overrides?: Map<string, TimelineNodeOverride>,
  parentDx = 0,
  parentDy = 0
): void {
  const ov = overrides?.get(node.id);
  const dx = parentDx + (ov?.dx ?? 0);
  const dy = parentDy + (ov?.dy ?? 0);

  if (node.kind === "layer") {
    const src =
      dx !== 0 || dy !== 0 || outW !== docW || outH !== docH
        ? (() => {
            const shifted = new Uint32Array(outW * outH);
            copyLayerIntoPaddedBuffer(node, shifted, outW, outH, docW, docH, dx, dy);
            return shifted;
          })()
        : node.pixels;

    if (opacityScale >= 1) {
      out.set(src);
    } else {
      for (let i = 0; i < out.length; i++) {
        const px = src[i];
        if (px === 0) continue;
        const a = Math.round(((px >>> 24) & 0xff) * opacityScale);
        out[i] = (((a & 0xff) << 24) | (px & 0x00ffffff)) >>> 0;
      }
    }
    return;
  }

  compositeNodeTreeImpl(
    node.children,
    out,
    outW,
    outH,
    docW,
    docH,
    opacityScale,
    overrides,
    dx,
    dy
  );
}

export function applyMaskBuffer(
  dst: Uint32Array,
  mask: Uint32Array,
  mode: "erase" | "alpha-mask"
): void {
  for (let i = 0; i < dst.length; i++) {
    const d = dst[i];
    if (d === 0) continue;
    const da = (d >>> 24) & 0xff;
    const ma = ((mask[i] >>> 24) & 0xff) / 255;
    const nextA =
      mode === "erase"
        ? Math.round(da * (1 - ma))
        : Math.round(da * ma);
    if (nextA <= 0) {
      dst[i] = 0;
    } else {
      dst[i] = (((nextA & 0xff) << 24) | (d & 0x00ffffff)) >>> 0;
    }
  }
}

export function blendClippedOnto(
  base: Uint32Array,
  src: Uint32Array,
  mode: BlendMode
): void {
  for (let i = 0; i < base.length; i++) {
    const d = base[i];
    if (d === 0) continue;
    const s = src[i];
    if (s === 0) continue;

    const da = ((d >>> 24) & 0xff) / 255;
    const sa = (((s >>> 24) & 0xff) / 255) * da;
    if (sa <= 0) continue;

    const dr = d & 0xff;
    const dg = (d >>> 8) & 0xff;
    const db = (d >>> 16) & 0xff;
    const sr = s & 0xff;
    const sg = (s >>> 8) & 0xff;
    const sb = (s >>> 16) & 0xff;

    const [br, bg, bb] = blendRgb(dr, dg, db, sr, sg, sb, mode);
    // Keep base silhouette alpha (`da`), blend color by clipped source alpha
    const mix = Math.min(1, sa / Math.max(0.001, da));
    const outR = Math.round(dr * (1 - mix) + br * mix);
    const outG = Math.round(dg * (1 - mix) + bg * mix);
    const outB = Math.round(db * (1 - mix) + bb * mix);
    base[i] = packRgba(outR, outG, outB, Math.round(da * 255));
  }
}

export function blendBufferOnto(
  dst: Uint32Array,
  src: Uint32Array,
  mode: BlendMode,
  opacityScale: number
): void {
  for (let i = 0; i < dst.length; i++) {
    const s = src[i];
    if (s === 0) continue;
    const d = dst[i];
    dst[i] = blendPackedPixel(d, s, mode, opacityScale);
  }
}

export function blendPackedPixel(
  dst: PackedColor,
  src: PackedColor,
  mode: BlendMode,
  opacityScale = 1
): PackedColor {
  const rawSa = ((src >>> 24) & 0xff) / 255;
  const sa = rawSa * opacityScale;
  if (sa <= 0) return dst;

  if (dst === 0) {
    if (opacityScale >= 1) return src;
    const a = Math.round(sa * 255);
    return (((a & 0xff) << 24) | (src & 0x00ffffff)) >>> 0;
  }

  const sr = src & 0xff;
  const sg = (src >>> 8) & 0xff;
  const sb = (src >>> 16) & 0xff;
  const dr = dst & 0xff;
  const dg = (dst >>> 8) & 0xff;
  const db = (dst >>> 16) & 0xff;
  const da = ((dst >>> 24) & 0xff) / 255;

  const [br, bg, bb] = blendRgb(dr, dg, db, sr, sg, sb, mode);

  // Porter-Duff source-over with blended RGB
  const invSa = 1 - sa;
  const outA = sa + da * invSa;
  if (outA <= 0) return 0;

  // When backdrop has alpha, blend between pure source (where backdrop is empty) and blended color
  const mixR = (1 - da) * sr + da * br;
  const mixG = (1 - da) * sg + da * bg;
  const mixB = (1 - da) * sb + da * bb;

  const outR = Math.round((mixR * sa + dr * da * invSa) / outA);
  const outG = Math.round((mixG * sa + dg * da * invSa) / outA);
  const outB = Math.round((mixB * sa + db * da * invSa) / outA);
  return packRgba(outR, outG, outB, Math.round(outA * 255));
}

export function blendRgb(
  dr: number,
  dg: number,
  db: number,
  sr: number,
  sg: number,
  sb: number,
  mode: BlendMode
): [number, number, number] {
  switch (mode) {
    case "normal":
    case "pass-through":
      return [sr, sg, sb];

    case "multiply":
      return [
        Math.round((dr * sr) / 255),
        Math.round((dg * sg) / 255),
        Math.round((db * sb) / 255),
      ];

    case "darken":
      return [Math.min(dr, sr), Math.min(dg, sg), Math.min(db, sb)];

    case "deep-shadow": {
      // Shift shadows toward source color while preserving dark pixel outlines
      const lum = (0.299 * dr + 0.587 * dg + 0.114 * db) / 255;
      const shadowFactor = 0.25 + 0.75 * lum;
      return [
        clamp255(dr * (sr / 255) * shadowFactor + sr * 0.08 * lum),
        clamp255(dg * (sg / 255) * shadowFactor + sg * 0.08 * lum),
        clamp255(db * (sb / 255) * shadowFactor + sb * 0.08 * lum),
      ];
    }

    case "screen":
      return [
        Math.round(255 - ((255 - dr) * (255 - sr)) / 255),
        Math.round(255 - ((255 - dg) * (255 - sg)) / 255),
        Math.round(255 - ((255 - db) * (255 - sb)) / 255),
      ];

    case "linear-dodge":
      return [
        Math.min(255, dr + sr),
        Math.min(255, dg + sg),
        Math.min(255, db + sb),
      ];

    case "surface-light": {
      // Realistic 2D surface lighting: lifts brightness & tints lit pixels while keeping dark outlines intact
      const baseLum = (0.299 * dr + 0.587 * dg + 0.114 * db) / 255;
      const outlineGuard = Math.min(1, baseLum * 2.2);
      return [
        clamp255(dr + sr * (0.35 + 0.65 * baseLum) * outlineGuard),
        clamp255(dg + sg * (0.35 + 0.65 * baseLum) * outlineGuard),
        clamp255(db + sb * (0.35 + 0.65 * baseLum) * outlineGuard),
      ];
    }

    case "neon": {
      // Shader-like additive bloom with a hot core at high light values
      const sLum = (0.299 * sr + 0.587 * sg + 0.114 * sb) / 255;
      const hotCore = Math.max(0, sLum - 0.55) * 90;
      return [
        clamp255(dr + sr * 1.15 + hotCore),
        clamp255(dg + sg * 1.15 + hotCore),
        clamp255(db + sb * 1.15 + hotCore),
      ];
    }

    case "overlay":
      return [
        overlayChannel(dr, sr),
        overlayChannel(dg, sg),
        overlayChannel(db, sb),
      ];

    case "soft-light":
      return [
        softLightChannel(dr, sr),
        softLightChannel(dg, sg),
        softLightChannel(db, sb),
      ];

    case "color":
      return applyHslColor(dr, dg, db, sr, sg, sb, false);

    case "difference":
      return [Math.abs(dr - sr), Math.abs(dg - sg), Math.abs(db - sb)];

    case "saturation":
      return applyHslColor(dr, dg, db, sr, sg, sb, true);
  }
}

function clamp255(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function overlayChannel(d: number, s: number): number {
  return d < 128
    ? Math.round((2 * d * s) / 255)
    : Math.round(255 - (2 * (255 - d) * (255 - s)) / 255);
}

function softLightChannel(d: number, s: number): number {
  const dn = d / 255;
  const sn = s / 255;
  const res =
    sn <= 0.5
      ? dn - (1 - 2 * sn) * dn * (1 - dn)
      : dn + (2 * sn - 1) * ((dn <= 0.25 ? ((16 * dn - 12) * dn + 4) * dn : Math.sqrt(dn)) - dn);
  return clamp255(res * 255);
}

function applyHslColor(
  dr: number,
  dg: number,
  db: number,
  sr: number,
  sg: number,
  sb: number,
  saturationOnly: boolean
): [number, number, number] {
  const [dh, , dl] = rgbToHsl(dr, dg, db);
  const [sh, ss] = rgbToHsl(sr, sg, sb);
  return hslToRgb(saturationOnly ? dh : sh, ss, dl);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = clamp255(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clamp255(hue2rgb(p, q, h + 1 / 3) * 255),
    clamp255(hue2rgb(p, q, h) * 255),
    clamp255(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

/**
 * Samples the un-adjusted raw pixel at (x, y) before effects.
 * Prefers the active layer (or active folder) when it has a non-transparent
 * pixel at (x, y), and falls back to the topmost visible non-transparent layer
 * in the document so Raw sampling works regardless of which layer is selected.
 */
export function sampleRawLayerPixel(
  nodes: DocumentNode[],
  activeNode: DocumentNode | null,
  width: number,
  height: number,
  x: number,
  y: number
): PackedColor {
  if (x < 0 || y < 0 || x >= width || y >= height) return 0;
  const idx = y * width + x;

  if (activeNode && activeNode.visible && activeNode.kind === "layer") {
    const activePx = activeNode.pixels[idx] ?? 0;
    if (((activePx >>> 24) & 0xff) > 0) return activePx;
  } else if (activeNode && activeNode.visible && activeNode.kind === "folder") {
    const folderPx = findTopmostRawPixel(activeNode.children, idx);
    if (((folderPx >>> 24) & 0xff) > 0) return folderPx;
  }

  return findTopmostRawPixel(nodes, idx);
}

function findTopmostRawPixel(nodes: DocumentNode[], idx: number): PackedColor {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (!node.visible) continue;
    if (node.kind === "layer") {
      const px = node.pixels[idx] ?? 0;
      if (((px >>> 24) & 0xff) > 0) return px;
    } else {
      const found = findTopmostRawPixel(node.children, idx);
      if (((found >>> 24) & 0xff) > 0) return found;
    }
  }
  return 0;
}
