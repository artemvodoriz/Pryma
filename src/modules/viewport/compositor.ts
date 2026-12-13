import {
  compositeNodeTree,
  type DocumentNode,
  type TimelineNodeOverride,
} from "../../core";

/**
 * Software compositor for nested LayerNode / FolderNode trees.
 * Operates on packed little-endian ABGR Uint32Array buffers (0xAABBGGRR).
 */
export class DocumentCompositor {
  /**
   * Composites the document node tree into the destination RGBA/ABGR buffer.
   * Nodes are ordered bottom-to-top (index 0 is bottom-most).
   */
  composite(
    nodes: DocumentNode[],
    width: number,
    height: number,
    outBuffer: Uint32Array,
    overrides?: Map<string, TimelineNodeOverride>
  ): void {
    outBuffer.fill(0);
    compositeNodeTree(nodes, outBuffer, width, height, 1, overrides);
  }
}
