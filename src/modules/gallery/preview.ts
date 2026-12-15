import {
  compositeNodeTree,
  evaluateTimelineOverrides,
  type DocumentNode,
  type TimelineData,
} from "../../core";

/**
 * Renders a crisp pixelated PNG data URL preview of the document node tree.
 * When a timeline is present, evaluates frame 0 (frame 1 in UI) so animated cels
 * outside the first frame do not overlap in the thumbnail.
 */
export function renderDocumentPreview(
  nodes: DocumentNode[],
  width: number,
  height: number,
  timeline?: TimelineData
): string {
  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = width;
  srcCanvas.height = height;
  const srcCtx = srcCanvas.getContext("2d");
  if (!srcCtx) return "";

  const imgData = srcCtx.createImageData(width, height);
  const out = new Uint32Array(imgData.data.buffer);
  const overrides = timeline
    ? evaluateTimelineOverrides({ ...timeline, currentFrame: 0 })
    : undefined;
  compositeNodeTree(nodes, out, width, height, 1, overrides);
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
