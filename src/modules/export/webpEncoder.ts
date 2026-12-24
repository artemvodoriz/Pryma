import { invoke } from "@tauri-apps/api/core";
import {
  uint32ArraysEqual,
  type ExportGifLoopMode,
  type ExportRenderedFrame,
  type PackedColor,
} from "../../core";

export interface WebpEncodeOptions {
  fps: number;
  loop: ExportGifLoopMode;
  transparent: boolean;
  /** Packed opaque ABGR background color composited when `transparent` is false. */
  bgColor?: PackedColor;
}

interface MergedWebpFrame {
  pixels: Uint32Array;
  delayMs: number;
}

function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Merges consecutive identical frames while accumulating exact millisecond durations.
 */
function mergeIdenticalWebpFrames(
  frames: ExportRenderedFrame[],
  fps: number
): MergedWebpFrame[] {
  const safeFps = Math.max(1, Math.min(120, fps));
  const msPerFrame = 1000 / safeFps;

  const grouped: Array<{ pixels: Uint32Array; count: number }> = [];
  for (const frame of frames) {
    const prev = grouped[grouped.length - 1];
    if (prev && uint32ArraysEqual(prev.pixels, frame.pixels)) {
      prev.count += 1;
    } else {
      grouped.push({ pixels: frame.pixels, count: 1 });
    }
  }

  let accMs = 0;
  let emittedMs = 0;
  return grouped.map((g) => {
    accMs += g.count * msPerFrame;
    const totalMs = Math.round(accMs);
    const delayMs = Math.max(1, totalMs - emittedMs);
    emittedMs += delayMs;
    return { pixels: g.pixels, delayMs };
  });
}

function packFramesRgba(
  frames: MergedWebpFrame[],
  width: number,
  height: number,
  transparent: boolean,
  bgColor: PackedColor
): Uint8Array {
  const frameBytes = width * height * 4;
  const out = new Uint8Array(frames.length * frameBytes);
  const bg = bgColor >>> 0;
  const bgR = bg & 0xff;
  const bgG = (bg >>> 8) & 0xff;
  const bgB = (bg >>> 16) & 0xff;

  for (let f = 0; f < frames.length; f++) {
    const pixels = frames[f].pixels;
    const base = f * frameBytes;
    if (transparent) {
      for (let i = 0; i < pixels.length; i++) {
        const px = pixels[i];
        const a = (px >>> 24) & 0xff;
        const o = base + i * 4;
        if (a === 0) {
          // Zero RGB on fully transparent pixels to maximize VP8L compression.
          out[o] = 0;
          out[o + 1] = 0;
          out[o + 2] = 0;
          out[o + 3] = 0;
        } else {
          out[o] = px & 0xff;
          out[o + 1] = (px >>> 8) & 0xff;
          out[o + 2] = (px >>> 16) & 0xff;
          out[o + 3] = a;
        }
      }
    } else {
      for (let i = 0; i < pixels.length; i++) {
        const px = pixels[i];
        const a = (px >>> 24) & 0xff;
        const o = base + i * 4;
        if (a === 255) {
          out[o] = px & 0xff;
          out[o + 1] = (px >>> 8) & 0xff;
          out[o + 2] = (px >>> 16) & 0xff;
        } else if (a === 0) {
          out[o] = bgR;
          out[o + 1] = bgG;
          out[o + 2] = bgB;
        } else {
          const fa = a / 255;
          const inv = 1 - fa;
          out[o] = Math.round((px & 0xff) * fa + bgR * inv);
          out[o + 1] = Math.round(((px >>> 8) & 0xff) * fa + bgG * inv);
          out[o + 2] = Math.round(((px >>> 16) & 0xff) * fa + bgB * inv);
        }
        out[o + 3] = 255;
      }
    }
  }
  return out;
}

/**
 * Encodes one or more rendered frames into lossless WebP bytes (static VP8L
 * for a single frame, animated VP8X/ANIM/ANMF/VP8L for multiple frames).
 */
export async function encodeWebp(
  frames: ExportRenderedFrame[],
  options: WebpEncodeOptions
): Promise<Uint8Array> {
  if (frames.length === 0) {
    throw new Error("No frames to encode");
  }
  const width = frames[0].width;
  const height = frames[0].height;
  const merged = mergeIdenticalWebpFrames(frames, options.fps);
  const bg = (options.bgColor ?? 0xff000000) >>> 0;
  const rawRgba = packFramesRgba(merged, width, height, options.transparent, bg);

  if (isTauriEnv()) {
    const meta = {
      width,
      height,
      loopCount: options.loop === "once" ? 1 : 0,
      transparent: options.transparent,
      bgColor: options.transparent
        ? [0, 0, 0, 0]
        : [bg & 0xff, (bg >>> 8) & 0xff, (bg >>> 16) & 0xff, 255],
      delaysMs: merged.map((m) => m.delayMs),
    };
    const buf = await invoke<ArrayBuffer | Uint8Array>(
      "encode_animated_webp",
      rawRgba,
      {
        headers: {
          "x-pryma-webp-meta": encodeURIComponent(JSON.stringify(meta)),
        },
      }
    );
    return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  }

  // Browser-only fallback supports static single-frame WebP when supported by the engine.
  if (merged.length > 1) {
    throw new Error("Animated WebP export requires the desktop app");
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Failed to acquire 2D canvas context");
  }
  ctx.imageSmoothingEnabled = false;
  ctx.putImageData(
    new ImageData(new Uint8ClampedArray(rawRgba), width, height),
    0,
    0
  );
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/webp", 1)
  );
  if (!blob || blob.type !== "image/webp") {
    throw new Error("WebP encoding is not supported in this browser");
  }
  return new Uint8Array(await blob.arrayBuffer());
}
