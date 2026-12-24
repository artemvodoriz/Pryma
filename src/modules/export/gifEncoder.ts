import { uint32ArraysEqual, type ExportGifLoopMode, type ExportRenderedFrame } from "../../core";

export interface GifEncodeOptions {
  fps: number;
  loop: ExportGifLoopMode;
  transparent: boolean;
  /** Packed ABGR background color composited under semi-transparent pixels when `transparent` is false. */
  bgColor?: number;
}

class ByteWriter {
  private buf: number[] = [];

  byte(v: number): void {
    this.buf.push(v & 0xff);
  }

  u16(v: number): void {
    this.buf.push(v & 0xff, (v >>> 8) & 0xff);
  }

  ascii(str: string): void {
    for (let i = 0; i < str.length; i++) {
      this.buf.push(str.charCodeAt(i) & 0xff);
    }
  }

  bytes(arr: Uint8Array | number[]): void {
    for (let i = 0; i < arr.length; i++) {
      this.buf.push(arr[i] & 0xff);
    }
  }

  toUint8Array(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

interface ColorEntry {
  r: number;
  g: number;
  b: number;
  count: number;
}

interface MergedFrame {
  pixels: Uint32Array;
  delayCs: number;
}

function mergeIdenticalFrames(
  frames: ExportRenderedFrame[],
  fps: number
): MergedFrame[] {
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

  // Convert cumulative timeline duration into 1/100s units to prevent FPS drift.
  let accMs = 0;
  let accCs = 0;
  return grouped.map((g) => {
    accMs += g.count * msPerFrame;
    const targetCs = Math.round(accMs / 10);
    const delayCs = Math.max(2, targetCs - accCs);
    accCs += delayCs;
    return { pixels: g.pixels, delayCs };
  });
}

function opaqueRgbKey(
  px: number,
  transparent: boolean,
  bgR: number,
  bgG: number,
  bgB: number
): number | null {
  const a = (px >>> 24) & 0xff;
  if (transparent) {
    if (a < 128) return null;
    return px & 0x00ffffff;
  }
  if (a === 0) return ((bgB << 16) | (bgG << 8) | bgR) >>> 0;
  if (a === 255) return px & 0x00ffffff;
  const inv = 1 - a / 255;
  const fa = a / 255;
  const r = Math.round((px & 0xff) * fa + bgR * inv);
  const g = Math.round(((px >>> 8) & 0xff) * fa + bgG * inv);
  const b = Math.round(((px >>> 16) & 0xff) * fa + bgB * inv);
  return ((b << 16) | (g << 8) | r) >>> 0;
}

function medianCut(colors: ColorEntry[], maxColors: number): Array<[number, number, number]> {
  if (colors.length <= maxColors) {
    return colors.map((c) => [c.r, c.g, c.b]);
  }

  const boxes: ColorEntry[][] = [colors];
  while (boxes.length < maxColors) {
    let splitIdx = -1;
    let bestScore = -1;
    let splitChannel: 0 | 1 | 2 = 0;

    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.length <= 1) continue;
      let minR = 255, maxR = 0;
      let minG = 255, maxG = 0;
      let minB = 255, maxB = 0;
      for (const c of box) {
        if (c.r < minR) minR = c.r;
        if (c.r > maxR) maxR = c.r;
        if (c.g < minG) minG = c.g;
        if (c.g > maxG) maxG = c.g;
        if (c.b < minB) minB = c.b;
        if (c.b > maxB) maxB = c.b;
      }
      const rSpan = maxR - minR;
      const gSpan = maxG - minG;
      const bSpan = maxB - minB;
      const maxSpan = Math.max(rSpan, gSpan, bSpan);
      if (maxSpan > bestScore) {
        bestScore = maxSpan;
        splitIdx = i;
        splitChannel = rSpan >= gSpan && rSpan >= bSpan ? 0 : gSpan >= bSpan ? 1 : 2;
      }
    }

    if (splitIdx === -1) break;
    const box = boxes.splice(splitIdx, 1)[0];
    box.sort((a, b) =>
      splitChannel === 0 ? a.r - b.r : splitChannel === 1 ? a.g - b.g : a.b - b.b
    );

    let total = 0;
    for (const c of box) total += c.count;
    const half = total / 2;
    let acc = 0;
    let cut = 1;
    for (let i = 0; i < box.length - 1; i++) {
      acc += box[i].count;
      if (acc >= half) {
        cut = i + 1;
        break;
      }
    }
    boxes.push(box.slice(0, cut), box.slice(cut));
  }

  return boxes.map((box) => {
    let sumR = 0, sumG = 0, sumB = 0, weight = 0;
    for (const c of box) {
      sumR += c.r * c.count;
      sumG += c.g * c.count;
      sumB += c.b * c.count;
      weight += c.count;
    }
    if (weight === 0) return [0, 0, 0];
    return [
      Math.round(sumR / weight),
      Math.round(sumG / weight),
      Math.round(sumB / weight),
    ];
  });
}

function buildPalette(
  frames: MergedFrame[],
  transparent: boolean,
  bgR: number,
  bgG: number,
  bgB: number
): {
  palette: Array<[number, number, number]>;
  tableSizeBits: number;
  lut: Map<number, number>;
  transparentIndex: number;
} {
  const counts = new Map<number, number>();
  for (const frame of frames) {
    const px = frame.pixels;
    for (let i = 0; i < px.length; i++) {
      const key = opaqueRgbKey(px[i], transparent, bgR, bgG, bgB);
      if (key === null) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  const maxOpaque = transparent ? 255 : 256;
  const entries: ColorEntry[] = [];
  for (const [key, count] of counts.entries()) {
    entries.push({
      r: key & 0xff,
      g: (key >>> 8) & 0xff,
      b: (key >>> 16) & 0xff,
      count,
    });
  }

  const opaquePalette =
    entries.length === 0
      ? ([[bgR, bgG, bgB]] as Array<[number, number, number]>)
      : medianCut(entries, maxOpaque);

  const palette: Array<[number, number, number]> = transparent
    ? [[0, 0, 0], ...opaquePalette]
    : opaquePalette;

  const minEntries = Math.max(2, palette.length);
  let tableSizeBits = 1;
  while ((1 << tableSizeBits) < minEntries && tableSizeBits < 8) {
    tableSizeBits++;
  }
  const tableLen = 1 << tableSizeBits;
  while (palette.length < tableLen) {
    palette.push([0, 0, 0]);
  }

  const lut = new Map<number, number>();
  const startIdx = transparent ? 1 : 0;
  for (let i = startIdx; i < startIdx + opaquePalette.length; i++) {
    const [r, g, b] = palette[i];
    const key = ((b << 16) | (g << 8) | r) >>> 0;
    if (!lut.has(key)) lut.set(key, i);
  }

  // Fill nearest palette match for any quantized-out colors.
  for (const [key] of counts.entries()) {
    if (lut.has(key)) continue;
    const r = key & 0xff;
    const g = (key >>> 8) & 0xff;
    const b = (key >>> 16) & 0xff;
    let bestIdx = startIdx;
    let bestDist = Infinity;
    for (let i = startIdx; i < startIdx + opaquePalette.length; i++) {
      const [pr, pg, pb] = palette[i];
      const dr = r - pr;
      const dg = g - pg;
      const db = b - pb;
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    lut.set(key, bestIdx);
  }

  return {
    palette,
    tableSizeBits,
    lut,
    transparentIndex: transparent ? 0 : -1,
  };
}

function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  let maxCode = 1 << codeSize;

  const out: number[] = [];
  let bitBuf = 0;
  let bitCount = 0;

  const writeCode = (code: number) => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      out.push(bitBuf & 0xff);
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  let dict = new Map<number, number>();
  writeCode(clearCode);

  if (indices.length === 0) {
    writeCode(eoiCode);
  } else {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const suffix = indices[i];
      const key = (prefix << 8) | suffix;
      const found = dict.get(key);
      if (found !== undefined) {
        prefix = found;
      } else {
        writeCode(prefix);
        if (nextCode < 4096) {
          dict.set(key, nextCode++);
          if (nextCode > maxCode && codeSize < 12) {
            codeSize++;
            maxCode = 1 << codeSize;
          }
        } else {
          writeCode(clearCode);
          dict = new Map<number, number>();
          codeSize = minCodeSize + 1;
          nextCode = eoiCode + 1;
          maxCode = 1 << codeSize;
        }
        prefix = suffix;
      }
    }
    writeCode(prefix);
    writeCode(eoiCode);
  }

  if (bitCount > 0) {
    out.push(bitBuf & 0xff);
  }

  // Wrap into GIF sub-blocks (max 255 bytes each) + zero terminator.
  const blocks: number[] = [];
  for (let i = 0; i < out.length; i += 255) {
    const end = Math.min(out.length, i + 255);
    blocks.push(end - i);
    for (let j = i; j < end; j++) {
      blocks.push(out[j]);
    }
  }
  blocks.push(0);
  return new Uint8Array(blocks);
}

/**
 * Encodes rendered pixel frames into an animated (or single-frame) GIF89a binary.
 * Uses an exact lossless palette whenever unique colors fit within 255/256 entries,
 * falling back to median-cut quantization otherwise.
 */
export function encodeGif(
  frames: ExportRenderedFrame[],
  options: GifEncodeOptions
): Uint8Array {
  if (frames.length === 0) {
    throw new Error("No frames to encode");
  }

  const width = frames[0].width;
  const height = frames[0].height;
  const merged = mergeIdenticalFrames(frames, options.fps);
  const bg = options.bgColor ?? 0xff000000;
  const bgR = bg & 0xff;
  const bgG = (bg >>> 8) & 0xff;
  const bgB = (bg >>> 16) & 0xff;

  const { palette, tableSizeBits, lut, transparentIndex } = buildPalette(
    merged,
    options.transparent,
    bgR,
    bgG,
    bgB
  );

  const w = new ByteWriter();
  w.ascii("GIF89a");

  // Logical Screen Descriptor
  w.u16(width);
  w.u16(height);
  const packedGct = 0x80 | 0x70 | ((tableSizeBits - 1) & 0x07);
  w.byte(packedGct);
  w.byte(transparentIndex >= 0 ? transparentIndex : 0);
  w.byte(0); // Pixel aspect ratio

  // Global Color Table
  for (const [r, g, b] of palette) {
    w.byte(r);
    w.byte(g);
    w.byte(b);
  }

  // Loop extension for multi-frame looping GIFs
  if (merged.length > 1 && options.loop === "forever") {
    w.byte(0x21);
    w.byte(0xff);
    w.byte(0x0b);
    w.ascii("NETSCAPE2.0");
    w.byte(0x03);
    w.byte(0x01);
    w.u16(0); // infinite loop
    w.byte(0x00);
  }

  const minCodeSize = Math.max(2, tableSizeBits);
  const pixelIndices = new Uint8Array(width * height);

  for (const frame of merged) {
    // Graphic Control Extension
    const disposal = options.transparent ? 2 : 1;
    const gcePacked = ((disposal & 0x07) << 2) | (transparentIndex >= 0 ? 1 : 0);
    w.byte(0x21);
    w.byte(0xf9);
    w.byte(0x04);
    w.byte(gcePacked);
    w.u16(frame.delayCs);
    w.byte(transparentIndex >= 0 ? transparentIndex : 0);
    w.byte(0x00);

    // Image Descriptor
    w.byte(0x2c);
    w.u16(0);
    w.u16(0);
    w.u16(width);
    w.u16(height);
    w.byte(0x00); // use global color table

    // Map frame pixels to palette indices
    const px = frame.pixels;
    const fallbackIdx = transparentIndex >= 0 ? 1 : 0;
    for (let i = 0; i < px.length; i++) {
      const key = opaqueRgbKey(px[i], options.transparent, bgR, bgG, bgB);
      if (key === null) {
        pixelIndices[i] = transparentIndex;
      } else {
        pixelIndices[i] = lut.get(key) ?? fallbackIdx;
      }
    }

    w.byte(minCodeSize);
    w.bytes(lzwEncode(pixelIndices, minCodeSize));
  }

  // Trailer
  w.byte(0x3b);
  return w.toUint8Array();
}
