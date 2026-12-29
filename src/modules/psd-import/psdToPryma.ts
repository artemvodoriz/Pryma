import {
  areFramesIdentical,
  generateFxId,
  MIN_TIMELINE_FRAMES,
  packRgba,
  rasterizeShapeLayerData,
  shiftLayerNonDestructive,
  unpackRgba,
  type BlendMode,
  type DocumentNode,
  type FolderNode,
  type LayerFxItem,
  type LayerNode,
  type LayerOverscan,
  type ShapeLayerData,
  type SmartObjectSource,
  type TimelineCel,
  type TimelineData,
  type TimelineEaseSide,
  type TimelineOpacityKey,
  type TimelinePlayRange,
  type TimelineTrack,
  type TimelineTransformKey,
} from "../../core";
import {
  buildSmartObjectInstanceFromPsd,
  convertPsdTransformKeys,
  resolvePsdSmartObjectSource,
  type PsdSmartObjectContext,
  type SerializeDocFn,
} from "./psdSmartObject";
import type {
  ParsedPsdDocument,
  ParsedPsdNode,
  PsdImportOptions,
  PsdLayerMaskData,
  PsdOpacityKey,
  PsdPositionKey,
  PsdRawFilterEntry,
  PsdRawStyleEntry,
  SplitAnimationGroup,
} from "./psdTypes";

export interface PsdConversionResult {
  width: number;
  height: number;
  nodes: DocumentNode[];
  timeline: TimelineData;
  smartSources: Record<string, SmartObjectSource>;
  firstLayerId: string | null;
  stats: {
    importedLayers: number;
    importedFolders: number;
    skippedVideos: number;
    foldedGroups: number;
    mergedCels: number;
    cloneCels: number;
    convertedMasks: number;
    bakedMasks: number;
    convertedShapes: number;
    convertedSmartObjects: number;
    importedFx: number;
    animatedTracks: number;
  };
}

function cloneShapeData(src: ShapeLayerData): ShapeLayerData {
  return {
    version: 1,
    fill: { ...src.fill },
    stroke: { ...src.stroke },
    items: src.items.map((item) =>
      item.kind === "path"
        ? {
            ...item,
            id: `psd-path-${crypto.randomUUID()}`,
            anchors: item.anchors.map((a) => ({
              x: a.x,
              y: a.y,
              inHandle: a.inHandle ? { ...a.inHandle } : null,
              outHandle: a.outHandle ? { ...a.outHandle } : null,
            })),
          }
        : { ...item }
    ),
  };
}

function makeEase(type: "linear" | "hold"): TimelineEaseSide {
  return type === "hold"
    ? { type: "hold", x: 1, y: 0 }
    : { type: "linear", x: 0.33, y: 0.33 };
}

function convertPositionKeys(keys: PsdPositionKey[], minFrame = 0): TimelineTransformKey[] {
  if (keys.length === 0) return [];
  const sorted = [...keys].sort((a, b) => a.frame - b.frame);
  // Clamp keys before `minFrame` cleanly by sampling value at `minFrame`
  const before: PsdPositionKey[] = [];
  const after: PsdPositionKey[] = [];
  for (const k of sorted) {
    if (k.frame < minFrame) before.push(k);
    else after.push(k);
  }
  const result: TimelineTransformKey[] = [];
  if (before.length > 0 && (after.length === 0 || after[0].frame > minFrame)) {
    const lastBefore = before[before.length - 1];
    let x = lastBefore.x;
    let y = lastBefore.y;
    if (after.length > 0 && lastBefore.interp !== "hold") {
      const next = after[0];
      const denom = next.frame - lastBefore.frame;
      if (denom > 0) {
        const t = (minFrame - lastBefore.frame) / denom;
        x = lastBefore.x + (next.x - lastBefore.x) * t;
        y = lastBefore.y + (next.y - lastBefore.y) * t;
      }
    }
    result.push({
      frame: minFrame,
      x: Math.round(x),
      y: Math.round(y),
      inEase: makeEase("linear"),
      outEase: makeEase(lastBefore.interp),
    });
  }
  for (const k of after) {
    result.push({
      frame: k.frame,
      x: Math.round(k.x),
      y: Math.round(k.y),
      inEase: makeEase("linear"),
      outEase: makeEase(k.interp),
    });
  }
  return result;
}

function convertOpacityKeys(keys: PsdOpacityKey[], minFrame = 0): TimelineOpacityKey[] {
  if (keys.length === 0) return [];
  const sorted = [...keys].sort((a, b) => a.frame - b.frame);
  const before: PsdOpacityKey[] = [];
  const after: PsdOpacityKey[] = [];
  for (const k of sorted) {
    if (k.frame < minFrame) before.push(k);
    else after.push(k);
  }
  const result: TimelineOpacityKey[] = [];
  if (before.length > 0 && (after.length === 0 || after[0].frame > minFrame)) {
    const lastBefore = before[before.length - 1];
    let opacity = lastBefore.opacity;
    if (after.length > 0 && lastBefore.interp !== "hold") {
      const next = after[0];
      const denom = next.frame - lastBefore.frame;
      if (denom > 0) {
        const t = (minFrame - lastBefore.frame) / denom;
        opacity = lastBefore.opacity + (next.opacity - lastBefore.opacity) * t;
      }
    }
    result.push({
      frame: minFrame,
      opacity: Math.max(0, Math.min(100, Math.round(opacity))),
      inEase: makeEase("linear"),
      outEase: makeEase(lastBefore.interp),
    });
  }
  for (const k of after) {
    result.push({
      frame: k.frame,
      opacity: Math.max(0, Math.min(100, Math.round(k.opacity))),
      inEase: makeEase("linear"),
      outEase: makeEase(k.interp),
    });
  }
  return result;
}

function mapBlendWithFallback(
  mode: BlendMode,
  approximated: boolean,
  fallback: PsdImportOptions["blendFallback"]
): BlendMode {
  if (approximated && fallback === "normal") {
    return "normal";
  }
  return mode;
}

function convertStylesToFx(
  styles: PsdRawStyleEntry[],
  blendFallback: PsdImportOptions["blendFallback"]
): LayerFxItem[] {
  const out: LayerFxItem[] = [];
  for (const s of styles) {
    if (!s.enabled || s.kind === "unsupported") continue;
    if (s.kind === "solid-overlay") {
      out.push({
        id: generateFxId("overlay"),
        category: "style",
        kind: "overlay",
        enabled: true,
        params: {
          mode: "solid",
          color: s.color,
          opacity: Math.round(s.opacity),
          blendMode: mapBlendWithFallback(s.blendMode, s.approximatedBlend, blendFallback),
        },
      });
    } else if (s.kind === "gradient-overlay") {
      out.push({
        id: generateFxId("overlay"),
        category: "style",
        kind: "overlay",
        enabled: true,
        params: {
          mode: "gradient",
          color: s.stops[0]?.color ?? 0xff000000,
          stops: s.stops.map((st) => ({ ...st })),
          angleDeg: s.angleDeg,
          opacity: Math.round(s.opacity),
          blendMode: mapBlendWithFallback(s.blendMode, s.approximatedBlend, blendFallback),
        },
      });
    } else if (s.kind === "outline") {
      out.push({
        id: generateFxId("outline"),
        category: "style",
        kind: "outline",
        enabled: true,
        params: {
          color: s.color,
          size: s.size,
          position: s.position === "inside" ? "inside" : "outside",
          opacity: Math.round(s.opacity),
          pixelMode: s.size <= 2 ? "crisp" : "smooth",
        },
      });
    } else if (s.kind === "shadow-glow") {
      out.push({
        id: generateFxId("shadow-glow"),
        category: "style",
        kind: "shadow-glow",
        enabled: true,
        params: {
          mode: s.mode,
          color: s.color,
          offsetX: s.offsetX,
          offsetY: s.offsetY,
          blur: s.blur,
          spread: s.spread,
          opacity: Math.round(s.opacity),
          blendMode: mapBlendWithFallback(s.blendMode, s.approximatedBlend, blendFallback),
        },
      });
    }
  }
  return out;
}

function convertSmartFiltersToFx(filters: PsdRawFilterEntry[]): LayerFxItem[] {
  const out: LayerFxItem[] = [];
  for (const f of filters) {
    if (!f.enabled || f.kind === "unsupported") continue;
    switch (f.kind) {
      case "gaussian-blur":
        out.push({
          id: generateFxId("gaussian-blur"),
          category: "filter",
          kind: "gaussian-blur",
          enabled: true,
          params: { radius: f.radius },
        });
        break;
      case "motion-blur":
        out.push({
          id: generateFxId("motion-blur"),
          category: "filter",
          kind: "motion-blur",
          enabled: true,
          params: { angleDeg: f.angleDeg, distance: f.distance },
        });
        break;
      case "add-noise":
        out.push({
          id: generateFxId("add-noise"),
          category: "filter",
          kind: "add-noise",
          enabled: true,
          params: { amount: f.amount, monochrome: f.monochrome, seed: f.seed },
        });
        break;
      case "posterize":
        out.push({
          id: generateFxId("posterize"),
          category: "filter",
          kind: "posterize",
          enabled: true,
          params: { levels: f.levels },
        });
        break;
      case "mosaic":
        out.push({
          id: generateFxId("mosaic"),
          category: "filter",
          kind: "mosaic",
          enabled: true,
          params: { blockSize: f.blockSize },
        });
        break;
      case "levels":
        out.push({
          id: generateFxId("levels"),
          category: "adjustment",
          kind: "levels",
          enabled: true,
          params: { ...f.params },
        });
        break;
      case "hsb":
        out.push({
          id: generateFxId("hsb"),
          category: "adjustment",
          kind: "hsb",
          enabled: true,
          params: { ...f.params },
        });
        break;
      case "gradient-map":
        out.push({
          id: generateFxId("gradient-map"),
          category: "adjustment",
          kind: "gradient-map",
          enabled: true,
          params: {
            ...f.params,
            stops: f.params.stops.map((st) => ({ ...st })),
          },
        });
        break;
    }
  }
  return out;
}

function sampleMaskAlphaAt(mask: PsdLayerMaskData, wx: number, wy: number): number {
  const mx = wx - mask.left;
  const my = wy - mask.top;
  if (mx < 0 || my < 0 || mx >= mask.width || my >= mask.height) {
    return mask.defaultColor;
  }
  return mask.alphaBytes[my * mask.width + mx];
}

function bakeMaskIntoBuffers(
  pixels: Uint32Array,
  overscan: LayerOverscan | undefined,
  docW: number,
  docH: number,
  mask: PsdLayerMaskData
): void {
  for (let y = 0; y < docH; y++) {
    const row = y * docW;
    for (let x = 0; x < docW; x++) {
      const p = pixels[row + x];
      if (p === 0) continue;
      const m = sampleMaskAlphaAt(mask, x, y);
      if (m >= 255) continue;
      if (m <= 0) {
        pixels[row + x] = 0;
        continue;
      }
      const [, , , a] = unpackRgba(p);
      const r = p & 0xff;
      const g = (p >>> 8) & 0xff;
      const b = (p >>> 16) & 0xff;
      const na = Math.round((a * m) / 255);
      pixels[row + x] = na === 0 ? 0 : packRgba(r, g, b, na);
    }
  }
  if (overscan) {
    for (let oy = 0; oy < overscan.height; oy++) {
      const wy = oy - overscan.offsetY;
      const row = oy * overscan.width;
      for (let ox = 0; ox < overscan.width; ox++) {
        const p = overscan.pixels[row + ox];
        if (p === 0) continue;
        const wx = ox - overscan.offsetX;
        const m = sampleMaskAlphaAt(mask, wx, wy);
        if (m >= 255) continue;
        if (m <= 0) {
          overscan.pixels[row + ox] = 0;
          continue;
        }
        const [r, g, b, a] = unpackRgba(p);
        const na = Math.round((a * m) / 255);
        overscan.pixels[row + ox] = na === 0 ? 0 : packRgba(r, g, b, na);
      }
    }
  }
}

function buildRevealMaskLayer(
  parentId: string | null,
  baseName: string,
  docW: number,
  docH: number,
  mask: PsdLayerMaskData
): LayerNode {
  const pixels = new Uint32Array(docW * docH);
  for (let y = 0; y < docH; y++) {
    const row = y * docW;
    for (let x = 0; x < docW; x++) {
      const a = sampleMaskAlphaAt(mask, x, y);
      if (a > 0) pixels[row + x] = packRgba(255, 255, 255, a);
    }
  }
  return {
    id: crypto.randomUUID(),
    kind: "layer",
    name: `${baseName} Mask`,
    visible: true,
    opacity: 100,
    blendMode: "normal",
    maskMode: "alpha-mask",
    parentId,
    pixels,
  };
}

function hashPixelsNormalized(pixels: Uint32Array, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i] >>> 0;
    const v = (p >>> 24) === 0 ? 0 : p;
    h ^= v;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function computeLayerDedupHash(layer: LayerNode): number {
  let h = hashPixelsNormalized(layer.pixels);
  if (layer.overscan) {
    h ^= layer.overscan.offsetX | 0;
    h = Math.imul(h, 0x01000193);
    h ^= layer.overscan.offsetY | 0;
    h = Math.imul(h, 0x01000193);
    h ^= layer.overscan.width | 0;
    h = Math.imul(h, 0x01000193);
    h ^= layer.overscan.height | 0;
    h = Math.imul(h, 0x01000193);
    h = hashPixelsNormalized(layer.overscan.pixels, h);
  }
  return h >>> 0;
}

function areLayersVisuallyIdentical(a: LayerNode, b: LayerNode): boolean {
  if (a.smart || b.smart || a.shape || b.shape) return false;
  if (
    a.visible !== b.visible ||
    a.opacity !== b.opacity ||
    a.blendMode !== b.blendMode ||
    a.maskMode !== b.maskMode ||
    Boolean(a.alphaLocked) !== Boolean(b.alphaLocked) ||
    Boolean(a.locked) !== Boolean(b.locked)
  ) {
    return false;
  }
  const fxA = a.fx && a.fx.length > 0 ? JSON.stringify(a.fx) : "";
  const fxB = b.fx && b.fx.length > 0 ? JSON.stringify(b.fx) : "";
  if (fxA !== fxB) return false;
  if (!areFramesIdentical(a.pixels, b.pixels)) return false;
  if (Boolean(a.overscan) !== Boolean(b.overscan)) return false;
  if (a.overscan && b.overscan) {
    if (
      a.overscan.offsetX !== b.overscan.offsetX ||
      a.overscan.offsetY !== b.overscan.offsetY ||
      a.overscan.width !== b.overscan.width ||
      a.overscan.height !== b.overscan.height
    ) {
      return false;
    }
    if (!areFramesIdentical(a.overscan.pixels, b.overscan.pixels)) return false;
  }
  return true;
}

/**
 * Deduplicates cels inside a single animated folder using the same rules as
 * `mod-import` sprite-sheet import:
 * - consecutive 100% identical adjacent cels merge into a single longer cel
 * - non-consecutive 100% identical cels become native Pryma clones (`isClone: true`)
 */
function deduplicateAnimatedFolderCels(
  folder: FolderNode,
  track: TimelineTrack,
  mergeIdentical: boolean,
  detectClones: boolean
): { mergedCels: number; cloneCels: number; idRedirects: Map<string, string> } {
  const idRedirects = new Map<string, string>();
  if ((!mergeIdentical && !detectClones) || track.cels.length < 2) {
    return { mergedCels: 0, cloneCels: 0, idRedirects };
  }

  const layerById = new Map<string, LayerNode>();
  for (const child of folder.children) {
    if (child.kind === "layer") {
      layerById.set(child.id, child);
    }
  }

  const sortedCels = [...track.cels].sort((a, b) => a.startFrame - b.startFrame);
  const hashCache = new Map<string, number>();
  const getHash = (layer: LayerNode): number => {
    let h = hashCache.get(layer.id);
    if (h === undefined) {
      h = computeLayerDedupHash(layer);
      hashCache.set(layer.id, h);
    }
    return h;
  };

  const keptCels: TimelineCel[] = [];
  const droppedLayerIds = new Set<string>();
  const uniqueByHash = new Map<number, LayerNode[]>();
  let mergedCels = 0;
  let cloneCels = 0;

  for (const cel of sortedCels) {
    const layer = layerById.get(cel.layerId);
    if (!layer || layer.smart || layer.shape) {
      keptCels.push(cel);
      continue;
    }

    const h = getHash(layer);

    // 1. Consecutive identical adjacent cel -> extend previous cel duration
    if (mergeIdentical && keptCels.length > 0) {
      const prevCel = keptCels[keptCels.length - 1];
      const prevLayer = layerById.get(prevCel.layerId);
      const isTouching = prevCel.startFrame + prevCel.duration === cel.startFrame;
      if (
        isTouching &&
        prevLayer &&
        getHash(prevLayer) === h &&
        areLayersVisuallyIdentical(prevLayer, layer)
      ) {
        prevCel.duration += Math.max(1, cel.duration);
        if (layer.id !== prevLayer.id) {
          droppedLayerIds.add(layer.id);
          idRedirects.set(layer.id, prevLayer.id);
        }
        mergedCels += 1;
        continue;
      }
    }

    // 2. Non-consecutive identical cel -> native Pryma clone pointing to original layerId
    if (detectClones) {
      const bucket = uniqueByHash.get(h);
      const match = bucket?.find((u) => areLayersVisuallyIdentical(u, layer));
      if (match) {
        keptCels.push({
          id: cel.id,
          layerId: match.id,
          startFrame: cel.startFrame,
          duration: Math.max(1, cel.duration),
          isClone: true,
        });
        if (layer.id !== match.id) {
          droppedLayerIds.add(layer.id);
          idRedirects.set(layer.id, match.id);
        }
        cloneCels += 1;
        continue;
      }
    }

    // Unique cel
    keptCels.push({ ...cel });
    const bucket = uniqueByHash.get(h);
    if (bucket) bucket.push(layer);
    else uniqueByHash.set(h, [layer]);
  }

  if (mergedCels > 0 || cloneCels > 0) {
    track.cels = keptCels;
    folder.children = folder.children.filter(
      (ch) => ch.kind !== "layer" || !droppedLayerIds.has(ch.id)
    );
  }

  return { mergedCels, cloneCels, idRedirects };
}

function intervalsNonOverlapping(items: Array<{ start: number; end: number }>): boolean {
  if (items.length < 2) return true;
  const sorted = [...items].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start < sorted[i - 1].end) return false;
  }
  return true;
}

/**
 * Converts a selected subtree of a parsed PSD document into Pryma's
 * `DocumentNode[]` and `TimelineData` structures.
 */
export function convertPsdToPryma(
  doc: ParsedPsdDocument,
  options: PsdImportOptions,
  splitGroups: SplitAnimationGroup[]
): PsdConversionResult {
  const stats = {
    importedLayers: 0,
    importedFolders: 0,
    skippedVideos: 0,
    foldedGroups: 0,
    mergedCels: 0,
    cloneCels: 0,
    convertedMasks: 0,
    bakedMasks: 0,
    convertedShapes: 0,
    convertedSmartObjects: 0,
    importedFx: 0,
    animatedTracks: 0,
  };
  const smartSources: Record<string, SmartObjectSource> = {};

  const tracks: TimelineTrack[] = [];
  let maxFrame = 0;
  let firstLayerId: string | null = null;
  const safeFps = Math.max(1, Math.min(60, Math.round(options.fps || doc.timelineInfo?.frameRate || 12)));

  // Active split-animation groups keyed by nodeId
  const activeGroupsByMember = new Map<string, SplitAnimationGroup>();
  if (options.foldSplitAnimations) {
    for (const g of splitGroups) {
      if (options.disabledSplitGroupIds.has(g.id)) continue;
      // Only fold when at least 2 members are selected
      const selectedMembers = g.nodeIds.filter((id) => options.selectedNodeIds.has(id));
      if (selectedMembers.length < 2) continue;
      for (const id of g.nodeIds) activeGroupsByMember.set(id, g);
    }
  }

  const emittedGroups = new Set<string>();

  const hasAnySelectedInSubtree = (node: ParsedPsdNode): boolean => {
    if (options.selectedNodeIds.has(node.id)) return true;
    if (node.children) {
      return node.children.some(hasAnySelectedInSubtree);
    }
    return false;
  };

  const makeAdjustmentFx = (node: ParsedPsdNode): LayerFxItem | null => {
    if (node.adjustmentKey === "levl" && node.levels) {
      return {
        id: generateFxId("levels"),
        category: "adjustment",
        kind: "levels",
        enabled: true,
        params: { ...node.levels },
      };
    }
    if (node.adjustmentKey === "hue2" && node.hsb) {
      return {
        id: generateFxId("hsb"),
        category: "adjustment",
        kind: "hsb",
        enabled: true,
        params: { ...node.hsb },
      };
    }
    if (node.adjustmentKey === "grdm" && node.gradientMap) {
      return {
        id: generateFxId("gradient-map"),
        category: "adjustment",
        kind: "gradient-map",
        enabled: true,
        params: {
          ...node.gradientMap,
          stops: node.gradientMap.stops.map((st) => ({ ...st })),
          opacity: Math.max(0, Math.min(100, Math.round((node.gradientMap.opacity * node.opacity) / 100))),
        },
      };
    }
    if (node.adjustmentKey === "post" && node.posterize) {
      return {
        id: generateFxId("posterize"),
        category: "filter",
        kind: "posterize",
        enabled: true,
        params: { ...node.posterize },
      };
    }
    return null;
  };

  const buildLeafLayer = (
    pNode: ParsedPsdNode,
    parentId: string | null,
    asCelInAnimatedFolder: boolean,
    pixelShift?: { dx: number; dy: number }
  ): { layer: LayerNode; revealMask?: LayerNode } => {
    const useVectorShape = Boolean(options.importVectorShapes && pNode.shapeData && !pNode.isSmartObject);
    const clonedShape = useVectorShape && pNode.shapeData ? cloneShapeData(pNode.shapeData) : undefined;
    let decoded: { pixels: Uint32Array; overscan?: LayerOverscan } = clonedShape
      ? { pixels: rasterizeShapeLayerData(clonedShape, doc.width, doc.height) }
      : pNode.decodePixels
        ? pNode.decodePixels()
        : { pixels: new Uint32Array(doc.width * doc.height) };
    if (clonedShape) stats.convertedShapes += 1;

    const maskData = pNode.hasPixelMask && pNode.decodeMask ? pNode.decodeMask() : null;
    let revealMask: LayerNode | undefined;
    if (maskData) {
      if (options.maskMode === "bake") {
        bakeMaskIntoBuffers(decoded.pixels, decoded.overscan, doc.width, doc.height, maskData);
        stats.bakedMasks += 1;
      } else if (options.maskMode === "reveal-mask") {
        revealMask = buildRevealMaskLayer(parentId, pNode.name, doc.width, doc.height, maskData);
        stats.convertedMasks += 1;
      }
    }

    const fx = [
      ...convertSmartFiltersToFx(pNode.smartFilters),
      ...convertStylesToFx(pNode.styles, options.blendFallback),
    ];
    if (fx.length > 0) stats.importedFx += fx.length;

    // Non-destructively compensate per-frame pixel offsets when lifting a
    // constant-offset split motion curve onto the parent folder track.
    if (pixelShift && (pixelShift.dx !== 0 || pixelShift.dy !== 0) && !clonedShape) {
      const shifted = shiftLayerNonDestructive(
        {
          id: "",
          kind: "layer",
          name: pNode.name,
          visible: true,
          opacity: 100,
          blendMode: "normal",
          maskMode: "normal",
          parentId,
          pixels: decoded.pixels,
          overscan: decoded.overscan,
        },
        doc.width,
        doc.height,
        pixelShift.dx,
        pixelShift.dy
      );
      decoded = { pixels: shifted.pixels, overscan: shifted.overscan };
    }

    const layerId = crypto.randomUUID();
    if (!firstLayerId) firstLayerId = layerId;

    const layer: LayerNode = {
      id: layerId,
      kind: "layer",
      name: pNode.name,
      visible: pNode.visible,
      opacity: pNode.opacity,
      blendMode: mapBlendWithFallback(
        pNode.blendMode,
        pNode.blendApproximated,
        options.blendFallback
      ),
      maskMode: pNode.isClipped ? "clip" : "normal",
      parentId,
      pixels: decoded.pixels,
      ...(decoded.overscan ? { overscan: decoded.overscan } : {}),
      ...(clonedShape ? { shape: clonedShape } : {}),
      ...(pNode.alphaLocked ? { alphaLocked: true } : {}),
      ...(pNode.locked ? { locked: true } : {}),
      ...(pNode.color ? { color: pNode.color } : {}),
      ...(fx.length > 0 ? { fx } : {}),
      ...(asCelInAnimatedFolder ? { timelineRole: "cel" as const } : {}),
    };

    stats.importedLayers += 1;
    return { layer, revealMask };
  };

  const buildNodeList = (
    rawChildren: ParsedPsdNode[],
    parentId: string | null
  ): DocumentNode[] => {
    const out: DocumentNode[] = [];
    const docDuration = doc.timelineInfo?.durationFrames ?? 1;

    // Collect clipped supported adjustments to attach cleanly to the previous base node
    const pendingClippedAdjustments = new Map<number, ParsedPsdNode[]>();
    let lastBaseIndex = -1;
    for (let i = 0; i < rawChildren.length; i++) {
      const ch = rawChildren[i];
      if (!options.selectedNodeIds.has(ch.id) && !hasAnySelectedInSubtree(ch)) continue;
      if (ch.isAdjustment && ch.isClipped && makeAdjustmentFx(ch) && lastBaseIndex >= 0) {
        const list = pendingClippedAdjustments.get(lastBaseIndex) ?? [];
        list.push(ch);
        pendingClippedAdjustments.set(lastBaseIndex, list);
      } else if (!ch.isAdjustment) {
        lastBaseIndex = i;
      }
    }

    const wrapLowerNodesWithAdjustment = (adjNode: ParsedPsdNode): void => {
      if (options.unclippedAdjustmentMode === "skip" || out.length === 0) return;
      const fxItem = makeAdjustmentFx(adjNode);
      if (!fxItem) return;
      const wrapId = crypto.randomUUID();
      const lower = out.splice(0);
      for (const child of lower) {
        child.parentId = wrapId;
      }
      const wrapper: FolderNode = {
        id: wrapId,
        kind: "folder",
        name: adjNode.name,
        visible: adjNode.visible,
        opacity: adjNode.adjustmentKey === "grdm" ? 100 : adjNode.opacity,
        blendMode: "pass-through",
        maskMode: "normal",
        expanded: false,
        parentId,
        children: lower,
        fx: [fxItem],
        ...(adjNode.color ? { color: adjNode.color } : {}),
      };
      stats.importedFolders += 1;
      stats.importedFx += 1;
      out.push(wrapper);
    };

    for (let i = 0; i < rawChildren.length; i++) {
      const pNode = rawChildren[i];
      if (!hasAnySelectedInSubtree(pNode)) continue;

      if (pNode.isVideo) {
        stats.skippedVideos += 1;
        continue;
      }

      if (pNode.isAdjustment) {
        // Clipped adjustments are attached to their base node; unclipped ones optionally wrap lower siblings.
        if (!pNode.isClipped) {
          wrapLowerNodesWithAdjustment(pNode);
        }
        continue;
      }

      // Check if this layer belongs to an active split-animation group
      const splitGroup = activeGroupsByMember.get(pNode.id);
      if (splitGroup) {
        if (emittedGroups.has(splitGroup.id)) continue;
        emittedGroups.add(splitGroup.id);

        const groupFolderId = crypto.randomUUID();
        const memberNodes = splitGroup.nodeIds
          .map((id) => rawChildren.find((c) => c.id === id))
          .filter((c): c is ParsedPsdNode => Boolean(c && options.selectedNodeIds.has(c.id) && !c.isVideo && !c.isAdjustment));

        if (memberNodes.length >= 2) {
          const folderChildren: DocumentNode[] = [];
          const cels: TimelineCel[] = [];
          const orderedMembers = [...memberNodes].sort((a, b) => {
            const sa = a.timeline ? a.timeline.startFrame + a.timeline.inFrame : 0;
            const sb = b.timeline ? b.timeline.startFrame + b.timeline.inFrame : 0;
            return sa - sb;
          });
          for (const m of orderedMembers) {
            const shift = splitGroup.memberOffsets[m.id];
            const { layer } = buildLeafLayer(m, groupFolderId, true, shift);
            folderChildren.push(layer);
            const tl = m.timeline;
            const startFrame = Math.max(0, tl ? tl.startFrame + tl.inFrame : 0);
            const duration = Math.max(
              1,
              tl ? Math.max(1, tl.outFrame - tl.inFrame) : 1
            );
            cels.push({
              id: crypto.randomUUID(),
              layerId: layer.id,
              startFrame,
              duration,
              isClone: false,
            });
            maxFrame = Math.max(maxFrame, startFrame + duration);
          }
          cels.sort((a, b) => a.startFrame - b.startFrame);
          // TimelineModule numbers animated folder cels from `children.length - 1` (top = #1)
          // down to `0` (bottom = #N), so store earliest frame at the end of `children`.
          folderChildren.reverse();

          const folder: FolderNode = {
            id: groupFolderId,
            kind: "folder",
            name: splitGroup.suggestedName,
            visible: true,
            opacity: 100,
            blendMode: "pass-through",
            maskMode: "normal",
            isAnimated: true,
            expanded: false,
            parentId,
            children: folderChildren,
          };
          const track: TimelineTrack = {
            id: crypto.randomUUID(),
            nodeId: groupFolderId,
            collapsed: false,
            cels,
            keyframes: convertPositionKeys(splitGroup.positionKeys, 0),
            opacityKeyframes: convertOpacityKeys(splitGroup.opacityKeys, 0),
          };
          const dedup = deduplicateAnimatedFolderCels(
            folder,
            track,
            options.mergeIdenticalFrames !== false,
            options.detectClones !== false
          );
          stats.mergedCels += dedup.mergedCels;
          stats.cloneCels += dedup.cloneCels;
          stats.importedLayers -= dedup.mergedCels + dedup.cloneCels;
          if (firstLayerId && dedup.idRedirects.has(firstLayerId)) {
            firstLayerId = dedup.idRedirects.get(firstLayerId) ?? firstLayerId;
          }
          tracks.push(track);
          stats.importedFolders += 1;
          stats.foldedGroups += 1;
          stats.animatedTracks += 1;
          out.push(folder);
          continue;
        }
      }

      if (pNode.kind === "folder" && pNode.children) {
        const folderId = crypto.randomUUID();
        const selectedKids = pNode.children.filter(
          (k) => !k.isVideo && !k.isAdjustment && hasAnySelectedInSubtree(k)
        );

        // Determine whether this folder qualifies as a single-line animated folder
        const kidScopes = selectedKids.map((k) => {
          const tl = k.timeline;
          const start = Math.max(0, tl ? tl.startFrame + tl.inFrame : 0);
          const end = tl
            ? Math.max(start + 1, tl.startFrame + tl.outFrame)
            : Math.max(start + 1, docDuration);
          return { node: k, start, end };
        });

        const hasTrimmedOrAnimatedKids = kidScopes.some(
          (ks) =>
            ks.node.kind === "layer" &&
            (ks.node.timeline?.positionKeys.length ||
              ks.node.timeline?.opacityKeys.length ||
              ks.start > 0 ||
              ks.end - ks.start < docDuration)
        );
        const allLeafKids = selectedKids.every((k) => k.kind === "layer" && !k.hasPixelMask);
        const nonOverlapping = intervalsNonOverlapping(kidScopes);
        const makeAnimatedFolder =
          allLeafKids && selectedKids.length >= 2 && hasTrimmedOrAnimatedKids && nonOverlapping;

        const fx = [
          ...convertSmartFiltersToFx(pNode.smartFilters),
          ...convertStylesToFx(pNode.styles, options.blendFallback),
        ];
        const clippedAdjustments = pendingClippedAdjustments.get(i);
        if (clippedAdjustments) {
          for (const adj of clippedAdjustments) {
            const fxItem = makeAdjustmentFx(adj);
            if (fxItem) fx.push(fxItem);
          }
        }
        if (fx.length > 0) stats.importedFx += fx.length;

        const folder: FolderNode = {
          id: folderId,
          kind: "folder",
          name: pNode.name,
          visible: pNode.visible,
          opacity: pNode.opacity,
          blendMode: mapBlendWithFallback(
            pNode.blendMode,
            pNode.blendApproximated,
            options.blendFallback
          ),
          maskMode: pNode.isClipped ? "clip" : "normal",
          expanded: false,
          parentId,
          children: [],
          ...(pNode.locked ? { locked: true } : {}),
          ...(pNode.color ? { color: pNode.color } : {}),
          ...(fx.length > 0 ? { fx } : {}),
        };

        if (makeAnimatedFolder) {
          folder.isAnimated = true;
          const cels: TimelineCel[] = [];
          // If all selected children belong to a single active split-animation
          // group and the folder itself has no own keyframes, lift the merged
          // keyframes directly onto this folder (no redundant wrapper folder!).
          const ftl = pNode.timeline;
          const folderHasOwnKeys = Boolean(
            ftl && (ftl.positionKeys.length > 0 || ftl.opacityKeys.length > 0)
          );
          const candidateGroups = new Set<SplitAnimationGroup>();
          let allInSameGroup = selectedKids.length >= 2 && !folderHasOwnKeys;
          for (const k of selectedKids) {
            const grp = activeGroupsByMember.get(k.id);
            if (!grp) {
              allInSameGroup = false;
              break;
            }
            candidateGroups.add(grp);
          }
          const liftedGroup =
            allInSameGroup && candidateGroups.size === 1
              ? [...candidateGroups][0]
              : null;

          const orderedKids = [...kidScopes].sort((a, b) => a.start - b.start);
          for (const ks of orderedKids) {
            const shift = liftedGroup ? liftedGroup.memberOffsets[ks.node.id] : undefined;
            const { layer } = buildLeafLayer(ks.node, folderId, true, shift);
            folder.children.push(layer);
            const dur = Math.max(1, ks.end - ks.start);
            cels.push({
              id: crypto.randomUUID(),
              layerId: layer.id,
              startFrame: ks.start,
              duration: dur,
              isClone: false,
            });
            maxFrame = Math.max(maxFrame, ks.end);
          }
          cels.sort((a, b) => a.startFrame - b.startFrame);
          // TimelineModule numbers animated folder cels from `children.length - 1` (top = #1)
          // down to `0` (bottom = #N), so store earliest frame at the end of `children`.
          folder.children.reverse();

          const folderTrack: TimelineTrack = liftedGroup
            ? {
                id: crypto.randomUUID(),
                nodeId: folderId,
                collapsed: false,
                cels,
                keyframes: convertPositionKeys(liftedGroup.positionKeys, 0),
                opacityKeyframes: convertOpacityKeys(liftedGroup.opacityKeys, 0),
              }
            : {
                id: crypto.randomUUID(),
                nodeId: folderId,
                collapsed: false,
                cels,
                keyframes: ftl ? convertPositionKeys(ftl.positionKeys, 0) : [],
                opacityKeyframes: ftl ? convertOpacityKeys(ftl.opacityKeys, 0) : [],
              };
          if (liftedGroup) {
            stats.foldedGroups += 1;
          }
          const dedup = deduplicateAnimatedFolderCels(
            folder,
            folderTrack,
            options.mergeIdenticalFrames !== false,
            options.detectClones !== false
          );
          stats.mergedCels += dedup.mergedCels;
          stats.cloneCels += dedup.cloneCels;
          stats.importedLayers -= dedup.mergedCels + dedup.cloneCels;
          if (firstLayerId && dedup.idRedirects.has(firstLayerId)) {
            firstLayerId = dedup.idRedirects.get(firstLayerId) ?? firstLayerId;
          }
          tracks.push(folderTrack);
          stats.animatedTracks += 1;
        } else {
          folder.children = buildNodeList(pNode.children, folderId);
          // Attach folder-level animation track if the folder itself has keyframes
          const ftl = pNode.timeline;
          if (ftl && (ftl.positionKeys.length > 0 || ftl.opacityKeys.length > 0)) {
            folder.isAnimated = true;
            const start = Math.max(0, ftl.startFrame + ftl.inFrame);
            const end = Math.max(start + 1, ftl.startFrame + ftl.outFrame);
            maxFrame = Math.max(maxFrame, end);
            tracks.push({
              id: crypto.randomUUID(),
              nodeId: folderId,
              collapsed: false,
              cels: [],
              keyframes: convertPositionKeys(ftl.positionKeys, 0),
              opacityKeyframes: convertOpacityKeys(ftl.opacityKeys, 0),
            });
            stats.animatedTracks += 1;
          }
        }

        stats.importedFolders += 1;
        out.push(folder);

        if (pNode.hasPixelMask && pNode.decodeMask) {
          const folderMask = pNode.decodeMask();
          if (folderMask && options.maskMode === "reveal-mask") {
            out.push(buildRevealMaskLayer(parentId, pNode.name, doc.width, doc.height, folderMask));
            stats.convertedMasks += 1;
          }
        }
        continue;
      }

      // Regular leaf layer
      const { layer, revealMask } = buildLeafLayer(pNode, parentId, false);
      const clippedAdjustments = pendingClippedAdjustments.get(i);
      if (clippedAdjustments) {
        const list = layer.fx ? [...layer.fx] : [];
        for (const adj of clippedAdjustments) {
          const fxItem = makeAdjustmentFx(adj);
          if (fxItem) {
            list.push(fxItem);
            stats.importedFx += 1;
          }
        }
        if (list.length > 0) layer.fx = list;
      }

      const tl = pNode.timeline;
      const hasTrackAnim = Boolean(
        tl &&
          (tl.positionKeys.length > 0 ||
            tl.opacityKeys.length > 0 ||
            (docDuration > 1 && (tl.startFrame + tl.inFrame > 0 || tl.outFrame - tl.inFrame < docDuration)))
      );

      if (tl && hasTrackAnim) {
        const startFrame = Math.max(0, tl.startFrame + tl.inFrame);
        const duration = Math.max(1, tl.outFrame - tl.inFrame);
        layer.timelineRole = "track";
        tracks.push({
          id: crypto.randomUUID(),
          nodeId: layer.id,
          collapsed: false,
          cels: [
            {
              id: crypto.randomUUID(),
              layerId: layer.id,
              startFrame,
              duration,
              isClone: false,
            },
          ],
          keyframes: convertPositionKeys(tl.positionKeys, 0),
          opacityKeyframes: convertOpacityKeys(tl.opacityKeys, 0),
        });
        maxFrame = Math.max(maxFrame, startFrame + duration);
        stats.animatedTracks += 1;
      }

      out.push(layer);
      if (revealMask) {
        out.push(revealMask);
      }
    }

    return out;
  };

  const nodes = buildNodeList(doc.children, null);
  const totalFrames = Math.max(
    MIN_TIMELINE_FRAMES,
    maxFrame > 0 ? maxFrame + 5 : (doc.timelineInfo?.durationFrames ?? MIN_TIMELINE_FRAMES)
  );

  const playRanges: TimelinePlayRange[] = [];
  let activeRangeId: string | null = null;
  if (
    options.importWorkRange &&
    doc.timelineInfo &&
    doc.timelineInfo.workInFrame !== null &&
    doc.timelineInfo.workOutFrame !== null &&
    doc.timelineInfo.workOutFrame - doc.timelineInfo.workInFrame >= 2
  ) {
    const rangeId = crypto.randomUUID();
    playRanges.push({
      id: rangeId,
      name: "Work Area",
      startFrame: Math.max(0, doc.timelineInfo.workInFrame),
      endFrame: Math.max(
        doc.timelineInfo.workInFrame + 1,
        doc.timelineInfo.workOutFrame - 1
      ),
      color: "palette:4",
    });
    activeRangeId = rangeId;
  }

  return {
    width: doc.width,
    height: doc.height,
    nodes,
    timeline: {
      version: 1,
      fps: safeFps,
      currentFrame: activeRangeId ? playRanges[0].startFrame : 0,
      totalFrames,
      panelOpen: tracks.length > 0,
      tracks,
      playRanges,
      activeRangeId,
    },
    smartSources,
    firstLayerId,
    stats,
  };
}

/**
 * Full async PSD conversion that also extracts selected embedded/linked Smart
 * Objects (`lnk2` `.psb` / raster) into native Pryma `SmartObjectSource` entries
 * and converts `sheetTransformTrack` keyframes into `transformKeyframes`.
 */
export async function convertPsdToPrymaWithSmartObjects(
  doc: ParsedPsdDocument,
  options: PsdImportOptions,
  splitGroups: SplitAnimationGroup[],
  serializeDocumentFn?: SerializeDocFn
): Promise<PsdConversionResult> {
  const runNested = async (
    nestedDoc: ParsedPsdDocument,
    nestedOptions: PsdImportOptions,
    smartCtx: PsdSmartObjectContext
  ): Promise<PsdConversionResult> => {
    const base = convertPsdToPryma(nestedDoc, nestedOptions, []);
    if (!options.importSmartObjects || !smartCtx.serializeDocumentFn) {
      return base;
    }

    const layerIdToPsdNode = new Map<string, ParsedPsdNode>();
    const mapByOrder = (pNodes: ParsedPsdNode[], dNodes: DocumentNode[]): void => {
      // Match Smart Objects reliably by name + layer kind fallback within siblings
      for (const dn of dNodes) {
        if (dn.kind === "folder") {
          const matchFolder = pNodes.find((p) => p.kind === "folder" && p.name === dn.name);
          if (matchFolder?.children) {
            mapByOrder(matchFolder.children, dn.children);
          } else {
            // Handle synthetic wrapper folders created for unclipped adjustment layers.
            mapByOrder(pNodes, dn.children);
          }
          continue;
        }
        const matchLeaf = pNodes.find(
          (p) =>
            p.kind === "layer" &&
            p.isSmartObject &&
            p.smartLink &&
            p.name === dn.name &&
            !layerIdToPsdNode.has(dn.id)
        );
        if (matchLeaf) {
          layerIdToPsdNode.set(dn.id, matchLeaf);
        }
      }
    };
    mapByOrder(nestedDoc.children, base.nodes);

    const hydrateNode = async (dn: DocumentNode): Promise<void> => {
      if (dn.kind === "folder") {
        for (const ch of dn.children) await hydrateNode(ch);
        return;
      }
      const pNode = layerIdToPsdNode.get(dn.id);
      if (!pNode) return;
      const src = await resolvePsdSmartObjectSource(nestedDoc, pNode, nestedOptions, smartCtx);
      if (!src) return;
      dn.smart = buildSmartObjectInstanceFromPsd(pNode, src, base.width, base.height);
      base.smartSources[src.id] = src;
      base.stats.convertedSmartObjects += 1;

      const tKeys = pNode.timeline?.transformKeys ?? [];
      if (tKeys.length > 0) {
        const convertedKeys = convertPsdTransformKeys(tKeys, 0);
        let tr = base.timeline.tracks.find((t) => t.nodeId === dn.id);
        if (!tr) {
          dn.timelineRole = "track";
          tr = {
            id: crypto.randomUUID(),
            nodeId: dn.id,
            collapsed: false,
            cels: [
              {
                id: crypto.randomUUID(),
                layerId: dn.id,
                startFrame: Math.max(0, pNode.timeline ? pNode.timeline.startFrame + pNode.timeline.inFrame : 0),
                duration: Math.max(1, pNode.timeline ? pNode.timeline.outFrame - pNode.timeline.inFrame : 1),
                isClone: false,
              },
            ],
            keyframes: convertedKeys.positionKeys,
            opacityKeyframes: [],
            transformKeyframes: convertedKeys.transformKeys,
          };
          base.timeline.tracks.push(tr);
        } else {
          tr.transformKeyframes = convertedKeys.transformKeys;
          if (tr.keyframes.length === 0) tr.keyframes = convertedKeys.positionKeys;
        }
      }
    };

    for (const dn of base.nodes) await hydrateNode(dn);
    Object.assign(base.smartSources, smartCtx.sources);
    return base;
  };

  const base = convertPsdToPryma(doc, options, splitGroups);
  if (!options.importSmartObjects || !serializeDocumentFn || doc.stats.smartObjects === 0) {
    return base;
  }

  const rootCtx: PsdSmartObjectContext = {
    serializeDocumentFn,
    depth: 0,
    sourceByLinkUid: new Map(),
    sources: {},
    convertNestedPsd: runNested,
  };

  const layerIdToPsdNode = new Map<string, ParsedPsdNode>();
  const usedPsdIds = new Set<string>();
  const matchTree = (pNodes: ParsedPsdNode[], dNodes: DocumentNode[]): void => {
    for (const dn of dNodes) {
      if (dn.kind === "folder") {
        const mf = pNodes.find((p) => p.kind === "folder" && p.name === dn.name && !usedPsdIds.has(p.id));
        if (mf?.children) {
          usedPsdIds.add(mf.id);
          matchTree(mf.children, dn.children);
        } else {
          // Handle synthetic wrapper folders created for unclipped adjustment layers.
          matchTree(pNodes, dn.children);
        }
        continue;
      }
      const ml = pNodes.find(
        (p) =>
          p.kind === "layer" &&
          p.isSmartObject &&
          p.smartLink &&
          p.name === dn.name &&
          !usedPsdIds.has(p.id)
      );
      if (ml) {
        usedPsdIds.add(ml.id);
        layerIdToPsdNode.set(dn.id, ml);
      }
    }
  };
  matchTree(doc.children, base.nodes);

  const hydrate = async (dn: DocumentNode): Promise<void> => {
    if (dn.kind === "folder") {
      for (const ch of dn.children) await hydrate(ch);
      return;
    }
    const pNode = layerIdToPsdNode.get(dn.id);
    if (!pNode) return;
    const src = await resolvePsdSmartObjectSource(doc, pNode, options, rootCtx);
    if (!src) return;
    dn.smart = buildSmartObjectInstanceFromPsd(pNode, src, base.width, base.height);
    base.smartSources[src.id] = src;
    base.stats.convertedSmartObjects += 1;

    const tKeys = pNode.timeline?.transformKeys ?? [];
    if (tKeys.length > 0) {
      const convertedKeys = convertPsdTransformKeys(tKeys, 0);
      let tr = base.timeline.tracks.find((t) => t.nodeId === dn.id);
      if (!tr) {
        dn.timelineRole = "track";
        tr = {
          id: crypto.randomUUID(),
          nodeId: dn.id,
          collapsed: false,
          cels: [
            {
              id: crypto.randomUUID(),
              layerId: dn.id,
              startFrame: Math.max(0, pNode.timeline ? pNode.timeline.startFrame + pNode.timeline.inFrame : 0),
              duration: Math.max(1, pNode.timeline ? pNode.timeline.outFrame - pNode.timeline.inFrame : 1),
              isClone: false,
            },
          ],
          keyframes: convertedKeys.positionKeys,
          opacityKeyframes: [],
          transformKeyframes: convertedKeys.transformKeys,
        };
        base.timeline.tracks.push(tr);
      } else {
        tr.transformKeyframes = convertedKeys.transformKeys;
        if (tr.keyframes.length === 0) tr.keyframes = convertedKeys.positionKeys;
      }
    }
  };

  for (const dn of base.nodes) await hydrate(dn);
  return base;
}
