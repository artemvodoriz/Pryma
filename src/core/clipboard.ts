import { invoke } from "@tauri-apps/api/core";
import { compositeNodeTree } from "./blendOps";
import { buildUnifiedLayerBuffer } from "./layerOverscan";
import type { DocumentNode, Rect, TimelineTrack } from "./types";

export type LayerClipboardItem =
  | {
      kind: "node";
      node: DocumentNode;
      tracks: TimelineTrack[];
      sourceWidth: number;
      sourceHeight: number;
    }
  | {
      kind: "pixels";
      name: string;
      pixels: Uint32Array;
      width: number;
      height: number;
    };

export interface DecodedPixelImage {
  width: number;
  height: number;
  pixels: Uint32Array;
}

const PROBE_CACHE_TTL_MS = 2000;

/**
 * Finds the tight bounding box of non-transparent pixels (alpha > 0) in a buffer.
 * Returns null if all pixels are completely transparent.
 */
export function trimOpaquePixelBuffer(
  width: number,
  height: number,
  pixels: Uint32Array
): Rect | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      if (((pixels[rowOffset + x] >>> 24) & 0xff) !== 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX) return null;
  return {
    x: minX,
    y: minY,
    w: maxX - minX + 1,
    h: maxY - minY + 1,
  };
}

/**
 * Shared clipboard manager bridging internal layer/selection copies and OS image clipboard
 * across decoupled modules without direct module-to-module imports.
 */
export class ClipboardManager {
  private internal: LayerClipboardItem | null = null;
  preferInternal = false;
  private cachedSystemProbe: {
    ts: number;
    image: DecodedPixelImage | null;
  } | null = null;

  /**
   * Stores an internal layer, folder, or pixel selection copy and marks internal clipboard preferred.
   */
  setInternal(item: LayerClipboardItem): void {
    this.internal = item;
    this.preferInternal = true;
  }

  getInternal(): LayerClipboardItem | null {
    return this.internal;
  }

  hasInternal(): boolean {
    return this.internal !== null;
  }

  /**
   * Marks OS clipboard preferred when switching away from Pryma and invalidates cached probe.
   */
  onWindowBlur(): void {
    this.preferInternal = false;
    this.cachedSystemProbe = null;
  }

  /**
   * Converts an internal clipboard item into a flat pixel buffer for selection-masked pasting.
   */
  resolveInternalPixels(item: LayerClipboardItem): DecodedPixelImage | null {
    if (item.kind === "pixels") {
      return {
        width: item.width,
        height: item.height,
        pixels: item.pixels,
      };
    }

    if (item.node.kind === "layer") {
      const unified = buildUnifiedLayerBuffer(
        item.node.pixels,
        item.node.overscan,
        item.sourceWidth,
        item.sourceHeight
      );
      return {
        width: unified.width,
        height: unified.height,
        pixels: unified.pixels,
      };
    }

    const total = item.sourceWidth * item.sourceHeight;
    const composited = new Uint32Array(total);
    compositeNodeTree(
      [item.node],
      composited,
      item.sourceWidth,
      item.sourceHeight,
      1
    );
    return {
      width: item.sourceWidth,
      height: item.sourceHeight,
      pixels: composited,
    };
  }

  /**
   * Reads a raw image Blob from the OS clipboard (Tauri backend or Web Clipboard API).
   */
  async readSystemImageBlob(): Promise<Blob | null> {
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      try {
        const b64 = await invoke<string | null>("read_clipboard_image");
        if (b64) {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) {
            bytes[i] = bin.charCodeAt(i);
          }
          return new Blob([bytes], { type: "image/png" });
        }
      } catch {
        // Fall through
      }
      return null;
    }

    if (typeof navigator !== "undefined" && navigator.clipboard?.read) {
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith("image/"));
          if (imgType) {
            return await item.getType(imgType);
          }
        }
      } catch {
        // Ignore clipboard permission errors
      }
    }
    return null;
  }

  /**
   * Decodes an image Blob into a packed ABGR Uint32Array pixel buffer.
   */
  async decodeBlobToPixels(blob: Blob): Promise<DecodedPixelImage | null> {
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Failed to decode pasted image"));
        el.src = url;
      });
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (!w || !h) return null;

      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0);
      const imgData = ctx.getImageData(0, 0, w, h);
      const pixels = new Uint32Array(imgData.data.buffer.slice(0));
      return { width: w, height: h, pixels };
    } catch {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /**
   * Reads and decodes an image from the OS clipboard, using a short-lived cache
   * from recent probes to avoid spawning redundant native reads.
   */
  async readSystemImagePixels(externalBlob?: Blob): Promise<DecodedPixelImage | null> {
    if (externalBlob) {
      return this.decodeBlobToPixels(externalBlob);
    }

    const now = performance.now();
    if (
      this.cachedSystemProbe &&
      now - this.cachedSystemProbe.ts < PROBE_CACHE_TTL_MS
    ) {
      return this.cachedSystemProbe.image;
    }

    const blob = await this.readSystemImageBlob();
    const decoded = blob ? await this.decodeBlobToPixels(blob) : null;
    this.cachedSystemProbe = { ts: performance.now(), image: decoded };
    return decoded;
  }

  /**
   * Encodes the trimmed non-transparent region of a packed ABGR buffer to PNG
   * and writes it to the OS clipboard so external apps (e.g. Photoshop) can paste it.
   */
  async writeSystemImagePixels(
    width: number,
    height: number,
    pixels: Uint32Array
  ): Promise<boolean> {
    const trim = trimOpaquePixelBuffer(width, height, pixels);
    if (!trim) return false;

    const canvas = document.createElement("canvas");
    canvas.width = trim.w;
    canvas.height = trim.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;

    const trimmedPixels = new Uint32Array(trim.w * trim.h);
    for (let y = 0; y < trim.h; y++) {
      const srcStart = (trim.y + y) * width + trim.x;
      trimmedPixels.set(
        pixels.subarray(srcStart, srcStart + trim.w),
        y * trim.w
      );
    }

    const rgba = new Uint8ClampedArray(
      trimmedPixels.buffer,
      trimmedPixels.byteOffset,
      trimmedPixels.byteLength
    );
    ctx.putImageData(new ImageData(rgba, trim.w, trim.h), 0, 0);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/png");
    });
    if (!blob) return false;

    this.cachedSystemProbe = null;

    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      try {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        await invoke("write_clipboard_image", bytes);
        return true;
      } catch {
        // Fall through to Web Clipboard API fallback on unsupported platforms.
      }
    }

    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard?.write &&
      typeof ClipboardItem !== "undefined"
    ) {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({ "image/png": blob }),
        ]);
        return true;
      } catch {
        // Ignore clipboard permission errors.
      }
    }

    return false;
  }

  /**
   * Probes whether an OS clipboard image is available without triggering browser permission prompts.
   */
  async probeSystemImageAvailable(): Promise<boolean> {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return false;
    }
    const img = await this.readSystemImagePixels();
    return img !== null;
  }

  /**
   * Resolves the best available pixel image for pasting into a selection
   * (internal clipboard if preferred, otherwise OS clipboard with internal fallback).
   */
  async resolvePixelsForPaste(externalBlob?: Blob): Promise<DecodedPixelImage | null> {
    if (this.preferInternal && this.internal) {
      return this.resolveInternalPixels(this.internal);
    }

    const osImage = await this.readSystemImagePixels(externalBlob);
    if (osImage) return osImage;

    if (this.internal) {
      return this.resolveInternalPixels(this.internal);
    }
    return null;
  }
}
