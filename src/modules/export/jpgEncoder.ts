import type { ExportRenderedFrame, PackedColor } from "../../core";

export interface JpgEncodeOptions {
  /** JPEG compression quality in the range 1..100. */
  quality: number;
  /** Opaque packed ABGR background matte color composited under transparent pixels. */
  bgColor: PackedColor;
}

/**
 * Encodes a single rendered frame buffer into JPEG bytes, compositing
 * transparency over `options.bgColor` because JPEG does not support alpha.
 */
export async function encodeFrameJpg(
  frame: ExportRenderedFrame,
  options: JpgEncodeOptions
): Promise<Uint8Array> {
  const { width, height, pixels } = frame;
  const quality = Math.max(1, Math.min(100, Math.round(options.quality))) / 100;
  const bg = options.bgColor >>> 0;
  const bgR = bg & 0xff;
  const bgG = (bg >>> 8) & 0xff;
  const bgB = (bg >>> 16) & 0xff;

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < pixels.length; i++) {
    const px = pixels[i];
    const a = (px >>> 24) & 0xff;
    const o = i * 4;
    if (a === 255) {
      rgba[o] = px & 0xff;
      rgba[o + 1] = (px >>> 8) & 0xff;
      rgba[o + 2] = (px >>> 16) & 0xff;
    } else if (a === 0) {
      rgba[o] = bgR;
      rgba[o + 1] = bgG;
      rgba[o + 2] = bgB;
    } else {
      const fa = a / 255;
      const inv = 1 - fa;
      rgba[o] = Math.round((px & 0xff) * fa + bgR * inv);
      rgba[o + 1] = Math.round(((px >>> 8) & 0xff) * fa + bgG * inv);
      rgba[o + 2] = Math.round(((px >>> 16) & 0xff) * fa + bgB * inv);
    }
    rgba[o + 3] = 255;
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Failed to acquire 2D canvas context");
  }
  ctx.imageSmoothingEnabled = false;
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/jpeg", quality)
  );
  if (!blob || blob.type !== "image/jpeg") {
    throw new Error("Failed to encode JPEG");
  }
  return new Uint8Array(await blob.arrayBuffer());
}
