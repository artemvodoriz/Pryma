import type { DocumentNode } from "../../core";

/**
 * Software compositor for nested LayerNode / FolderNode trees.
 * Operates on packed little-endian ABGR Uint32Array buffers (0xAABBGGRR).
 */
export class DocumentCompositor {
  private scratchPool: Uint32Array[] = [];

  /**
   * Composites the document node tree into the destination RGBA/ABGR buffer.
   * Nodes are ordered bottom-to-top (index 0 is bottom-most).
   */
  composite(
    nodes: DocumentNode[],
    width: number,
    height: number,
    outBuffer: Uint32Array
  ): void {
    const pixelCount = width * height;
    outBuffer.fill(0);
    this.compositeList(nodes, pixelCount, outBuffer, 0);
  }

  private compositeList(
    nodes: DocumentNode[],
    pixelCount: number,
    target: Uint32Array,
    depth: number
  ): void {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node.visible || node.opacity <= 0) continue;

      if (node.kind === "layer") {
        this.blendBuffer(node.pixels, target, pixelCount, node.opacity);
      } else {
        if (node.opacity >= 100) {
          this.compositeList(node.children, pixelCount, target, depth);
        } else {
          const scratch = this.acquireScratch(depth, pixelCount);
          scratch.fill(0);
          this.compositeList(node.children, pixelCount, scratch, depth + 1);
          this.blendBuffer(scratch, target, pixelCount, node.opacity);
        }
      }
    }
  }

  private acquireScratch(depth: number, pixelCount: number): Uint32Array {
    let buf = this.scratchPool[depth];
    if (!buf || buf.length !== pixelCount) {
      buf = new Uint32Array(pixelCount);
      this.scratchPool[depth] = buf;
    }
    return buf;
  }

  /**
   * Porter-Duff source-over blend of src onto dst with node opacity (1..100).
   */
  private blendBuffer(
    src: Uint32Array,
    dst: Uint32Array,
    pixelCount: number,
    opacityPct: number
  ): void {
    const fullOpacity = opacityPct >= 100;
    const opacityScale = opacityPct / 100;

    for (let i = 0; i < pixelCount; i++) {
      const s = src[i];
      const rawA = (s >>> 24) & 0xff;
      if (rawA === 0) continue;

      if (fullOpacity && rawA === 255) {
        dst[i] = s;
        continue;
      }

      const sa = fullOpacity ? rawA / 255 : (rawA * opacityScale) / 255;
      const d = dst[i];
      const da = ((d >>> 24) & 0xff) / 255;

      if (da === 0) {
        const outA = Math.round(sa * 255);
        dst[i] = (outA << 24) | (s & 0x00ffffff);
        continue;
      }

      const invSa = 1 - sa;
      const outA = sa + da * invSa;
      if (outA <= 0) {
        dst[i] = 0;
        continue;
      }

      const sr = s & 0xff;
      const sg = (s >>> 8) & 0xff;
      const sb = (s >>> 16) & 0xff;

      const dr = d & 0xff;
      const dg = (d >>> 8) & 0xff;
      const db = (d >>> 16) & 0xff;

      const outR = Math.round((sr * sa + dr * da * invSa) / outA);
      const outG = Math.round((sg * sa + dg * da * invSa) / outA);
      const outB = Math.round((sb * sa + db * da * invSa) / outA);
      const outA8 = Math.round(outA * 255);

      dst[i] =
        ((outA8 & 0xff) << 24) |
        ((outB & 0xff) << 16) |
        ((outG & 0xff) << 8) |
        (outR & 0xff);
    }
  }
}
