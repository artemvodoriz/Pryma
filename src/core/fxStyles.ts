import {
  packRgba,
  type BlendMode,
  type LayerFxItem,
  type OutlineStyle,
  type OverlayStyle,
  type PackedColor,
  type ShadowGlowStyle,
} from "./types";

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

/**
 * Computes minimum Euclidean distance to a matching pixel (predicate == true)
 * within `maxRadius`, returning `maxRadius + 1` if none is found.
 */
function computeMinDistanceMask(
  srcAlpha: Uint8Array,
  w: number,
  h: number,
  matchOpaque: boolean,
  maxRadius: number
): Float32Array {
  const dist = new Float32Array(w * h);
  const inf = maxRadius + 2;
  const rCeil = Math.ceil(maxRadius);

  // Fast 4-connected path for 1px crisp pixel-art outline
  const useManhattan1 = maxRadius === 1;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      const isOpaque = srcAlpha[idx] > 0;
      if (isOpaque === matchOpaque) {
        dist[idx] = 0;
        continue;
      }

      if (useManhattan1) {
        const hit =
          (x > 0 && (srcAlpha[idx - 1] > 0) === matchOpaque) ||
          (x + 1 < w && (srcAlpha[idx + 1] > 0) === matchOpaque) ||
          (y > 0 && (srcAlpha[idx - w] > 0) === matchOpaque) ||
          (y + 1 < h && (srcAlpha[idx + w] > 0) === matchOpaque) ||
          (!matchOpaque && (x === 0 || y === 0 || x === w - 1 || y === h - 1));
        dist[idx] = hit ? 1 : inf;
        continue;
      }

      let bestSq = inf * inf;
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
          if ((srcAlpha[sRow + sx] > 0) !== matchOpaque) continue;
          const dx = sx - x;
          const dSq = dx * dx + dySq;
          if (dSq < bestSq) bestSq = dSq;
        }
      }
      dist[idx] = Math.sqrt(bestSq);
    }
  }
  return dist;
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
  const size = Math.max(1, Math.min(32, Math.round(params.size)));
  const opacity = Math.max(0, Math.min(1, params.opacity / 100));
  if (opacity <= 0 || w <= 0 || h <= 0) return;

  const sr = params.color & 0xff;
  const sg = (params.color >>> 8) & 0xff;
  const sb = (params.color >>> 16) & 0xff;
  const crisp = params.pixelMode === "crisp";

  const total = w * h;
  const srcAlpha = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    srcAlpha[i] = (buf[i] >>> 24) & 0xff;
  }

  const outSize =
    params.position === "outside"
      ? size
      : params.position === "center"
        ? Math.ceil(size * 0.5)
        : 0;
  const inSize =
    params.position === "inside"
      ? size
      : params.position === "center"
        ? Math.max(size === 1 ? 0 : 1, Math.floor(size * 0.5))
        : 0;

  const outDist =
    outSize > 0 ? computeMinDistanceMask(srcAlpha, w, h, true, outSize) : null;
  const inDist =
    inSize > 0 ? computeMinDistanceMask(srcAlpha, w, h, false, inSize) : null;

  for (let i = 0; i < total; i++) {
    const px = buf[i];
    const da = srcAlpha[i] / 255;

    if (outDist && outDist[i] > 0 && outDist[i] <= outSize + (crisp ? 0 : 0.5)) {
      const cov = crisp
        ? 1
        : Math.max(0, Math.min(1, outSize + 0.5 - outDist[i]));
      const strokeA = cov * opacity;
      if (strokeA > 0) {
        if (da <= 0) {
          buf[i] = packRgba(sr, sg, sb, clampByte(strokeA * 255));
        } else {
          // Draw outline underneath semi-transparent source pixels
          const under = packRgba(sr, sg, sb, clampByte(strokeA * 255));
          buf[i] = compositeSourceOver(
            under,
            px & 0xff,
            (px >>> 8) & 0xff,
            (px >>> 16) & 0xff,
            da,
            "normal",
            blendRgb
          );
        }
      }
    }

    if (inDist && da > 0 && inDist[i] > 0 && inDist[i] <= inSize + (crisp ? 0 : 0.5)) {
      const cov = crisp
        ? 1
        : Math.max(0, Math.min(1, inSize + 0.5 - inDist[i]));
      const strokeA = cov * opacity * da;
      if (strokeA > 0) {
        buf[i] = compositeSourceOver(buf[i], sr, sg, sb, strokeA, "normal", blendRgb);
      }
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
  const opacity = Math.max(0, Math.min(1, params.opacity / 100));
  if (opacity <= 0 || w <= 0 || h <= 0) return;

  const mode = params.blendMode;

  if (params.mode === "solid") {
    const sr = params.color & 0xff;
    const sg = (params.color >>> 8) & 0xff;
    const sb = (params.color >>> 16) & 0xff;
    for (let i = 0; i < buf.length; i++) {
      const px = buf[i];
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
      buf[i] = ((px & 0xff000000) | (clampByte(outB) << 16) | (clampByte(outG) << 8) | clampByte(outR)) >>> 0;
    }
    return;
  }

  // Gradient mode: project over opaque content bounds for tight sprite alignment
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if ((buf[row + x] >>> 24) > 0) {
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
  const halfSpan =
    Math.max(1, (Math.abs(dirX) * (maxX - minX) + Math.abs(dirY) * (maxY - minY)) * 0.5);

  for (let y = minY; y <= maxY; y++) {
    const row = y * w;
    for (let x = minX; x <= maxX; x++) {
      const idx = row + x;
      const px = buf[idx];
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
      buf[idx] = ((px & 0xff000000) | (clampByte(outB) << 16) | (clampByte(outG) << 8) | clampByte(outR)) >>> 0;
    }
  }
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
        const a = ((buf[sy * w + sx] >>> 24) & 0xff) / 255;
        mask[row + x] = isInner ? 1 - a : a;
      }
    }
  }

  if (spread > 0) mask = dilateAlphaMask(mask, w, h, spread);
  if (blur > 0) mask = blurAlphaMask(mask, w, h, blur);

  if (isInner) {
    for (let i = 0; i < total; i++) {
      const px = buf[i];
      if (px === 0) continue;
      const da = ((px >>> 24) & 0xff) / 255;
      const effA = mask[i] * opacity * da;
      if (effA <= 0) continue;
      buf[i] = compositeSourceOver(px, sr, sg, sb, effA, params.blendMode, blendRgb);
    }
    return;
  }

  // Outer mode: draw shadow/glow underneath existing pixels
  for (let i = 0; i < total; i++) {
    const effA = mask[i] * opacity;
    if (effA <= 1 / 510) continue;
    const under = packRgba(sr, sg, sb, clampByte(effA * 255));
    const px = buf[i];
    if (px === 0) {
      buf[i] = under;
    } else {
      buf[i] = compositeSourceOver(
        under,
        px & 0xff,
        (px >>> 8) & 0xff,
        (px >>> 16) & 0xff,
        ((px >>> 24) & 0xff) / 255,
        "normal",
        blendRgb
      );
    }
  }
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
 * Applies all enabled style items in stack order to `buf`.
 */
export function applyNodeStyles(
  buf: Uint32Array,
  w: number,
  h: number,
  fx: LayerFxItem[] | undefined | null,
  blendRgb: BlendRgbFn,
  sampleGradient: SampleGradientFn
): void {
  if (!fx || fx.length === 0) return;
  for (const item of fx) {
    if (item.enabled && item.category === "style") {
      applyStyleItem(buf, w, h, item, blendRgb, sampleGradient);
    }
  }
}
