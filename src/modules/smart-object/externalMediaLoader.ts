import { invoke } from "@tauri-apps/api/core";
import type { SmartObjectFormat } from "../../core";
import { decodeGifFrames, type DecodedMedia } from "./gifDecoder";

export function detectSmartObjectFormat(filePath: string): SmartObjectFormat | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".pryma")) return "pryma";
  if (lower.endsWith(".png")) return "png";
  if (lower.endsWith(".webp")) return "webp";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "jpg";
  if (lower.endsWith(".gif")) return "gif";
  return null;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function readBinaryFile(path: string): Promise<Uint8Array> {
  const raw = await invoke<ArrayBuffer>("read_pryma_file", { path });
  return new Uint8Array(raw);
}

export async function statFile(
  path: string
): Promise<{ modifiedMs: number; size: number } | null> {
  if (!isTauriRuntime()) return null;
  const res = await invoke<{ modified_ms: number; size: number } | null>(
    "stat_file",
    { path }
  );
  if (!res) return null;
  return { modifiedMs: res.modified_ms, size: res.size };
}

export function decodeWebpPacket(packet: Uint8Array): DecodedMedia {
  if (packet.byteLength < 16) {
    throw new Error("Invalid WebP decoder packet");
  }
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const frameCount = Math.max(1, view.getUint32(8, true));
  const pixelCount = width * height;
  const rgbaLen = pixelCount * 4;

  const frames: DecodedMedia["frames"] = [];
  let offset = 16;
  for (let i = 0; i < frameCount; i++) {
    if (offset + 4 + rgbaLen > packet.byteLength) break;
    const delayMs = view.getUint32(offset, true);
    offset += 4;
    const slice = packet.slice(offset, offset + rgbaLen);
    offset += rgbaLen;
    frames.push({
      pixels: new Uint32Array(slice.buffer),
      delayMs: delayMs > 0 ? delayMs : 100,
    });
  }

  if (frames.length === 0) {
    throw new Error("WebP packet contained no frames");
  }
  const avgDelay =
    frames.reduce((acc, f) => acc + Math.max(10, f.delayMs), 0) / frames.length;
  const fps = Math.max(1, Math.min(120, Math.round(1000 / avgDelay)));
  return { width, height, frames, fps };
}

async function decodeStaticImageBytes(
  bytes: Uint8Array,
  mimeType: string
): Promise<DecodedMedia> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Failed to decode image (${mimeType})`));
      el.src = url;
    });
    const w = Math.max(1, img.naturalWidth);
    const h = Math.max(1, img.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable");
    ctx.drawImage(img, 0, 0);
    const imgData = ctx.getImageData(0, 0, w, h);
    const pixels = new Uint32Array(imgData.data.buffer.slice(0));
    return {
      width: w,
      height: h,
      frames: [{ pixels, delayMs: 100 }],
      fps: 12,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function loadExternalRasterMedia(
  path: string,
  format: Exclude<SmartObjectFormat, "pryma">
): Promise<DecodedMedia> {
  if (format === "webp" && isTauriRuntime()) {
    const raw = await invoke<ArrayBuffer>("decode_webp_frames", { path });
    return decodeWebpPacket(new Uint8Array(raw));
  }
  const bytes = await readBinaryFile(path);
  if (format === "gif") {
    return decodeGifFrames(bytes);
  }
  const mime =
    format === "png"
      ? "image/png"
      : format === "webp"
        ? "image/webp"
        : "image/jpeg";
  return decodeStaticImageBytes(bytes, mime);
}

export function extractFileNameBase(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? "Smart Object";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

export function getDirName(path: string): string {
  const norm = path.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(0, idx) : "";
}
