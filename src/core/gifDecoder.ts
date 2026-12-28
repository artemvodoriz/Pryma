export interface DecodedMediaFrame {
  pixels: Uint32Array;
  delayMs: number;
}

export interface DecodedMedia {
  width: number;
  height: number;
  frames: DecodedMediaFrame[];
  fps: number;
}

function lzwDecode(
  minCodeSize: number,
  data: Uint8Array,
  expectedPixels: number
): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;

  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const lengths = new Int32Array(4096);
  const stack = new Uint8Array(4096);

  const resetDict = () => {
    codeSize = minCodeSize + 1;
    nextCode = endCode + 1;
    for (let i = 0; i < clearCode; i++) {
      prefix[i] = -1;
      suffix[i] = i;
      lengths[i] = 1;
    }
  };
  resetDict();

  const out = new Uint8Array(expectedPixels);
  let outPos = 0;
  let bitPos = 0;
  let prevCode = -1;

  const totalBits = data.length * 8;
  const readCode = (): number => {
    if (bitPos + codeSize > totalBits) return endCode;
    let code = 0;
    for (let i = 0; i < codeSize; i++) {
      const bp = bitPos + i;
      const byteIdx = bp >>> 3;
      const bitIdx = bp & 7;
      if ((data[byteIdx] & (1 << bitIdx)) !== 0) {
        code |= 1 << i;
      }
    }
    bitPos += codeSize;
    return code;
  };

  while (outPos < expectedPixels) {
    const code = readCode();
    if (code === endCode) break;
    if (code === clearCode) {
      resetDict();
      prevCode = -1;
      continue;
    }

    let cur = code;
    let stackTop = 0;

    if (cur >= nextCode) {
      if (prevCode === -1 || cur > nextCode) break;
      // Special KwKwK case
      let temp = prevCode;
      while (temp >= clearCode && stackTop < 4096) {
        stack[stackTop++] = suffix[temp];
        temp = prefix[temp];
      }
      const firstChar = suffix[temp];
      stackTop = 0;
      stack[stackTop++] = firstChar;
      cur = prevCode;
    }

    let walk = cur;
    while (walk >= 0 && stackTop < 4096) {
      stack[stackTop++] = suffix[walk];
      if (walk < clearCode) break;
      walk = prefix[walk];
    }

    const firstByte = stack[stackTop - 1];
    for (let i = stackTop - 1; i >= 0 && outPos < expectedPixels; i--) {
      out[outPos++] = stack[i];
    }

    if (prevCode !== -1 && nextCode < 4096) {
      prefix[nextCode] = prevCode;
      suffix[nextCode] = firstByte;
      lengths[nextCode] = lengths[prevCode] + 1;
      nextCode++;
      if (nextCode === 1 << codeSize && codeSize < 12) {
        codeSize++;
      }
    }
    prevCode = code;
  }

  return out;
}

/**
 * Pure TypeScript GIF87a/89a decoder supporting animated frames, disposal
 * methods, transparency, interlacing, and per-frame delays.
 */
export function decodeGifFrames(bytes: Uint8Array): DecodedMedia {
  if (bytes.length < 13) {
    throw new Error("Invalid GIF file");
  }
  const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
  if (sig !== "GIF") {
    throw new Error("Not a GIF file");
  }

  const width = bytes[6] | (bytes[7] << 8);
  const height = bytes[8] | (bytes[9] << 8);
  if (width <= 0 || height <= 0) {
    throw new Error("GIF has zero dimensions");
  }

  const packed = bytes[10];
  const hasGct = (packed & 0x80) !== 0;
  const gctSize = 1 << ((packed & 0x07) + 1);
  let pos = 13;

  let gct: Uint32Array | null = null;
  if (hasGct) {
    gct = new Uint32Array(gctSize);
    for (let i = 0; i < gctSize && pos + 2 < bytes.length; i++) {
      const r = bytes[pos++];
      const g = bytes[pos++];
      const b = bytes[pos++];
      gct[i] = ((0xff << 24) | (b << 16) | (g << 8) | r) >>> 0;
    }
  }

  const readSubBlocks = (): Uint8Array => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (pos < bytes.length) {
      const len = bytes[pos++];
      if (len === 0) break;
      const end = Math.min(bytes.length, pos + len);
      chunks.push(bytes.subarray(pos, end));
      total += end - pos;
      pos = end;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  };

  const canvas = new Uint32Array(width * height);
  const frames: DecodedMediaFrame[] = [];

  let gceDisposal = 0;
  let gceDelayMs = 100;
  let gceTransparent = false;
  let gceTransIndex = 0;

  while (pos < bytes.length) {
    const intro = bytes[pos++];
    if (intro === 0x3b) break; // trailer

    if (intro === 0x21) {
      // Extension block
      const label = bytes[pos++];
      if (label === 0xf9) {
        const blockSize = bytes[pos++];
        if (blockSize >= 4 && pos + blockSize <= bytes.length) {
          const flags = bytes[pos];
          gceDisposal = (flags >>> 2) & 0x07;
          gceTransparent = (flags & 0x01) !== 0;
          gceDelayMs = (bytes[pos + 1] | (bytes[pos + 2] << 8)) * 10;
          gceTransIndex = bytes[pos + 3];
          pos += blockSize;
          if (pos < bytes.length && bytes[pos] === 0) pos++;
        } else {
          readSubBlocks();
        }
      } else {
        readSubBlocks();
      }
      continue;
    }

    if (intro !== 0x2c) continue; // skip unknown
    if (pos + 9 > bytes.length) break;

    const fx = bytes[pos] | (bytes[pos + 1] << 8);
    const fy = bytes[pos + 2] | (bytes[pos + 3] << 8);
    const fw = bytes[pos + 4] | (bytes[pos + 5] << 8);
    const fh = bytes[pos + 6] | (bytes[pos + 7] << 8);
    const lFlags = bytes[pos + 8];
    pos += 9;

    const hasLct = (lFlags & 0x80) !== 0;
    const interlaced = (lFlags & 0x40) !== 0;
    let colorTable = gct;
    if (hasLct) {
      const lctSize = 1 << ((lFlags & 0x07) + 1);
      colorTable = new Uint32Array(lctSize);
      for (let i = 0; i < lctSize && pos + 2 < bytes.length; i++) {
        const r = bytes[pos++];
        const g = bytes[pos++];
        const b = bytes[pos++];
        colorTable[i] = ((0xff << 24) | (b << 16) | (g << 8) | r) >>> 0;
      }
    }

    const minCodeSize = bytes[pos++];
    const compressed = readSubBlocks();
    const indices = lzwDecode(minCodeSize, compressed, fw * fh);

    const backup = gceDisposal === 3 ? new Uint32Array(canvas) : null;

    if (colorTable) {
      const mapRow = (logicalRow: number): number => {
        if (!interlaced) return logicalRow;
        const passOffsets = [0, 4, 2, 1];
        const passSteps = [8, 8, 4, 2];
        let count = 0;
        for (let p = 0; p < 4; p++) {
          const rowsInPass =
            fh > passOffsets[p]
              ? Math.floor((fh - 1 - passOffsets[p]) / passSteps[p]) + 1
              : 0;
          if (logicalRow < count + rowsInPass) {
            return passOffsets[p] + (logicalRow - count) * passSteps[p];
          }
          count += rowsInPass;
        }
        return logicalRow;
      };

      for (let ly = 0; ly < fh; ly++) {
        const ry = fy + mapRow(ly);
        if (ry < 0 || ry >= height) continue;
        const srcRow = ly * fw;
        const dstRow = ry * width;
        for (let lx = 0; lx < fw; lx++) {
          const rx = fx + lx;
          if (rx < 0 || rx >= width) continue;
          const idx = indices[srcRow + lx];
          if (gceTransparent && idx === gceTransIndex) continue;
          if (idx < colorTable.length) {
            canvas[dstRow + rx] = colorTable[idx];
          }
        }
      }
    }

    frames.push({
      pixels: new Uint32Array(canvas),
      delayMs: gceDelayMs > 0 ? gceDelayMs : 100,
    });

    if (gceDisposal === 2) {
      for (let ly = 0; ly < fh; ly++) {
        const ry = fy + ly;
        if (ry < 0 || ry >= height) continue;
        const dstRow = ry * width;
        for (let lx = 0; lx < fw; lx++) {
          const rx = fx + lx;
          if (rx >= 0 && rx < width) canvas[dstRow + rx] = 0;
        }
      }
    } else if (gceDisposal === 3 && backup) {
      canvas.set(backup);
    }

    gceDisposal = 0;
    gceDelayMs = 100;
    gceTransparent = false;
    gceTransIndex = 0;
  }

  if (frames.length === 0) {
    throw new Error("GIF contained no frames");
  }

  const avgDelay =
    frames.reduce((acc, f) => acc + Math.max(10, f.delayMs), 0) / frames.length;
  const fps = Math.max(1, Math.min(120, Math.round(1000 / avgDelay)));

  return { width, height, frames, fps };
}
