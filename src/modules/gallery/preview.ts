import type { DocumentNode } from "../../core";

/**
 * Renders a crisp pixelated PNG data URL preview of the document node tree.
 */
export function renderDocumentPreview(
  nodes: DocumentNode[],
  width: number,
  height: number
): string {
  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = width;
  srcCanvas.height = height;
  const srcCtx = srcCanvas.getContext("2d");
  if (!srcCtx) return "";

  const imgData = srcCtx.createImageData(width, height);
  const out = new Uint32Array(imgData.data.buffer);
  compositeNodes(nodes, width * height, out);
  srcCtx.putImageData(imgData, 0, 0);

  const maxSide = 256;
  let outW: number;
  let outH: number;
  if (width > maxSide || height > maxSide) {
    const ratio = Math.min(maxSide / width, maxSide / height);
    outW = Math.max(1, Math.round(width * ratio));
    outH = Math.max(1, Math.round(height * ratio));
  } else {
    const scale = Math.max(1, Math.floor(maxSide / Math.max(width, height)));
    if (scale === 1) {
      return srcCanvas.toDataURL("image/png");
    }
    outW = width * scale;
    outH = height * scale;
  }
  const scaled = document.createElement("canvas");
  scaled.width = outW;
  scaled.height = outH;
  const sCtx = scaled.getContext("2d");
  if (!sCtx) return srcCanvas.toDataURL("image/png");

  sCtx.imageSmoothingEnabled = false;
  sCtx.drawImage(srcCanvas, 0, 0, outW, outH);
  return scaled.toDataURL("image/png");
}

function compositeNodes(
  nodes: DocumentNode[],
  pixelCount: number,
  target: Uint32Array,
  opacityScale = 1
): void {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node.visible || node.opacity <= 0) continue;
    const effOpacity = opacityScale * (node.opacity / 100);

    if (node.kind === "folder") {
      compositeNodes(node.children, pixelCount, target, effOpacity);
      continue;
    }

    const src = node.pixels;
    for (let p = 0; p < pixelCount; p++) {
      const s = src[p];
      const rawA = (s >>> 24) & 0xff;
      if (rawA === 0) continue;

      if (effOpacity >= 1 && rawA === 255) {
        target[p] = s;
        continue;
      }

      const sa = (rawA * effOpacity) / 255;
      const d = target[p];
      const da = ((d >>> 24) & 0xff) / 255;

      if (da === 0) {
        target[p] = ((Math.round(sa * 255) & 0xff) << 24) | (s & 0x00ffffff);
        continue;
      }

      const invSa = 1 - sa;
      const outA = sa + da * invSa;
      if (outA <= 0) {
        target[p] = 0;
        continue;
      }

      const outR = Math.round(((s & 0xff) * sa + (d & 0xff) * da * invSa) / outA);
      const outG = Math.round(
        (((s >>> 8) & 0xff) * sa + ((d >>> 8) & 0xff) * da * invSa) / outA
      );
      const outB = Math.round(
        (((s >>> 16) & 0xff) * sa + ((d >>> 16) & 0xff) * da * invSa) / outA
      );

      target[p] =
        ((Math.round(outA * 255) & 0xff) << 24) |
        ((outB & 0xff) << 16) |
        ((outG & 0xff) << 8) |
        (outR & 0xff);
    }
  }
}

export function countLayers(nodes: DocumentNode[]): number {
  let count = 0;
  for (const n of nodes) {
    if (n.kind === "layer") {
      count += 1;
    } else {
      count += countLayers(n.children);
    }
  }
  return count;
}
