import {
  createDefaultGoldenGuideSettings,
  createDefaultSmartObjectInstance,
  decodeRasterMediaBytes,
  DEFAULT_GUIDE_COLOR,
  detectRasterMediaFormat,
  extractFileNameBase,
  MIN_TIMELINE_FRAMES,
  normalizeColorHistory,
  type DocumentNode,
  type DocumentState,
  type LayerNode,
  type SmartObjectInstance,
  type SmartObjectPlayRangeMeta,
  type SmartObjectSource,
  type TimelineData,
  type TimelineSmartTransformKey,
  type TimelineTransformKey,
} from "../../core";
import { extractSmartLinkBytes } from "./psdDescriptor";
import { parsePsdBuffer } from "./psdParser";
import type {
  ParsedPsdDocument,
  ParsedPsdNode,
  PsdImportOptions,
  PsdTransformKey,
} from "./psdTypes";

export const MAX_PSD_SMART_DEPTH = 3;

export type SerializeDocFn = (state: DocumentState) => Promise<Uint8Array>;

export interface PsdSmartObjectContext {
  serializeDocumentFn?: SerializeDocFn;
  depth: number;
  /** Deduplication cache keyed by Photoshop `lnk2` unique ID. */
  sourceByLinkUid: Map<string, SmartObjectSource>;
  /** All created SmartObjectSource entries for the current document. */
  sources: Record<string, SmartObjectSource>;
  /** Conversion callback injected by `psdToPryma` to avoid circular imports. */
  convertNestedPsd: (
    nestedDoc: ParsedPsdDocument,
    nestedOptions: PsdImportOptions,
    smartCtx: PsdSmartObjectContext
  ) => Promise<{
    width: number;
    height: number;
    nodes: DocumentNode[];
    timeline: TimelineData;
    smartSources: Record<string, SmartObjectSource>;
    firstLayerId: string | null;
  }>;
}

function buildMinimalDocState(
  name: string,
  width: number,
  height: number,
  nodes: DocumentNode[],
  timeline: TimelineData,
  smartSources: Record<string, SmartObjectSource>,
  activeNodeId: string | null
): DocumentState {
  return {
    id: crypto.randomUUID(),
    name,
    width,
    height,
    nodes,
    activeNodeId,
    selectionMask: new Uint8Array(Math.max(1, width * height)),
    hasSelection: false,
    selectionBounds: null,
    primaryColor: 0xff000000,
    secondaryColor: 0xffffffff,
    colorHistory: normalizeColorHistory(),
    tabColor: null,
    camera: null,
    rulers: {
      rulersVisible: false,
      guidesVisible: true,
      pixelGridMode: "off",
      snapStep: 5,
      guideColor: DEFAULT_GUIDE_COLOR,
      guideStyle: "solid",
      guideOpacity: 85,
      guides: [],
      gridGuideVisible: true,
      gridGuideMode: "ortho",
      gridGuideV: [null, null, null, null],
      gridGuideH: [null, null, null, null],
      gridGuideDiag: null,
      tiledMode: "off",
      tiledGridSize: 3,
      tiledOpacity: 100,
      tiledShowBorder: true,
      goldenGuide: createDefaultGoldenGuideSettings(),
    },
    timeline,
    references: [],
    symmetry: {
      enabled: false,
      activeSourceId: null,
      sources: [],
    },
    ...(Object.keys(smartSources).length > 0 ? { smartSources } : {}),
  };
}

function isPsdBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 6 &&
    bytes[0] === 0x38 && // '8'
    bytes[1] === 0x42 && // 'B'
    bytes[2] === 0x50 && // 'P'
    bytes[3] === 0x53 // 'S'
  );
}

function collectAllNonVideoIds(nodes: ParsedPsdNode[], out = new Set<string>()): Set<string> {
  for (const n of nodes) {
    if (!n.isVideo) out.add(n.id);
    if (n.children) collectAllNonVideoIds(n.children, out);
  }
  return out;
}

/**
 * Resolves a PSD Smart Object node's embedded (`lnk2`) or linked (`lnkE`) payload
 * into a native Pryma `SmartObjectSource` (deduplicated across instances sharing
 * the same `uniqueId`). Returns `null` when unavailable or beyond `maxDepth`.
 */
export async function resolvePsdSmartObjectSource(
  parentDoc: ParsedPsdDocument,
  pNode: ParsedPsdNode,
  options: PsdImportOptions,
  ctx: PsdSmartObjectContext
): Promise<SmartObjectSource | null> {
  const link = pNode.smartLink;
  if (!link || !ctx.serializeDocumentFn || ctx.depth >= MAX_PSD_SMART_DEPTH) {
    return null;
  }

  const cached = ctx.sourceByLinkUid.get(link.uniqueId);
  if (cached) {
    return cached;
  }

  if (link.isExternal) {
    const missingSrc: SmartObjectSource = {
      id: crypto.randomUUID(),
      name: extractFileNameBase(link.fileName) || pNode.name,
      kind: "linked",
      format: "pryma",
      naturalWidth: Math.max(1, pNode.smartMeta?.width || pNode.right - pNode.left || parentDoc.width),
      naturalHeight: Math.max(1, pNode.smartMeta?.height || pNode.bottom - pNode.top || parentDoc.height),
      frameCount: Math.max(1, pNode.smartMeta?.frameCount ?? 1),
      fps: parentDoc.timelineInfo?.frameRate ?? 12,
      playRanges: [],
      updatedAt: Date.now(),
      relativePath: link.fileName,
      status: "missing",
      errorMessage: `External Photoshop linked file "${link.fileName}" needs to be relinked.`,
    };
    ctx.sourceByLinkUid.set(link.uniqueId, missingSrc);
    ctx.sources[missingSrc.id] = missingSrc;
    return missingSrc;
  }

  const payload = extractSmartLinkBytes(parentDoc.rawBytes, link);
  if (!payload || payload.length === 0) return null;

  try {
    if (isPsdBytes(payload)) {
      const nestedDoc = parsePsdBuffer(payload, link.fileName || `${pNode.name}.psb`, null);
      const nestedIds = collectAllNonVideoIds(nestedDoc.children);
      const nestedCtx: PsdSmartObjectContext = {
        serializeDocumentFn: ctx.serializeDocumentFn,
        depth: ctx.depth + 1,
        sourceByLinkUid: new Map(),
        sources: {},
        convertNestedPsd: ctx.convertNestedPsd,
      };
      const nestedOptions: PsdImportOptions = {
        destination: "new",
        maskMode: options.maskMode,
        blendFallback: options.blendFallback,
        foldSplitAnimations: options.foldSplitAnimations,
        disabledSplitGroupIds: new Set(),
        importWorkRange: false,
        fps: nestedDoc.timelineInfo
          ? Math.max(1, Math.min(60, Math.round(nestedDoc.timelineInfo.frameRate)))
          : options.fps,
        selectedNodeIds: nestedIds,
      };

      const converted = await ctx.convertNestedPsd(nestedDoc, nestedOptions, nestedCtx);
      if (converted.nodes.length === 0) return null;

      const state = buildMinimalDocState(
        extractFileNameBase(link.fileName) || pNode.name,
        converted.width,
        converted.height,
        converted.nodes,
        converted.timeline,
        converted.smartSources,
        converted.firstLayerId
      );
      const prymaBytes = await ctx.serializeDocumentFn(state);
      const playRanges: SmartObjectPlayRangeMeta[] = (converted.timeline.playRanges ?? []).map(
        (r) => ({
          id: r.id,
          name: r.name,
          startFrame: r.startFrame,
          endFrame: r.endFrame,
          color: r.color,
        })
      );

      let frameCount = 1;
      for (const tr of converted.timeline.tracks) {
        for (const c of tr.cels) {
          frameCount = Math.max(frameCount, c.startFrame + Math.max(1, c.duration));
        }
      }

      const source: SmartObjectSource = {
        id: crypto.randomUUID(),
        name: extractFileNameBase(link.fileName) || pNode.name,
        kind: "embedded",
        format: "pryma",
        naturalWidth: converted.width,
        naturalHeight: converted.height,
        frameCount: Math.max(1, frameCount),
        fps: converted.timeline.fps,
        playRanges,
        updatedAt: Date.now(),
        prymaBytes,
        byteLength: prymaBytes.byteLength,
        status: "ok",
      };
      ctx.sourceByLinkUid.set(link.uniqueId, source);
      ctx.sources[source.id] = source;
      return source;
    }

    // Embedded raster file (.png / .jpg / .webp / .gif)
    const fmt = detectRasterMediaFormat(link.fileName);
    if (!fmt) return null;
    const decoded = await decodeRasterMediaBytes(payload, fmt);
    if (!decoded || decoded.frames.length === 0) return null;

    const frameLayers: LayerNode[] = decoded.frames.map((frame, idx) => ({
      id: crypto.randomUUID(),
      kind: "layer",
      name: decoded.frames.length > 1 ? `Frame ${idx + 1}` : extractFileNameBase(link.fileName) || pNode.name,
      visible: true,
      opacity: 100,
      blendMode: "normal",
      maskMode: "normal",
      parentId: null,
      pixels: frame.pixels,
    }));

    const tl: TimelineData = {
      version: 1,
      fps: options.fps,
      currentFrame: 0,
      totalFrames: Math.max(MIN_TIMELINE_FRAMES, frameLayers.length + 2),
      panelOpen: frameLayers.length > 1,
      tracks: [],
      playRanges: [],
      activeRangeId: null,
    };

    const state = buildMinimalDocState(
      extractFileNameBase(link.fileName) || pNode.name,
      decoded.width,
      decoded.height,
      frameLayers,
      tl,
      {},
      frameLayers[0]?.id ?? null
    );
    const prymaBytes = await ctx.serializeDocumentFn(state);

    const source: SmartObjectSource = {
      id: crypto.randomUUID(),
      name: extractFileNameBase(link.fileName) || pNode.name,
      kind: "embedded",
      format: "pryma",
      naturalWidth: decoded.width,
      naturalHeight: decoded.height,
      frameCount: frameLayers.length,
      fps: options.fps,
      playRanges: [],
      updatedAt: Date.now(),
      prymaBytes,
      byteLength: prymaBytes.byteLength,
      status: "ok",
    };
    ctx.sourceByLinkUid.set(link.uniqueId, source);
    ctx.sources[source.id] = source;
    return source;
  } catch {
    return null;
  }
}

/**
 * Computes a native `SmartObjectInstance` placement matching the PSD layer's
 * transformed corner quad (`SoLd.Trnf`) or bounding rect.
 */
export function buildSmartObjectInstanceFromPsd(
  pNode: ParsedPsdNode,
  source: SmartObjectSource,
  docW: number,
  docH: number
): SmartObjectInstance {
  const base = createDefaultSmartObjectInstance(source, docW, docH);
  const trnf = pNode.smartMeta?.transform;
  if (trnf && trnf.length >= 8) {
    // Trnf = [tlX, tlY, trX, trY, brX, brY, blX, blY]
    const cx = (trnf[0] + trnf[2] + trnf[4] + trnf[6]) / 4;
    const cy = (trnf[1] + trnf[3] + trnf[5] + trnf[7]) / 4;
    const topDx = trnf[2] - trnf[0];
    const topDy = trnf[3] - trnf[1];
    const leftDx = trnf[6] - trnf[0];
    const leftDy = trnf[7] - trnf[1];
    const w = Math.hypot(topDx, topDy);
    const h = Math.hypot(leftDx, leftDy);
    const angleDeg = (Math.atan2(topDy, topDx) * 180) / Math.PI;
    base.x = cx - source.naturalWidth / 2;
    base.y = cy - source.naturalHeight / 2;
    base.scaleX = source.naturalWidth > 0 ? w / source.naturalWidth : 1;
    base.scaleY = source.naturalHeight > 0 ? h / source.naturalHeight : 1;
    base.angleDeg = Number.isFinite(angleDeg) ? angleDeg : 0;
  } else {
    const bw = pNode.right - pNode.left;
    const bh = pNode.bottom - pNode.top;
    if (bw > 0 && bh > 0 && source.naturalWidth > 0 && source.naturalHeight > 0) {
      base.x = pNode.left + (bw - source.naturalWidth) / 2;
      base.y = pNode.top + (bh - source.naturalHeight) / 2;
      base.scaleX = bw / source.naturalWidth;
      base.scaleY = bh / source.naturalHeight;
    }
  }
  base.sampler = "crisp";
  base.mode = source.frameCount > 1 ? "animated" : "freeze";
  return base;
}

/**
 * Converts Photoshop `sheetTransformTrack` (`Trnf`) keyframes into native
 * Pryma `TimelineSmartTransformKey[]` and relative `TimelineTransformKey[]`.
 */
export function convertPsdTransformKeys(
  keys: PsdTransformKey[],
  minFrame = 0
): {
  transformKeys: TimelineSmartTransformKey[];
  positionKeys: TimelineTransformKey[];
} {
  if (keys.length === 0) return { transformKeys: [], positionKeys: [] };
  const sorted = [...keys].sort((a, b) => a.frame - b.frame);
  const rest = sorted.find((k) => k.frame >= minFrame) ?? sorted[0];

  const transformKeys: TimelineSmartTransformKey[] = [];
  const positionKeys: TimelineTransformKey[] = [];

  for (const k of sorted) {
    const frame = Math.max(minFrame, k.frame);
    const outEase =
      k.interp === "hold"
        ? { type: "hold" as const, x: 1, y: 0 }
        : { type: "linear" as const, x: 0.33, y: 0.33 };
    const inEase = { type: "linear" as const, x: 0.33, y: 0.33 };

    transformKeys.push({
      frame,
      scaleX: k.scaleX,
      scaleY: k.scaleY,
      angleDeg: k.rotationDeg,
      skewXDeg: k.skewXDeg,
      skewYDeg: k.skewYDeg,
      inEase,
      outEase,
    });
    positionKeys.push({
      frame,
      x: Math.round(k.translateX - rest.translateX),
      y: Math.round(k.translateY - rest.translateY),
      inEase: { ...inEase },
      outEase: { ...outEase },
    });
  }

  return { transformKeys, positionKeys };
}
