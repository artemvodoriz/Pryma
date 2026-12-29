import { diagLog } from "./diagnostics";
import {
  encodePixelBlob,
  uint32ArraysEqual,
} from "./pixelBlobCodec";
import type { DocumentStore } from "./DocumentStore";
import { cloneHsb, cloneLevels } from "./blendOps";
import { cloneExportCropZone } from "./exportCropZone";
import { cloneFxList } from "./fxOps";
import { cloneLayerOverscan } from "./layerOverscan";
import { cloneShapeLayerData } from "./shapeMath";
import { cloneSmartObjectInstance } from "./smartObject";
import { cloneTextLayerData } from "./textMath";
import type {
  Command,
  DocumentNode,
  DocumentState,
  FolderNode,
  LayerNode,
  LayerOverscan,
  Rect,
  SerializedFullLayer,
  SerializedHistoryStep,
  SerializedNodeMeta,
  SerializedOverscanData,
  SerializedOverscanDiff,
  SerializedPixelDiff,
} from "./types";

export interface HistoryStateCache {
  width: number;
  height: number;
  activeNodeId: string | null;
  tree: SerializedNodeMeta[];
  treeJson: string;
  timelineJson: string;
  timelineCopy: DocumentState["timeline"];
  layers: Map<string, { pixels: Uint32Array; overscan: LayerOverscan | undefined }>;
}

export function uint32ToBase64(data: Uint32Array): string {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToUint32(b64: string): Uint32Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Uint32Array(bytes.buffer);
}

function serializeOverscan(ov: LayerOverscan | undefined): SerializedOverscanData | null {
  if (!ov) return null;
  return {
    offsetX: ov.offsetX,
    offsetY: ov.offsetY,
    width: ov.width,
    height: ov.height,
    pixels: new Uint32Array(ov.pixels),
  };
}

function deserializeOverscan(ov: SerializedOverscanData | null | undefined): LayerOverscan | undefined {
  if (!ov) return undefined;
  const pixels = ov.pixels
    ? new Uint32Array(ov.pixels)
    : ov.pixelsBase64
      ? base64ToUint32(ov.pixelsBase64)
      : new Uint32Array(0);
  return {
    offsetX: ov.offsetX,
    offsetY: ov.offsetY,
    width: ov.width,
    height: ov.height,
    pixels,
  };
}

function overscanEqual(a: LayerOverscan | undefined, b: LayerOverscan | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (
    a.offsetX !== b.offsetX ||
    a.offsetY !== b.offsetY ||
    a.width !== b.width ||
    a.height !== b.height ||
    a.pixels.length !== b.pixels.length
  ) {
    return false;
  }
  for (let i = 0; i < a.pixels.length; i++) {
    if (a.pixels[i] !== b.pixels[i]) return false;
  }
  return true;
}

function serializeTreeMeta(nodes: DocumentNode[]): SerializedNodeMeta[] {
  return nodes.map((n): SerializedNodeMeta => {
    if (n.kind === "folder") {
      return {
        id: n.id,
        kind: "folder",
        name: n.name,
        visible: n.visible,
        opacity: n.opacity,
        blendMode: n.blendMode,
        maskMode: n.maskMode,
        locked: n.locked || undefined,
        levels: n.levels ? cloneLevels(n.levels) : undefined,
        hsb: n.hsb ? cloneHsb(n.hsb) : undefined,
        fx: cloneFxList(n.fx),
        cropZone: n.cropZone ? cloneExportCropZone(n.cropZone) : undefined,
        color: n.color ?? null,
        isAnimated: n.isAnimated,
        timelineRole: n.timelineRole,
        parentId: n.parentId,
        expanded: n.expanded,
        children: serializeTreeMeta(n.children),
      };
    }
    return {
      id: n.id,
      kind: "layer",
      name: n.name,
      visible: n.visible,
      opacity: n.opacity,
      blendMode: n.blendMode,
      maskMode: n.maskMode,
      locked: n.locked || undefined,
      alphaLocked: n.alphaLocked || undefined,
      levels: n.levels ? cloneLevels(n.levels) : undefined,
      hsb: n.hsb ? cloneHsb(n.hsb) : undefined,
      fx: cloneFxList(n.fx),
      cropZone: n.cropZone ? cloneExportCropZone(n.cropZone) : undefined,
      shape: n.shape ? cloneShapeLayerData(n.shape) : undefined,
      text: n.text ? cloneTextLayerData(n.text) : undefined,
      smart: n.smart ? cloneSmartObjectInstance(n.smart) : undefined,
      color: n.color ?? null,
      isAnimated: n.isAnimated,
      timelineRole: n.timelineRole,
      parentId: n.parentId,
    };
  });
}

function collectLayers(
  nodes: DocumentNode[],
  out: Map<string, { pixels: Uint32Array; overscan: LayerOverscan | undefined }>,
  prevLayers?: Map<string, { pixels: Uint32Array; overscan: LayerOverscan | undefined }>
): void {
  for (const n of nodes) {
    if (n.kind === "folder") {
      collectLayers(n.children, out, prevLayers);
    } else {
      const prev = prevLayers?.get(n.id);
      const pixels =
        prev && uint32ArraysEqual(prev.pixels, n.pixels)
          ? prev.pixels
          : new Uint32Array(n.pixels);
      const overscan =
        prev && overscanEqual(prev.overscan, n.overscan)
          ? prev.overscan
          : cloneLayerOverscan(n.overscan);
      out.set(n.id, { pixels, overscan });
    }
  }
}

export function snapshotStateCache(
  state: DocumentState,
  prevCache?: HistoryStateCache | null
): HistoryStateCache {
  const tree = serializeTreeMeta(state.nodes);
  const layers = new Map<string, { pixels: Uint32Array; overscan: LayerOverscan | undefined }>();
  collectLayers(state.nodes, layers, prevCache?.layers);
  return {
    width: state.width,
    height: state.height,
    activeNodeId: state.activeNodeId,
    tree,
    treeJson: JSON.stringify(tree),
    timelineJson: JSON.stringify(state.timeline),
    timelineCopy: structuredClone(state.timeline),
    layers,
  };
}

function extractRect(buf: Uint32Array, docW: number, rect: Rect): Uint32Array {
  const out = new Uint32Array(rect.w * rect.h);
  for (let y = 0; y < rect.h; y++) {
    const srcOff = (rect.y + y) * docW + rect.x;
    out.set(buf.subarray(srcOff, srcOff + rect.w), y * rect.w);
  }
  return out;
}

function serializeChangedLayersMap(
  target: Map<string, { pixels: Uint32Array; overscan: LayerOverscan | undefined }>,
  other: Map<string, { pixels: Uint32Array; overscan: LayerOverscan | undefined }>
): SerializedFullLayer[] {
  const out: SerializedFullLayer[] = [];
  for (const [id, data] of target) {
    const peer = other.get(id);
    if (
      peer &&
      uint32ArraysEqual(data.pixels, peer.pixels) &&
      overscanEqual(data.overscan, peer.overscan)
    ) {
      continue;
    }
    out.push({
      id,
      pixels: new Uint32Array(data.pixels),
      overscan: serializeOverscan(data.overscan),
    });
  }
  return out;
}

function hasSameLayerIds(
  a: Map<string, { pixels: Uint32Array; overscan: LayerOverscan | undefined }>,
  b: Map<string, { pixels: Uint32Array; overscan: LayerOverscan | undefined }>
): boolean {
  if (a.size !== b.size) return false;
  for (const id of a.keys()) {
    if (!b.has(id)) return false;
  }
  return true;
}

function collectExistingLayerNodes(
  nodes: DocumentNode[],
  out: Map<string, LayerNode>
): void {
  for (const n of nodes) {
    if (n.kind === "folder") {
      collectExistingLayerNodes(n.children, out);
    } else {
      out.set(n.id, n);
    }
  }
}

function rebuildNodesFromMeta(
  tree: SerializedNodeMeta[],
  layerMap: Map<string, SerializedFullLayer>,
  existingLayers: Map<string, LayerNode>
): DocumentNode[] {
  return tree.map((meta): DocumentNode => {
    if (meta.kind === "folder") {
      const f: FolderNode = {
        id: meta.id,
        kind: "folder",
        name: meta.name,
        visible: meta.visible,
        opacity: meta.opacity,
        blendMode: meta.blendMode,
        maskMode: meta.maskMode,
        locked: meta.locked,
        levels: meta.levels ? cloneLevels(meta.levels) : undefined,
        hsb: meta.hsb ? cloneHsb(meta.hsb) : undefined,
        fx: cloneFxList(meta.fx),
        cropZone: meta.cropZone ? cloneExportCropZone(meta.cropZone) : undefined,
        color: meta.color,
        isAnimated: meta.isAnimated,
        timelineRole: meta.timelineRole,
        parentId: meta.parentId,
        expanded: meta.expanded ?? true,
        children: rebuildNodesFromMeta(meta.children ?? [], layerMap, existingLayers),
      };
      return f;
    }
    const raw = layerMap.get(meta.id);
    const existing = existingLayers.get(meta.id);
    const l: LayerNode = {
      id: meta.id,
      kind: "layer",
      name: meta.name,
      visible: meta.visible,
      opacity: meta.opacity,
      blendMode: meta.blendMode,
      maskMode: meta.maskMode,
      locked: meta.locked,
      alphaLocked: meta.alphaLocked,
      levels: meta.levels ? cloneLevels(meta.levels) : undefined,
      hsb: meta.hsb ? cloneHsb(meta.hsb) : undefined,
      fx: cloneFxList(meta.fx),
      cropZone: meta.cropZone ? cloneExportCropZone(meta.cropZone) : undefined,
      shape: meta.shape ? cloneShapeLayerData(meta.shape) : undefined,
      text: meta.text ? cloneTextLayerData(meta.text) : undefined,
      smart: meta.smart ? cloneSmartObjectInstance(meta.smart) : undefined,
      color: meta.color,
      isAnimated: meta.isAnimated,
      timelineRole: meta.timelineRole,
      parentId: meta.parentId,
      pixels: raw?.pixels
        ? new Uint32Array(raw.pixels)
        : raw?.pixelsBase64
          ? base64ToUint32(raw.pixelsBase64)
          : existing
            ? new Uint32Array(existing.pixels)
            : new Uint32Array(0),
      overscan: raw
        ? deserializeOverscan(raw.overscan)
        : existing
          ? cloneLayerOverscan(existing.overscan)
          : undefined,
    };
    return l;
  });
}

export function computeHistoryStep(
  id: string,
  label: string,
  prev: HistoryStateCache,
  currState: DocumentState
): { step: SerializedHistoryStep | null; nextCache: HistoryStateCache } {
  const nextCache = snapshotStateCache(currState, prev);
  const step: SerializedHistoryStep = { id, label };
  let hasChanges = false;

  const structureChanged =
    prev.width !== nextCache.width ||
    prev.height !== nextCache.height ||
    prev.activeNodeId !== nextCache.activeNodeId ||
    prev.treeJson !== nextCache.treeJson;

  const sameLayers =
    prev.width === nextCache.width &&
    prev.height === nextCache.height &&
    hasSameLayerIds(prev.layers, nextCache.layers);

  if (structureChanged) {
    const beforeLayers = sameLayers ? [] : serializeChangedLayersMap(prev.layers, nextCache.layers);
    const afterLayers = sameLayers ? [] : serializeChangedLayersMap(nextCache.layers, prev.layers);
    step.structure = {
      before: {
        width: prev.width,
        height: prev.height,
        activeNodeId: prev.activeNodeId,
        tree: prev.tree,
        layers: beforeLayers,
      },
      after: {
        width: nextCache.width,
        height: nextCache.height,
        activeNodeId: nextCache.activeNodeId,
        tree: nextCache.tree,
        layers: afterLayers,
      },
    };
    hasChanges = true;
  }

  if (!structureChanged || sameLayers) {
    const pixelDiffs: SerializedPixelDiff[] = [];
    const overscanDiffs: SerializedOverscanDiff[] = [];
    const w = nextCache.width;
    const h = nextCache.height;

    for (const [layerId, currLayer] of nextCache.layers) {
      const prevLayer = prev.layers.get(layerId);
      if (!prevLayer) continue;

      // Compute dirtyRect between prev pixels and curr pixels
      let minX = w;
      let minY = h;
      let maxX = -1;
      let maxY = -1;
      const a = prevLayer.pixels;
      const b = currLayer.pixels;
      if (a.length === b.length) {
        for (let y = 0; y < h; y++) {
          const rowOff = y * w;
          for (let x = 0; x < w; x++) {
            if (a[rowOff + x] !== b[rowOff + x]) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
      }
      if (maxX >= minX && maxY >= minY) {
        const rect: Rect = {
          x: minX,
          y: minY,
          w: maxX - minX + 1,
          h: maxY - minY + 1,
        };
        pixelDiffs.push({
          layerId,
          rect,
          beforePixels: extractRect(a, w, rect),
          afterPixels: extractRect(b, w, rect),
        });
      }

      if (!overscanEqual(prevLayer.overscan, currLayer.overscan)) {
        overscanDiffs.push({
          layerId,
          before: serializeOverscan(prevLayer.overscan),
          after: serializeOverscan(currLayer.overscan),
        });
      }
    }

    if (pixelDiffs.length > 0) {
      step.pixelDiffs = pixelDiffs;
      hasChanges = true;
    }
    if (overscanDiffs.length > 0) {
      step.overscanDiffs = overscanDiffs;
      hasChanges = true;
    }
  }

  if (prev.timelineJson !== nextCache.timelineJson) {
    step.timeline = {
      before: prev.timelineCopy,
      after: nextCache.timelineCopy,
    };
    hasChanges = true;
  }

  return { step: hasChanges ? step : null, nextCache };
}

const COMPRESS_THRESHOLD_PIXELS = 4096;

/**
 * Compresses large raw Uint32Array buffers inside a recorded history step
 * during idle time so inactive steps occupy minimal RAM without blocking edits.
 */
export function scheduleCompressHistoryStep(step: SerializedHistoryStep): void {
  const run = () => {
    void compressHistoryStepInPlace(step).catch((err) => {
      diagLog("error", "history", `compress failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  };
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(run, { timeout: 1000 });
  } else {
    setTimeout(run, 0);
  }
}

async function compressHistoryStepInPlace(step: SerializedHistoryStep): Promise<void> {
  const tasks: Promise<void>[] = [];

  if (step.pixelDiffs) {
    for (const d of step.pixelDiffs) {
      if (d.beforePixels && d.beforePixels.length >= COMPRESS_THRESHOLD_PIXELS && !d.beforeCompressed) {
        const px = d.beforePixels;
        tasks.push(
          encodePixelBlob(px, d.rect.w, d.rect.h).then((blob) => {
            d.beforeCompressed = blob;
            d.beforePixels = undefined;
          })
        );
      }
      if (d.afterPixels && d.afterPixels.length >= COMPRESS_THRESHOLD_PIXELS && !d.afterCompressed) {
        const px = d.afterPixels;
        tasks.push(
          encodePixelBlob(px, d.rect.w, d.rect.h).then((blob) => {
            d.afterCompressed = blob;
            d.afterPixels = undefined;
          })
        );
      }
    }
  }

  const compressOv = (ov: SerializedOverscanData | null | undefined) => {
    if (!ov || !ov.pixels || ov.pixels.length < COMPRESS_THRESHOLD_PIXELS || ov.compressed) return;
    const px = ov.pixels;
    tasks.push(
      encodePixelBlob(px, ov.width, ov.height).then((blob) => {
        ov.compressed = blob;
        ov.pixels = undefined;
      })
    );
  };

  if (step.overscanDiffs) {
    for (const od of step.overscanDiffs) {
      compressOv(od.before);
      compressOv(od.after);
    }
  }

  if (step.structure) {
    for (const snap of [step.structure.before, step.structure.after]) {
      for (const l of snap.layers) {
        if (l.pixels && l.pixels.length >= COMPRESS_THRESHOLD_PIXELS && !l.compressed) {
          const px = l.pixels;
          tasks.push(
            encodePixelBlob(px, snap.width, snap.height).then((blob) => {
              l.compressed = blob;
              l.pixels = undefined;
            })
          );
        }
        compressOv(l.overscan);
      }
    }
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

export function reconstructCommand(
  doc: DocumentStore,
  step: SerializedHistoryStep
): Command {
  const applyStructure = (
    snap: NonNullable<SerializedHistoryStep["structure"]>["before"]
  ) => {
    const layerMap = new Map<string, SerializedFullLayer>();
    for (const l of snap.layers) {
      layerMap.set(l.id, l);
    }
    const existingLayers = new Map<string, LayerNode>();
    collectExistingLayerNodes(doc.getState().nodes, existingLayers);
    const nodes = rebuildNodesFromMeta(snap.tree, layerMap, existingLayers);
    doc.applySerializedStructure(snap.width, snap.height, snap.activeNodeId, nodes);
  };

  const applyOverscan = (layerId: string, ov: SerializedOverscanData | null) => {
    const node = doc.findNode(layerId);
    if (node && node.kind === "layer") {
      node.overscan = deserializeOverscan(ov);
    }
  };

  return {
    id: step.id,
    label: step.label,
    serializedDelta: step,
    execute(): void {
      if (step.structure) {
        applyStructure(step.structure.after);
      }
      if (step.pixelDiffs) {
        for (const d of step.pixelDiffs) {
          const patch = d.afterPixels
            ? d.afterPixels
            : d.afterBase64
              ? base64ToUint32(d.afterBase64)
              : new Uint32Array(0);
          doc.applyPixelPatch(d.layerId, d.rect, patch);
        }
      }
      if (step.overscanDiffs) {
        for (const od of step.overscanDiffs) {
          applyOverscan(od.layerId, od.after);
        }
        doc.markDirty();
      }
      if (step.timeline) {
        doc.setTimelineData(structuredClone(step.timeline.after), true);
      }
    },
    undo(): void {
      if (step.structure) {
        applyStructure(step.structure.before);
      }
      if (step.pixelDiffs) {
        for (const d of step.pixelDiffs) {
          const patch = d.beforePixels
            ? d.beforePixels
            : d.beforeBase64
              ? base64ToUint32(d.beforeBase64)
              : new Uint32Array(0);
          doc.applyPixelPatch(d.layerId, d.rect, patch);
        }
      }
      if (step.overscanDiffs) {
        for (const od of step.overscanDiffs) {
          applyOverscan(od.layerId, od.before);
        }
        doc.markDirty();
      }
      if (step.timeline) {
        doc.setTimelineData(structuredClone(step.timeline.before), true);
      }
    },
  };
}
