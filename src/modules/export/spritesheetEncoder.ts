import type { ExportRenderedFrame } from "../../core";

export interface SpriteSheetGrid {
  cols: number;
  rows: number;
}

export interface SpriteSheetResult {
  bytes: Uint8Array;
  cols: number;
  rows: number;
  width: number;
  height: number;
}

/**
 * Computes the (cols, rows) grid whose total pixel dimensions come closest to
 * a square (`cols * frameW` vs `rows * frameH`) while fitting all `frameCount` frames.
 */
export function computeAutoSquareGrid(
  frameCount: number,
  frameW: number,
  frameH: number,
  spacing = 0
): SpriteSheetGrid {
  const n = Math.max(1, Math.round(frameCount));
  if (n === 1) return { cols: 1, rows: 1 };

  const fw = Math.max(1, frameW);
  const fh = Math.max(1, frameH);
  const gap = Math.max(0, Math.round(spacing));

  let bestCols = n;
  let bestRows = 1;
  let bestRatio = Infinity;
  let bestWaste = Infinity;

  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const atlasW = cols * fw + (cols - 1) * gap;
    const atlasH = rows * fh + (rows - 1) * gap;
    const ratio = atlasW >= atlasH ? atlasW / atlasH : atlasH / atlasW;
    const waste = cols * rows - n;

    const eps = 1e-6;
    if (
      ratio < bestRatio - eps ||
      (Math.abs(ratio - bestRatio) <= eps &&
        (waste < bestWaste || (waste === bestWaste && cols > bestCols)))
    ) {
      bestRatio = ratio;
      bestWaste = waste;
      bestCols = cols;
      bestRows = rows;
    }
  }

  return { cols: bestCols, rows: bestRows };
}

/**
 * Resolves the effective sprite sheet grid, ensuring enough cells for `frameCount`.
 */
export function resolveSpriteSheetGrid(
  mode: "auto" | "custom",
  frameCount: number,
  frameW: number,
  frameH: number,
  customCols: number,
  customRows: number,
  spacing = 0
): SpriteSheetGrid {
  const n = Math.max(1, Math.round(frameCount));
  if (mode === "auto") {
    return computeAutoSquareGrid(n, frameW, frameH, spacing);
  }
  const cols = Math.max(1, Math.round(customCols || 1));
  const minRows = Math.ceil(n / cols);
  const rows = Math.max(minRows, Math.round(customRows || minRows));
  return { cols, rows };
}

/**
 * Encodes a sequence of frames into a lossless PNG sprite sheet with crisp
 * pixel edges (no smoothing).
 */
export async function encodeSpriteSheetPng(
  frames: ExportRenderedFrame[],
  options: {
    mode: "auto" | "custom";
    cols: number;
    rows: number;
    spacing: number;
  }
): Promise<SpriteSheetResult> {
  if (frames.length === 0) {
    throw new Error("No frames to encode");
  }
  const fw = frames[0].width;
  const fh = frames[0].height;
  const gap = Math.max(0, Math.round(options.spacing));
  const { cols, rows } = resolveSpriteSheetGrid(
    options.mode,
    frames.length,
    fw,
    fh,
    options.cols,
    options.rows,
    gap
  );

  const width = cols * fw + (cols - 1) * gap;
  const height = rows * fh + (rows - 1) * gap;
  const atlas = new Uint32Array(width * height);

  for (let idx = 0; idx < frames.length; idx++) {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const ox = col * (fw + gap);
    const oy = row * (fh + gap);
    const src = frames[idx].pixels;
    for (let y = 0; y < fh; y++) {
      const srcRow = y * fw;
      const dstRow = (oy + y) * width + ox;
      atlas.set(src.subarray(srcRow, srcRow + fw), dstRow);
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Failed to acquire 2D canvas context");
  }
  ctx.imageSmoothingEnabled = false;
  const clamped = new Uint8ClampedArray(atlas.buffer);
  ctx.putImageData(new ImageData(clamped, width, height), 0, 0);

  const bytes = await canvasToPngBytes(canvas);
  return { bytes, cols, rows, width, height };
}

export async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/png")
  );
  if (!blob) {
    throw new Error("Failed to encode PNG");
  }
  return new Uint8Array(await blob.arrayBuffer());
}
