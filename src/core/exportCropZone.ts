import { evaluateTimelineOverrides, type TimelineNodeOverride } from "./timelineEval";
import type {
  Anchor3x3,
  DocumentNode,
  DocumentState,
  ExportCropFrameRange,
  ExportCropPadding,
  ExportCropSizeSnap,
  ExportCropZone,
  ExportFormat,
  ExportFrameSource,
  ExportGifLoopMode,
  ExportSpriteLayoutMode,
  ExportZoneSettings,
  LayerNode,
  Rect,
} from "./types";

export const ANCHOR_3X3_LIST: readonly Anchor3x3[] = [
  "top-left",
  "top-center",
  "top-right",
  "middle-left",
  "center",
  "middle-right",
  "bottom-left",
  "bottom-center",
  "bottom-right",
] as const;

const VALID_ANCHOR_SET = new Set<string>(ANCHOR_3X3_LIST);

export const DEFAULT_CROP_PADDING: ExportCropPadding = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
};

/** Maximum integer export scale factor supported across UI, serialization, and rendering. */
export const MAX_EXPORT_SCALE = 100;

/**
 * Maps a 3x3 anchor preset to normalized ratios (rx, ry) in {0, 0.5, 1}.
 */
export function getAnchorRatios(anchor: Anchor3x3): { rx: number; ry: number } {
  switch (anchor) {
    case "top-left":
      return { rx: 0, ry: 0 };
    case "top-center":
      return { rx: 0.5, ry: 0 };
    case "top-right":
      return { rx: 1, ry: 0 };
    case "middle-left":
      return { rx: 0, ry: 0.5 };
    case "center":
      return { rx: 0.5, ry: 0.5 };
    case "middle-right":
      return { rx: 1, ry: 0.5 };
    case "bottom-left":
      return { rx: 0, ry: 1 };
    case "bottom-center":
      return { rx: 0.5, ry: 1 };
    case "bottom-right":
      return { rx: 1, ry: 1 };
  }
}

/**
 * Sanitizes a single folder or file name segment for cross-platform paths.
 */
export function sanitizeExportPathSegment(raw: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\.+$/g, "")
    .trim();
  return cleaned;
}

/**
 * Normalizes a relative subfolder path (using `/` separators), dropping empty
 * or traversal (`..`, `.`) segments so exports never escape the target directory.
 */
export function normalizeExportSubfolder(raw: string): string {
  return raw
    .split(/[\\/]+/)
    .map((s) => sanitizeExportPathSegment(s))
    .filter((s) => s.length > 0 && s !== "." && s !== "..")
    .join("/");
}

function normalizeExportFormat(raw: unknown): ExportFormat {
  if (raw === "gif" || raw === "webp" || raw === "jpg" || raw === "spritesheet") {
    return raw;
  }
  return "spritesheet";
}

function normalizeOpaqueColor(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  return ((raw & 0x00ffffff) | 0xff000000) >>> 0;
}

/**
 * Returns default ExportZoneSettings for a node or full canvas.
 */
export function createDefaultExportSettings(
  subfolder = "",
  gifFps?: number
): ExportZoneSettings {
  return {
    format: "spritesheet",
    includePngSequence: false,
    scale: 1,
    subfolder: normalizeExportSubfolder(subfolder),
    frameSource: "folder",
    spriteLayout: "auto",
    spriteCols: 1,
    spriteRows: 1,
    spriteSpacing: 0,
    appendGridSuffix: false,
    gifFps,
    gifLoop: "forever",
    gifTransparent: true,
    gifBgColor: 0xff000000,
    webpFps: gifFps,
    webpLoop: "forever",
    webpTransparent: true,
    webpBgColor: 0xff000000,
    jpgQuality: 90,
    jpgBgColor: 0xffffffff,
  };
}

/**
 * Returns a deep clone of an ExportZoneSettings object.
 */
export function cloneExportZoneSettings(
  settings: ExportZoneSettings
): ExportZoneSettings {
  const gifBgColor = normalizeOpaqueColor(settings.gifBgColor);
  const webpBgColor = normalizeOpaqueColor(settings.webpBgColor);
  const jpgBgColor = normalizeOpaqueColor(settings.jpgBgColor);
  return {
    format: normalizeExportFormat(settings.format),
    includePngSequence: Boolean(settings.includePngSequence),
    scale: Math.max(1, Math.min(MAX_EXPORT_SCALE, Math.round(settings.scale || 1))),
    subfolder: settings.subfolder,
    frameSource: settings.frameSource === "range" ? "range" : "folder",
    ...(settings.playRangeId ? { playRangeId: settings.playRangeId } : {}),
    spriteLayout: settings.spriteLayout === "custom" ? "custom" : "auto",
    spriteCols: Math.max(1, Math.round(settings.spriteCols || 1)),
    spriteRows: Math.max(1, Math.round(settings.spriteRows || 1)),
    spriteSpacing: Math.max(0, Math.min(64, Math.round(settings.spriteSpacing || 0))),
    appendGridSuffix: Boolean(settings.appendGridSuffix),
    ...(settings.gifFps !== undefined
      ? { gifFps: Math.max(1, Math.min(120, Math.round(settings.gifFps))) }
      : {}),
    gifLoop: settings.gifLoop === "once" ? "once" : "forever",
    gifTransparent: settings.gifTransparent !== false,
    ...(gifBgColor !== undefined ? { gifBgColor } : {}),
    ...(settings.webpFps !== undefined
      ? { webpFps: Math.max(1, Math.min(120, Math.round(settings.webpFps))) }
      : {}),
    webpLoop: settings.webpLoop === "once" ? "once" : "forever",
    webpTransparent: settings.webpTransparent !== false,
    ...(webpBgColor !== undefined ? { webpBgColor } : {}),
    jpgQuality:
      settings.jpgQuality !== undefined
        ? Math.max(1, Math.min(100, Math.round(settings.jpgQuality)))
        : 90,
    ...(jpgBgColor !== undefined ? { jpgBgColor } : {}),
  };
}

/**
 * Normalizes an arbitrary deserialized object into valid ExportZoneSettings.
 */
export function normalizeExportZoneSettings(
  raw: unknown
): ExportZoneSettings | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const format = normalizeExportFormat(r.format);
  const spriteLayout: ExportSpriteLayoutMode =
    r.spriteLayout === "custom" ? "custom" : "auto";
  const gifLoop: ExportGifLoopMode = r.gifLoop === "once" ? "once" : "forever";
  const webpLoop: ExportGifLoopMode = r.webpLoop === "once" ? "once" : "forever";
  const intClamped = (
    v: unknown,
    fallback: number,
    min: number,
    max: number
  ): number => {
    if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
    return Math.max(min, Math.min(max, Math.round(v)));
  };
  const gifFps =
    typeof r.gifFps === "number" && Number.isFinite(r.gifFps)
      ? Math.max(1, Math.min(120, Math.round(r.gifFps)))
      : undefined;
  const webpFps =
    typeof r.webpFps === "number" && Number.isFinite(r.webpFps)
      ? Math.max(1, Math.min(120, Math.round(r.webpFps)))
      : undefined;
  const gifBgColor = normalizeOpaqueColor(r.gifBgColor);
  const webpBgColor = normalizeOpaqueColor(r.webpBgColor);
  const jpgBgColor = normalizeOpaqueColor(r.jpgBgColor);

  const frameSource: ExportFrameSource =
    r.frameSource === "range" ? "range" : "folder";
  const playRangeId =
    typeof r.playRangeId === "string" && r.playRangeId.length > 0
      ? r.playRangeId
      : undefined;

  return {
    format,
    includePngSequence: Boolean(r.includePngSequence),
    scale: intClamped(r.scale, 1, 1, MAX_EXPORT_SCALE),
    subfolder:
      typeof r.subfolder === "string"
        ? normalizeExportSubfolder(r.subfolder)
        : "",
    frameSource,
    ...(playRangeId ? { playRangeId } : {}),
    spriteLayout,
    spriteCols: intClamped(r.spriteCols, 1, 1, 256),
    spriteRows: intClamped(r.spriteRows, 1, 1, 256),
    spriteSpacing: intClamped(r.spriteSpacing, 0, 0, 64),
    appendGridSuffix: Boolean(r.appendGridSuffix),
    ...(gifFps !== undefined ? { gifFps } : {}),
    gifLoop,
    gifTransparent: r.gifTransparent !== false,
    ...(gifBgColor !== undefined ? { gifBgColor } : {}),
    ...(webpFps !== undefined ? { webpFps } : {}),
    webpLoop,
    webpTransparent: r.webpTransparent !== false,
    ...(webpBgColor !== undefined ? { webpBgColor } : {}),
    jpgQuality: intClamped(r.jpgQuality, 90, 1, 100),
    ...(jpgBgColor !== undefined ? { jpgBgColor } : {}),
  };
}

/**
 * Returns the number of ancestor folders containing the node (0 for root nodes).
 */
export function getNodeFolderDepth(
  doc: DocumentState,
  node: DocumentNode
): number {
  let depth = 0;
  let parentId = node.parentId;
  while (parentId) {
    const parent = findNodeById(doc.nodes, parentId);
    if (!parent) break;
    depth++;
    parentId = parent.parentId;
  }
  return depth;
}

/**
 * Suggests a relative subfolder path built from the node's ancestor folder names
 * (root-to-parent order). Returns "" for root-level nodes.
 */
export function suggestExportSubfolder(
  doc: DocumentState,
  node: DocumentNode
): string {
  const parts: string[] = [];
  let parentId = node.parentId;
  while (parentId) {
    const parent = findNodeById(doc.nodes, parentId);
    if (!parent) break;
    const seg = sanitizeExportPathSegment(parent.name);
    if (seg) parts.push(seg);
    parentId = parent.parentId;
  }
  parts.reverse();
  return parts.join("/");
}

/**
 * Adapts a cloned ExportCropZone when copying or moving it onto another node:
 * - Resets `frameRange` if the target is outside an animated hierarchy (or
 *   initializes `{ mode: "auto" }` if the target is animated and the source
 *   had no `frameRange`).
 * - Clears `exportSettings.subfolder` when non-empty, or replaces it with the
 *   target's ancestor subfolder when both nodes share the same non-root
 *   folder depth.
 */
export function adaptExportCropZoneForTarget(
  doc: DocumentState,
  zone: ExportCropZone,
  targetNode: DocumentNode,
  sourceDepth?: number
): ExportCropZone {
  const next = cloneExportCropZone(zone);
  const targetAnimated = isNodeInAnimatedHierarchy(doc, targetNode.id);

  if (!targetAnimated) {
    next.frameRange = undefined;
  } else if (!next.frameRange) {
    next.frameRange = { mode: "auto" };
  }

  if (next.exportSettings && next.exportSettings.subfolder) {
    const targetSub = suggestExportSubfolder(doc, targetNode);
    const targetDepth = getNodeFolderDepth(doc, targetNode);
    const sameDepth =
      sourceDepth !== undefined &&
      sourceDepth > 0 &&
      sourceDepth === targetDepth;
    next.exportSettings.subfolder = sameDepth && targetSub ? targetSub : "";
  }

  return next;
}

/**
 * Returns a deep clone of an ExportCropZone object.
 */
export function cloneExportCropZone(zone: ExportCropZone): ExportCropZone {
  return {
    showOnCanvas: zone.showOnCanvas,
    mode: zone.mode,
    sizeSnap: zone.sizeSnap === "exact" ? "exact" : "multiple-of-4",
    anchor: zone.anchor,
    anchorX: zone.anchorX,
    anchorY: zone.anchorY,
    x: zone.x,
    y: zone.y,
    width: zone.width,
    height: zone.height,
    padding: {
      top: zone.padding.top,
      right: zone.padding.right,
      bottom: zone.padding.bottom,
      left: zone.padding.left,
    },
    frameRange: zone.frameRange
      ? {
          mode: zone.frameRange.mode,
          startFrame: zone.frameRange.startFrame,
          endFrame: zone.frameRange.endFrame,
        }
      : undefined,
    exportSettings: zone.exportSettings
      ? cloneExportZoneSettings(zone.exportSettings)
      : undefined,
  };
}

/**
 * Normalizes an arbitrary deserialized object into a valid ExportCropZone.
 */
export function normalizeExportCropZone(
  raw: unknown
): ExportCropZone | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const mode = r.mode === "fixed" ? "fixed" : "auto";
  const sizeSnap: ExportCropSizeSnap =
    r.sizeSnap === "exact" ? "exact" : "multiple-of-4";
  const anchorRaw = typeof r.anchor === "string" ? r.anchor : "center";
  const anchor: Anchor3x3 = VALID_ANCHOR_SET.has(anchorRaw)
    ? (anchorRaw as Anchor3x3)
    : "center";
  const num = (v: unknown, fallback: number): number =>
    typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;
  const padRaw =
    r.padding && typeof r.padding === "object"
      ? (r.padding as Record<string, unknown>)
      : {};
  const padding: ExportCropPadding = {
    top: Math.max(0, num(padRaw.top, 0)),
    right: Math.max(0, num(padRaw.right, 0)),
    bottom: Math.max(0, num(padRaw.bottom, 0)),
    left: Math.max(0, num(padRaw.left, 0)),
  };

  let frameRange: ExportCropFrameRange | undefined;
  if (r.frameRange && typeof r.frameRange === "object") {
    const fr = r.frameRange as Record<string, unknown>;
    const frMode = fr.mode === "custom" ? "custom" : "auto";
    frameRange = {
      mode: frMode,
      startFrame:
        typeof fr.startFrame === "number" && Number.isFinite(fr.startFrame)
          ? Math.max(0, Math.round(fr.startFrame))
          : undefined,
      endFrame:
        typeof fr.endFrame === "number" && Number.isFinite(fr.endFrame)
          ? Math.max(0, Math.round(fr.endFrame))
          : undefined,
    };
  }

  const exportSettings = normalizeExportZoneSettings(r.exportSettings);

  return {
    showOnCanvas: typeof r.showOnCanvas === "boolean" ? r.showOnCanvas : true,
    mode,
    sizeSnap,
    anchor,
    anchorX: num(r.anchorX, 0),
    anchorY: num(r.anchorY, 0),
    x: num(r.x, 0),
    y: num(r.y, 0),
    width: Math.max(1, num(r.width, 1)),
    height: Math.max(1, num(r.height, 1)),
    padding,
    frameRange,
    ...(exportSettings ? { exportSettings } : {}),
  };
}

/**
 * Computes the static anchor coordinate corresponding to a rect and 3x3 preset.
 */
export function syncAnchorFromRect(
  rect: Rect,
  anchor: Anchor3x3
): { anchorX: number; anchorY: number } {
  const { rx, ry } = getAnchorRatios(anchor);
  return {
    anchorX: Math.round(rect.x + rect.w * rx),
    anchorY: Math.round(rect.y + rect.h * ry),
  };
}

function findNodeById(
  nodes: DocumentNode[],
  id: string
): DocumentNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.kind === "folder") {
      const found = findNodeById(n.children, id);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Returns true if the node is an animated folder, an independent timeline track
 * layer, or nested inside an animated folder.
 */
export function isNodeInAnimatedHierarchy(
  doc: DocumentState,
  nodeId: string
): boolean {
  let curr = findNodeById(doc.nodes, nodeId);
  while (curr) {
    if (
      (curr.kind === "folder" && curr.isAnimated) ||
      (curr.kind === "layer" && curr.timelineRole === "track")
    ) {
      return true;
    }
    curr = curr.parentId ? findNodeById(doc.nodes, curr.parentId) : null;
  }
  return false;
}

/**
 * Determines the inclusive 0-based animation frame range [startFrame, endFrame]
 * for a node based on its timeline track(s) and descendant cels/keyframes.
 */
export function getNodeAnimationFrameBounds(
  doc: DocumentState,
  node: DocumentNode
): { startFrame: number; endFrame: number } | null {
  const timeline = doc.timeline;
  if (!timeline) return null;

  const ids = new Set<string>();
  const collectIds = (n: DocumentNode) => {
    ids.add(n.id);
    if (n.kind === "folder") {
      for (const ch of n.children) collectIds(ch);
    }
  };
  collectIds(node);

  let minFrame = Infinity;
  let maxFrame = -Infinity;
  const includeFrame = (frame: number) => {
    const f = Math.max(0, frame);
    if (f < minFrame) minFrame = f;
    if (f > maxFrame) maxFrame = f;
  };

  for (const track of timeline.tracks) {
    if (!ids.has(track.nodeId)) continue;
    for (const cel of track.cels) {
      const start = Math.max(0, cel.startFrame);
      const end = start + Math.max(1, cel.duration) - 1;
      includeFrame(start);
      includeFrame(end);
    }
    for (const kf of track.keyframes) {
      includeFrame(kf.frame);
    }
    for (const kf of track.opacityKeyframes) {
      includeFrame(kf.frame);
    }
    if (track.levelsKeyframes) {
      for (const kf of track.levelsKeyframes) {
        includeFrame(kf.frame);
      }
    }
    if (track.hsbKeyframes) {
      for (const kf of track.hsbKeyframes) {
        includeFrame(kf.frame);
      }
    }
  }

  if (minFrame === Infinity || maxFrame === -Infinity) {
    if (isNodeInAnimatedHierarchy(doc, node.id)) {
      const total = Math.max(1, timeline.totalFrames);
      return { startFrame: 0, endFrame: total - 1 };
    }
    return null;
  }
  return { startFrame: minFrame, endFrame: maxFrame };
}

/**
 * Computes the tight bounding box of non-transparent pixels in a layer,
 * including off-canvas overscan pixels if present.
 */
export function computeLayerContentBounds(
  layer: LayerNode,
  docW: number,
  docH: number
): Rect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const px = layer.pixels;
  for (let y = 0; y < docH; y++) {
    const row = y * docW;
    for (let x = 0; x < docW; x++) {
      if ((px[row + x] >>> 24) !== 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const ov = layer.overscan;
  if (ov && ov.width > 0 && ov.height > 0) {
    const ovMinX = -ov.offsetX;
    const ovMinY = -ov.offsetY;
    for (let oy = 0; oy < ov.height; oy++) {
      const worldY = ovMinY + oy;
      if (worldY >= 0 && worldY < docH) {
        // Still check columns outside [0..docW)
        const row = oy * ov.width;
        for (let ox = 0; ox < ov.width; ox++) {
          const worldX = ovMinX + ox;
          if (worldX >= 0 && worldX < docW) continue;
          if ((ov.pixels[row + ox] >>> 24) !== 0) {
            if (worldX < minX) minX = worldX;
            if (worldX > maxX) maxX = worldX;
            if (worldY < minY) minY = worldY;
            if (worldY > maxY) maxY = worldY;
          }
        }
      } else {
        const row = oy * ov.width;
        for (let ox = 0; ox < ov.width; ox++) {
          if ((ov.pixels[row + ox] >>> 24) !== 0) {
            const worldX = ovMinX + ox;
            if (worldX < minX) minX = worldX;
            if (worldX > maxX) maxX = worldX;
            if (worldY < minY) minY = worldY;
            if (worldY > maxY) maxY = worldY;
          }
        }
      }
    }
  }

  if (minX === Infinity) return null;
  return {
    x: minX,
    y: minY,
    w: maxX - minX + 1,
    h: maxY - minY + 1,
  };
}

function unionRects(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b;
  if (!b) return a;
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.w, b.x + b.w);
  const maxY = Math.max(a.y + a.h, b.y + b.h);
  return {
    x: minX,
    y: minY,
    w: maxX - minX,
    h: maxY - minY,
  };
}

/**
 * Computes the union content bounding box of a node (layer or folder) at a
 * specific frame override state, including ancestor transform offsets.
 */
export function computeNodeContentBoundsAtFrame(
  doc: DocumentState,
  node: DocumentNode,
  overrides?: Map<string, TimelineNodeOverride>,
  parentDx = 0,
  parentDy = 0,
  layerBoundsCache?: Map<string, Rect | null>
): Rect | null {
  const ov = overrides?.get(node.id);
  if (ov?.hiddenByTimeline) return null;
  if (!node.visible) return null;

  const dx = parentDx + (ov?.dx ?? 0);
  const dy = parentDy + (ov?.dy ?? 0);

  if (node.kind === "layer") {
    let b: Rect | null;
    if (layerBoundsCache && layerBoundsCache.has(node.id)) {
      b = layerBoundsCache.get(node.id) ?? null;
    } else {
      b = computeLayerContentBounds(node, doc.width, doc.height);
      layerBoundsCache?.set(node.id, b);
    }
    if (!b) return null;
    return { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h };
  }

  let acc: Rect | null = null;
  for (const child of node.children) {
    acc = unionRects(
      acc,
      computeNodeContentBoundsAtFrame(
        doc,
        child,
        overrides,
        dx,
        dy,
        layerBoundsCache
      )
    );
  }
  return acc;
}

function getAncestorTransformOffset(
  doc: DocumentState,
  node: DocumentNode,
  overrides: Map<string, TimelineNodeOverride>
): { dx: number; dy: number } {
  let dx = 0;
  let dy = 0;
  let parentId = node.parentId;
  while (parentId) {
    const parent = findNodeById(doc.nodes, parentId);
    if (!parent) break;
    const ov = overrides.get(parent.id);
    if (ov) {
      dx += ov.dx;
      dy += ov.dy;
    }
    parentId = parent.parentId;
  }
  return { dx, dy };
}

/**
 * Computes the tight content bounding box for a node across its active
 * animation range (if animated) or at the current timeline frame.
 */
export function computeNodeAutoContentBounds(
  doc: DocumentState,
  node: DocumentNode,
  frameRange?: ExportCropFrameRange
): Rect | null {
  const timeline = doc.timeline;
  const animated = isNodeInAnimatedHierarchy(doc, node.id);

  if (timeline && animated) {
    const autoRange = getNodeAnimationFrameBounds(doc, node) ?? {
      startFrame: 0,
      endFrame: Math.max(0, timeline.totalFrames - 1),
    };
    const startFrame =
      frameRange?.mode === "custom" && frameRange.startFrame !== undefined
        ? Math.max(0, frameRange.startFrame)
        : autoRange.startFrame;
    const endFrame =
      frameRange?.mode === "custom" && frameRange.endFrame !== undefined
        ? Math.max(startFrame, frameRange.endFrame)
        : Math.max(startFrame, autoRange.endFrame);

    let acc: Rect | null = null;
    // Cache raw per-layer pixel bounding boxes across all frames so we scan each layer at most once.
    const layerBoundsCache = new Map<string, Rect | null>();
    for (let f = startFrame; f <= endFrame; f++) {
      const overrides = evaluateTimelineOverrides({ ...timeline, currentFrame: f });
      const anc = getAncestorTransformOffset(doc, node, overrides);
      acc = unionRects(
        acc,
        computeNodeContentBoundsAtFrame(
          doc,
          node,
          overrides,
          anc.dx,
          anc.dy,
          layerBoundsCache
        )
      );
    }
    return acc;
  }

  const overrides = timeline
    ? evaluateTimelineOverrides(timeline)
    : undefined;
  const anc = overrides
    ? getAncestorTransformOffset(doc, node, overrides)
    : { dx: 0, dy: 0 };
  return computeNodeContentBoundsAtFrame(doc, node, overrides, anc.dx, anc.dy);
}

function ceilToMultipleOf4(value: number): number {
  return Math.max(4, Math.ceil(Math.max(1, value) / 4) * 4);
}

function snapRectToMultipleOf4(
  rect: Rect,
  anchor: Anchor3x3,
  anchorX?: number,
  anchorY?: number
): Rect {
  const targetW = ceilToMultipleOf4(rect.w);
  const targetH = ceilToMultipleOf4(rect.h);
  const { rx, ry } = getAnchorRatios(anchor);

  let x = rect.x;
  if (anchorX !== undefined && Number.isFinite(anchorX)) {
    x = Math.round(anchorX - targetW * rx);
  } else if (targetW !== rect.w) {
    const extraW = targetW - rect.w;
    if (rx === 1) x -= extraW;
    else if (rx === 0.5) x -= Math.floor(extraW / 2);
  }

  let y = rect.y;
  if (anchorY !== undefined && Number.isFinite(anchorY)) {
    y = Math.round(anchorY - targetH * ry);
  } else if (targetH !== rect.h) {
    const extraH = targetH - rect.h;
    if (ry === 1) y -= extraH;
    else if (ry === 0.5) y -= Math.floor(extraH / 2);
  }

  return {
    x: Math.round(x),
    y: Math.round(y),
    w: targetW,
    h: targetH,
  };
}

/**
 * Resolves the effective export crop zone rectangle in document pixel space.
 * In "auto" mode, expands symmetrically around the static anchor point to
 * enclose the content bounding box plus padding.
 * When `sizeSnap === "multiple-of-4"`, rounds dimensions up to a multiple of 4
 * without clipping content or shifting the anchor.
 */
export function resolveExportCropZoneRect(
  doc: DocumentState,
  node: DocumentNode,
  zone: ExportCropZone | undefined = node.cropZone
): Rect {
  if (!zone) {
    return { x: 0, y: 0, w: Math.max(1, doc.width), h: Math.max(1, doc.height) };
  }
  const snap4 = zone.sizeSnap !== "exact";

  if (zone.mode === "fixed") {
    const fixedRect: Rect = {
      x: Math.round(zone.x),
      y: Math.round(zone.y),
      w: Math.max(1, Math.round(zone.width)),
      h: Math.max(1, Math.round(zone.height)),
    };
    return snap4
      ? snapRectToMultipleOf4(fixedRect, zone.anchor, zone.anchorX, zone.anchorY)
      : fixedRect;
  }

  const content = computeNodeAutoContentBounds(doc, node, zone.frameRange);
  if (!content) {
    const rawW = Math.max(1, Math.round(zone.width));
    const rawH = Math.max(1, Math.round(zone.height));
    const targetW = snap4 ? ceilToMultipleOf4(rawW) : rawW;
    const targetH = snap4 ? ceilToMultipleOf4(rawH) : rawH;
    const { rx, ry } = getAnchorRatios(zone.anchor);
    return {
      x: Math.round(zone.anchorX - targetW * rx),
      y: Math.round(zone.anchorY - targetH * ry),
      w: targetW,
      h: targetH,
    };
  }

  const minX = content.x - zone.padding.left;
  const minY = content.y - zone.padding.top;
  const maxX = content.x + content.w + zone.padding.right;
  const maxY = content.y + content.h + zone.padding.bottom;

  const { rx, ry } = getAnchorRatios(zone.anchor);
  const ax = zone.anchorX;
  const ay = zone.anchorY;

  let left: number;
  let right: number;
  if (rx === 0) {
    left = ax;
    const rawW = Math.max(1, maxX - left);
    right = left + (snap4 ? ceilToMultipleOf4(rawW) : rawW);
  } else if (rx === 1) {
    right = ax;
    const rawW = Math.max(1, right - minX);
    left = right - (snap4 ? ceilToMultipleOf4(rawW) : rawW);
  } else {
    const rawHalfW = Math.max(1, Math.ceil(Math.max(ax - minX, maxX - ax)));
    // Rounding half-width up to a multiple of 2 keeps total width a multiple of 4
    // and strictly symmetric around the static anchorX.
    const halfW = snap4 ? Math.max(2, Math.ceil(rawHalfW / 2) * 2) : rawHalfW;
    left = ax - halfW;
    right = ax + halfW;
  }

  let top: number;
  let bottom: number;
  if (ry === 0) {
    top = ay;
    const rawH = Math.max(1, maxY - top);
    bottom = top + (snap4 ? ceilToMultipleOf4(rawH) : rawH);
  } else if (ry === 1) {
    bottom = ay;
    const rawH = Math.max(1, bottom - minY);
    top = bottom - (snap4 ? ceilToMultipleOf4(rawH) : rawH);
  } else {
    const rawHalfH = Math.max(1, Math.ceil(Math.max(ay - minY, maxY - ay)));
    const halfH = snap4 ? Math.max(2, Math.ceil(rawHalfH / 2) * 2) : rawHalfH;
    top = ay - halfH;
    bottom = ay + halfH;
  }

  return {
    x: Math.round(left),
    y: Math.round(top),
    w: Math.max(1, Math.round(right - left)),
    h: Math.max(1, Math.round(bottom - top)),
  };
}

/**
 * Initializes a default ExportCropZone for a node, centered on its current
 * content bounds (or the full document if the node is empty).
 */
export function createDefaultExportCropZone(
  doc: DocumentState,
  node: DocumentNode
): ExportCropZone {
  const bounds = computeNodeAutoContentBounds(doc, node) ?? {
    x: 0,
    y: 0,
    w: Math.max(1, doc.width),
    h: Math.max(1, doc.height),
  };
  const anchor: Anchor3x3 = "center";
  const { anchorX, anchorY } = syncAnchorFromRect(bounds, anchor);
  const zone: ExportCropZone = {
    showOnCanvas: true,
    mode: "auto",
    sizeSnap: "multiple-of-4",
    anchor,
    anchorX,
    anchorY,
    x: bounds.x,
    y: bounds.y,
    width: Math.max(1, bounds.w),
    height: Math.max(1, bounds.h),
    padding: { ...DEFAULT_CROP_PADDING },
    frameRange: isNodeInAnimatedHierarchy(doc, node.id)
      ? { mode: "auto" }
      : undefined,
  };
  return zone;
}

/**
 * Collects all nodes in the document tree that have an ExportCropZone configured.
 */
export function collectNodesWithCropZones(
  nodes: DocumentNode[],
  out: DocumentNode[] = []
): DocumentNode[] {
  for (const n of nodes) {
    if (n.cropZone) {
      out.push(n);
    }
    if (n.kind === "folder") {
      collectNodesWithCropZones(n.children, out);
    }
  }
  return out;
}
