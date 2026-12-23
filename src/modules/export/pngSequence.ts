import type { ExportRenderedFrame } from "../../core";
import { canvasToPngBytes } from "./spritesheetEncoder";

/**
 * Encodes a single rendered frame buffer into lossless PNG bytes.
 */
export async function encodeFramePng(
  frame: ExportRenderedFrame
): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Failed to acquire 2D canvas context");
  }
  ctx.imageSmoothingEnabled = false;
  // Copy into a fresh buffer so ImageData never mutates frame.pixels.
  const copy = new Uint32Array(frame.pixels);
  ctx.putImageData(
    new ImageData(new Uint8ClampedArray(copy.buffer), frame.width, frame.height),
    0,
    0
  );
  return canvasToPngBytes(canvas);
}

/**
 * Formats a 1-based PNG sequence filename such as `Hero_0001.png`.
 */
export function formatSequenceFileName(
  baseName: string,
  index0: number,
  totalFrames: number
): string {
  const digits = Math.max(4, String(Math.max(1, totalFrames)).length);
  const num = String(index0 + 1).padStart(digits, "0");
  return `${baseName}_${num}.png`;
}
