export const COMP_NONE = 0;
export const COMP_DEFLATE = 1;
export const COMP_GZIP = 2;
export const FILTER_NONE = 0;
export const FILTER_SUB = 1;

export interface CompressedPixelBlob {
  origW: number;
  origH: number;
  trimX: number;
  trimY: number;
  trimW: number;
  trimH: number;
  filterType: number;
  compMethod: number;
  compressed: Uint8Array;
  hash: number;
}

export function hashUint32Array(arr: Uint32Array): number {
  let hash = 0x811c9dc5;
  const len = arr.length;
  // Sample step for very large buffers while still hashing length and endpoints;
  // exact equality is always verified on bucket hit.
  const step = len > 65536 ? Math.floor(len / 4096) : 1;
  for (let i = 0; i < len; i += step) {
    hash ^= arr[i];
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= len;
  return hash >>> 0;
}

export function uint32ArraysEqual(a: Uint32Array, b: Uint32Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function detectCompressionMethod(): number {
  if (typeof CompressionStream === "undefined") return COMP_NONE;
  try {
    new CompressionStream("deflate");
    return COMP_DEFLATE;
  } catch {
    return COMP_GZIP;
  }
}

export async function compressBytes(
  data: Uint8Array,
  method: number
): Promise<Uint8Array> {
  if (method === COMP_NONE || data.byteLength === 0) return data;
  const format = method === COMP_DEFLATE ? "deflate" : "gzip";
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const stream = new Blob([copy])
    .stream()
    .pipeThrough(new CompressionStream(format));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

export async function decompressBytes(
  data: Uint8Array,
  method: number
): Promise<Uint8Array> {
  if (method === COMP_NONE || data.byteLength === 0) return data;
  const format = method === COMP_DEFLATE ? "deflate" : "gzip";
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const stream = new Blob([copy])
    .stream()
    .pipeThrough(new DecompressionStream(format));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Compresses a Uint32Array pixel buffer losslessly using transparent-margin
 * trimming, PNG Sub scanline filtering, and deflate/gzip compression.
 */
export async function encodePixelBlob(
  pixels: Uint32Array,
  origW: number,
  origH: number,
  compMethod = detectCompressionMethod()
): Promise<CompressedPixelBlob> {
  const hash = hashUint32Array(pixels);
  if (origW <= 0 || origH <= 0 || pixels.length === 0) {
    return {
      origW,
      origH,
      trimX: 0,
      trimY: 0,
      trimW: 0,
      trimH: 0,
      filterType: FILTER_NONE,
      compMethod,
      compressed: new Uint8Array(0),
      hash,
    };
  }

  let minX = origW;
  let minY = origH;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < origH; y++) {
    const rowOff = y * origW;
    for (let x = 0; x < origW; x++) {
      if (pixels[rowOff + x] !== 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return {
      origW,
      origH,
      trimX: 0,
      trimY: 0,
      trimW: 0,
      trimH: 0,
      filterType: FILTER_NONE,
      compMethod,
      compressed: new Uint8Array(0),
      hash,
    };
  }

  const trimX = minX;
  const trimY = minY;
  const trimW = maxX - minX + 1;
  const trimH = maxY - minY + 1;
  const rowBytes = trimW * 4;
  const filtered = new Uint8Array(trimH * rowBytes);
  const srcBytes = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);

  for (let y = 0; y < trimH; y++) {
    const srcRow = ((trimY + y) * origW + trimX) * 4;
    const dstRow = y * rowBytes;
    filtered[dstRow] = srcBytes[srcRow];
    filtered[dstRow + 1] = srcBytes[srcRow + 1];
    filtered[dstRow + 2] = srcBytes[srcRow + 2];
    filtered[dstRow + 3] = srcBytes[srcRow + 3];
    for (let b = 4; b < rowBytes; b++) {
      filtered[dstRow + b] = (srcBytes[srcRow + b] - srcBytes[srcRow + b - 4]) & 0xff;
    }
  }

  const compressed = await compressBytes(filtered, compMethod);
  return {
    origW,
    origH,
    trimX,
    trimY,
    trimW,
    trimH,
    filterType: FILTER_SUB,
    compMethod,
    compressed,
    hash,
  };
}

export async function decodePixelBlob(
  raw: {
    origW: number;
    origH: number;
    trimX: number;
    trimY: number;
    trimW: number;
    trimH: number;
    filterType: number;
    payload: Uint8Array;
  },
  compMethod: number
): Promise<Uint32Array> {
  const out = new Uint32Array(Math.max(0, raw.origW * raw.origH));
  if (raw.trimW <= 0 || raw.trimH <= 0 || raw.payload.byteLength === 0) {
    return out;
  }

  const decompressed = await decompressBytes(raw.payload, compMethod);
  const rowBytes = raw.trimW * 4;
  const dstBytes = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);

  if (raw.filterType === FILTER_SUB) {
    for (let y = 0; y < raw.trimH; y++) {
      const srcRow = y * rowBytes;
      const dstRow = ((raw.trimY + y) * raw.origW + raw.trimX) * 4;
      dstBytes[dstRow] = decompressed[srcRow];
      dstBytes[dstRow + 1] = decompressed[srcRow + 1];
      dstBytes[dstRow + 2] = decompressed[srcRow + 2];
      dstBytes[dstRow + 3] = decompressed[srcRow + 3];
      for (let b = 4; b < rowBytes; b++) {
        dstBytes[dstRow + b] =
          (decompressed[srcRow + b] + dstBytes[dstRow + b - 4]) & 0xff;
      }
    }
  } else {
    for (let y = 0; y < raw.trimH; y++) {
      const srcRow = y * rowBytes;
      const dstRow = ((raw.trimY + y) * raw.origW + raw.trimX) * 4;
      dstBytes.set(decompressed.subarray(srcRow, srcRow + rowBytes), dstRow);
    }
  }

  return out;
}
