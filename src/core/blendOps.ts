import {
  packRgba,
  type BlendMode,
  type DocumentNode,
  type HsbEffect,
  type LayerNode,
  type LevelsEffect,
  type MaskMode,
  type PackedColor,
} from "./types";
import { buildUnifiedLayerBuffer } from "./layerOverscan";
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
  const total = width * height;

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
      renderNodeRaw(base, maskBuf, width, height, effOpacity, overrides, parentDx, parentDy);
      applyMaskBuffer(out, maskBuf, base.maskMode);
      i = j;
      continue;
    }

    const effLevels = baseOv?.levelsOverride ?? base.levels;
    const hasLevels = Boolean(effLevels && !isDefaultLevels(effLevels));
    const effHsb = baseOv?.hsbOverride ?? base.hsb;
    const hasHsb = Boolean(effHsb && !isDefaultHsb(effHsb));
    const hasFilter = hasLevels || hasHsb;

    if (maskNodes.length === 0) {
      // Simple node without mask children above it
      if (base.kind === "folder" && base.blendMode === "pass-through" && !hasFilter) {
        compositeNodeTree(base.children, out, width, height, effOpacity, overrides, dx, dy);
      } else if (base.kind === "folder") {
        const folderBuf = new Uint32Array(total);
        compositeNodeTree(base.children, folderBuf, width, height, 1, overrides, dx, dy);
        if (hasLevels) applyLevelsToBuffer(folderBuf, effLevels);
        if (hasHsb) applyHsbToBuffer(folderBuf, effHsb);
        const folderBlend = base.blendMode === "pass-through" ? "normal" : base.blendMode;
        blendBufferOnto(out, folderBuf, folderBlend, effOpacity);
      } else if (dx !== 0 || dy !== 0) {
        const shiftedBuf = new Uint32Array(total);
        shiftLayerInto(base, shiftedBuf, width, height, dx, dy);
        if (hasLevels) applyLevelsToBuffer(shiftedBuf, effLevels);
        if (hasHsb) applyHsbToBuffer(shiftedBuf, effHsb);
        blendBufferOnto(out, shiftedBuf, base.blendMode, effOpacity);
      } else if (hasFilter) {
        const adjBuf = new Uint32Array(base.pixels);
        if (hasLevels) applyLevelsToBuffer(adjBuf, effLevels);
        if (hasHsb) applyHsbToBuffer(adjBuf, effHsb);
        blendBufferOnto(out, adjBuf, base.blendMode, effOpacity);
      } else {
        blendBufferOnto(out, base.pixels, base.blendMode, effOpacity);
      }
      i = j;
      continue;
    }

    // Base has mask/clip children above it: render Base into isolated `baseBuf` first
    const baseBuf = new Uint32Array(total);
    renderNodeRaw(base, baseBuf, width, height, 1, overrides, parentDx, parentDy);
    if (hasLevels) {
      applyLevelsToBuffer(baseBuf, effLevels);
    }
    if (hasHsb) {
      applyHsbToBuffer(baseBuf, effHsb);
    }

    for (const child of maskNodes) {
      const childOv = overrides?.get(child.id);
      const childOpacity =
        childOv?.opacityOverride !== undefined
          ? childOv.opacityOverride
          : child.opacity / 100;
      if (childOv?.hiddenByTimeline || !child.visible || childOpacity <= 0) continue;
      const childBuf = new Uint32Array(total);
      renderNodeRaw(child, childBuf, width, height, childOpacity, overrides, parentDx, parentDy);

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

function shiftLayerInto(
  layer: LayerNode,
  dst: Uint32Array,
  width: number,
  height: number,
  dx: number,
  dy: number
): void {
  if (!layer.overscan) {
    shiftBufferInto(layer.pixels, dst, width, height, dx, dy);
    return;
  }
  const u = buildUnifiedLayerBuffer(layer.pixels, layer.overscan, width, height);
  const startX = u.minX + dx;
  const startY = u.minY + dy;
  for (let y = 0; y < height; y++) {
    const uy = y - startY;
    if (uy < 0 || uy >= u.height) continue;
    const srcRow = uy * u.width;
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      const ux = x - startX;
      if (ux >= 0 && ux < u.width) {
        dst[dstRow + x] = u.pixels[srcRow + ux];
      }
    }
  }
}

function shiftBufferInto(
  src: Uint32Array,
  dst: Uint32Array,
  width: number,
  height: number,
  dx: number,
  dy: number
): void {
  const startY = Math.max(0, dy);
  const endY = Math.min(height, height + dy);
  const startX = Math.max(0, dx);
  const endX = Math.min(width, width + dx);

  for (let y = startY; y < endY; y++) {
    const srcRow = (y - dy) * width;
    const dstRow = y * width;
    for (let x = startX; x < endX; x++) {
      dst[dstRow + x] = src[srcRow + (x - dx)];
    }
  }
}

function renderNodeRaw(
  node: DocumentNode,
  out: Uint32Array,
  width: number,
  height: number,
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
      dx !== 0 || dy !== 0
        ? (() => {
            const shifted = new Uint32Array(width * height);
            shiftLayerInto(node, shifted, width, height, dx, dy);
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

  compositeNodeTree(node.children, out, width, height, opacityScale, overrides, dx, dy);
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

function blendRgb(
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
