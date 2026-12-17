import { packRgba, type PackedColor, type ReferenceItem } from "./types";

interface CachedRefPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

const refPixelCache = new Map<string, CachedRefPixels | "loading">();

function getRefPixels(
  dataUrl: string,
  onReady?: () => void
): CachedRefPixels | null {
  const cached = refPixelCache.get(dataUrl);
  if (cached && cached !== "loading") return cached;
  if (cached === "loading") return null;

  refPixelCache.set(dataUrl, "loading");
  const img = new Image();
  img.onload = () => {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (w > 0 && h > 0) {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, w, h);
        refPixelCache.set(dataUrl, { width: w, height: h, data: imgData.data });
        if (refPixelCache.size > 64) {
          const firstKey = refPixelCache.keys().next().value;
          if (firstKey !== undefined) refPixelCache.delete(firstKey);
        }
        onReady?.();
        return;
      }
    }
    refPixelCache.delete(dataUrl);
  };
  img.onerror = () => {
    refPixelCache.delete(dataUrl);
  };
  img.src = dataUrl;
  return null;
}

/**
 * Samples the topmost visible placed reference image at document coordinates (docX, docY),
 * accounting for position, size, rotation, skew, flip, and opacity.
 * Returns packed ABGR uint32 (0 if no opaque reference pixel hits the point).
 */
export function sampleReferenceColorAt(
  references: ReferenceItem[],
  docX: number,
  docY: number,
  onImageReady?: () => void
): PackedColor {
  for (let i = references.length - 1; i >= 0; i--) {
    const ref = references[i];
    if (!ref.placed || !ref.visible || ref.opacity <= 0) continue;
    if (ref.width <= 0 || ref.height <= 0) continue;

    const cx = ref.x + ref.width / 2;
    const cy = ref.y + ref.height / 2;
    const dx = docX - cx;
    const dy = docY - cy;

    let rx = dx;
    let ry = dy;
    if (ref.angleDeg !== 0) {
      const rad = (-ref.angleDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      rx = dx * cos - dy * sin;
      ry = dx * sin + dy * cos;
    }

    let sx = rx;
    let sy = ry;
    if (ref.skewXDeg !== 0 || ref.skewYDeg !== 0) {
      const shX = Math.tan((ref.skewXDeg * Math.PI) / 180);
      const shY = Math.tan((ref.skewYDeg * Math.PI) / 180);
      const det = 1 - shX * shY;
      if (Math.abs(det) < 1e-6) continue;
      sx = (rx - shX * ry) / det;
      sy = (-shY * rx + ry) / det;
    }

    const lx = ref.flipX ? -sx : sx;
    const ly = ref.flipY ? -sy : sy;

    const u = (lx + ref.width / 2) / ref.width;
    const v = (ly + ref.height / 2) / ref.height;
    if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;

    const pixels = getRefPixels(ref.dataUrl, onImageReady);
    if (!pixels) continue;

    const ix = Math.min(pixels.width - 1, Math.max(0, Math.floor(u * pixels.width)));
    const iy = Math.min(pixels.height - 1, Math.max(0, Math.floor(v * pixels.height)));
    const idx = (iy * pixels.width + ix) * 4;
    const r = pixels.data[idx];
    const g = pixels.data[idx + 1];
    const b = pixels.data[idx + 2];
    const a = pixels.data[idx + 3];
    const effAlpha = Math.round(a * Math.max(0, Math.min(1, ref.opacity / 100)));
    if (effAlpha === 0) continue;

    return packRgba(r, g, b, effAlpha);
  }
  return 0;
}
