import {
  applyHsbToBuffer,
  applyLevelsToBuffer,
  applyMaskBuffer,
  blendBufferOnto,
  blendClippedOnto,
  isDefaultHsb,
  isDefaultLevels,
} from "./blendOps";
import {
  MAX_EXPORT_SCALE,
  getNodeAnimationFrameBounds,
  isNodeInAnimatedHierarchy,
  resolveExportCropZoneRect,
} from "./exportCropZone";
import { buildUnifiedLayerBuffer } from "./layerOverscan";
import { evaluateTimelineOverrides, type TimelineNodeOverride } from "./timelineEval";
import type {
  DocumentNode,
  DocumentState,
  ExportZoneSettings,
  LayerNode,
  Rect,
} from "./types";

export interface ExportRenderedFrame {
  /** 0-based timeline frame index */
  frameIndex: number;
  width: number;
  height: number;
  /** Packed ABGR uint32 pixels (row-major, length = width * height) */
  pixels: Uint32Array;
}

export interface ExportFrameRange {
  /** Inclusive 0-based start frame */
  startFrame: number;
  /** Inclusive 0-based end frame */
  endFrame: number;
}

/**
 * Copies a layer (including off-canvas `overscan` pixels even when dx=dy=0)
 * into a cropped target buffer covering `rect` in document space.
 */
function sampleLayerIntoRegion(
  layer: LayerNode,
  dst: Uint32Array,
  rect: Rect,
  docWidth: number,
  docHeight: number,
  dx: number,
  dy: number,
  opacityScale: number
): void {
  const rw = rect.w;
  const rh = rect.h;

  if (!layer.overscan) {
    const src = layer.pixels;
    for (let ry = 0; ry < rh; ry++) {
      const sy = rect.y + ry - dy;
      if (sy < 0 || sy >= docHeight) continue;
      const srcRow = sy * docWidth;
      const dstRow = ry * rw;
      for (let rx = 0; rx < rw; rx++) {
        const sx = rect.x + rx - dx;
        if (sx < 0 || sx >= docWidth) continue;
        const px = src[srcRow + sx];
        if (px === 0) continue;
        if (opacityScale >= 1) {
          dst[dstRow + rx] = px;
        } else {
          const a = Math.round(((px >>> 24) & 0xff) * opacityScale);
          dst[dstRow + rx] = (((a & 0xff) << 24) | (px & 0x00ffffff)) >>> 0;
        }
      }
    }
    return;
  }

  const u = buildUnifiedLayerBuffer(layer.pixels, layer.overscan, docWidth, docHeight);
  const startX = u.minX + dx;
  const startY = u.minY + dy;
  for (let ry = 0; ry < rh; ry++) {
    const uy = rect.y + ry - startY;
    if (uy < 0 || uy >= u.height) continue;
    const srcRow = uy * u.width;
    const dstRow = ry * rw;
    for (let rx = 0; rx < rw; rx++) {
      const ux = rect.x + rx - startX;
      if (ux < 0 || ux >= u.width) continue;
      const px = u.pixels[srcRow + ux];
      if (px === 0) continue;
      if (opacityScale >= 1) {
        dst[dstRow + rx] = px;
      } else {
        const a = Math.round(((px >>> 24) & 0xff) * opacityScale);
        dst[dstRow + rx] = (((a & 0xff) << 24) | (px & 0x00ffffff)) >>> 0;
      }
    }
  }
}

function renderNodeRawRegion(
  node: DocumentNode,
  out: Uint32Array,
  rect: Rect,
  docWidth: number,
  docHeight: number,
  opacityScale: number,
  overrides?: Map<string, TimelineNodeOverride>,
  parentDx = 0,
  parentDy = 0,
  forceVisible = false
): void {
  const ov = overrides?.get(node.id);
  const dx = parentDx + (ov?.dx ?? 0);
  const dy = parentDy + (ov?.dy ?? 0);

  if (node.kind === "layer") {
    sampleLayerIntoRegion(
      node,
      out,
      rect,
      docWidth,
      docHeight,
      dx,
      dy,
      opacityScale
    );
    return;
  }

  compositeRegionTree(
    node.children,
    out,
    rect,
    docWidth,
    docHeight,
    opacityScale,
    overrides,
    dx,
    dy,
    false
  );
  void forceVisible;
}

/**
 * Composites a node tree bottom-to-top into an arbitrary document-space `rect`,
 * preserving off-canvas `overscan` pixels, BlendModes, MaskModes, Levels, HSB,
 * and timeline overrides identically to the viewport compositor.
 */
export function compositeRegionTree(
  nodes: DocumentNode[],
  out: Uint32Array,
  rect: Rect,
  docWidth: number,
  docHeight: number,
  parentOpacity = 1,
  overrides?: Map<string, TimelineNodeOverride>,
  parentDx = 0,
  parentDy = 0,
  forceRootVisible = false
): void {
  const total = rect.w * rect.h;
  let i = 0;

  while (i < nodes.length) {
    const base = nodes[i];
    const maskNodes: DocumentNode[] = [];
    let j = i + 1;
    while (j < nodes.length && nodes[j].maskMode !== "normal") {
      maskNodes.push(nodes[j]);
      j++;
    }

    const baseOv = overrides?.get(base.id);
    const ownOpacity =
      baseOv?.opacityOverride !== undefined
        ? baseOv.opacityOverride
        : base.opacity / 100;
    const effOpacity = parentOpacity * ownOpacity;
    const visible = forceRootVisible ? true : base.visible;

    if (baseOv?.hiddenByTimeline || !visible || effOpacity <= 0) {
      i = j;
      continue;
    }

    const dx = parentDx + (baseOv?.dx ?? 0);
    const dy = parentDy + (baseOv?.dy ?? 0);

    if (base.maskMode === "erase" || base.maskMode === "alpha-mask") {
      if (forceRootVisible) {
        // When isolating a masked node directly, render its own pixels normally.
        const selfBuf = new Uint32Array(total);
        renderNodeRawRegion(
          base,
          selfBuf,
          rect,
          docWidth,
          docHeight,
          effOpacity,
          overrides,
          parentDx,
          parentDy
        );
        blendBufferOnto(out, selfBuf, "normal", 1);
      } else {
        const maskBuf = new Uint32Array(total);
        renderNodeRawRegion(
          base,
          maskBuf,
          rect,
          docWidth,
          docHeight,
          effOpacity,
          overrides,
          parentDx,
          parentDy
        );
        applyMaskBuffer(out, maskBuf, base.maskMode);
      }
      i = j;
      continue;
    }

    const effLevels = baseOv?.levelsOverride ?? base.levels;
    const hasLevels = Boolean(effLevels && !isDefaultLevels(effLevels));
    const effHsb = baseOv?.hsbOverride ?? base.hsb;
    const hasHsb = Boolean(effHsb && !isDefaultHsb(effHsb));
    const hasFilter = hasLevels || hasHsb;

    if (maskNodes.length === 0) {
      if (base.kind === "folder" && base.blendMode === "pass-through" && !hasFilter) {
        compositeRegionTree(
          base.children,
          out,
          rect,
          docWidth,
          docHeight,
          effOpacity,
          overrides,
          dx,
          dy
        );
      } else if (base.kind === "folder") {
        const folderBuf = new Uint32Array(total);
        compositeRegionTree(
          base.children,
          folderBuf,
          rect,
          docWidth,
          docHeight,
          1,
          overrides,
          dx,
          dy
        );
        if (hasLevels) applyLevelsToBuffer(folderBuf, effLevels);
        if (hasHsb) applyHsbToBuffer(folderBuf, effHsb);
        const folderBlend =
          base.blendMode === "pass-through" ? "normal" : base.blendMode;
        blendBufferOnto(out, folderBuf, folderBlend, effOpacity);
      } else {
        const layerBuf = new Uint32Array(total);
        sampleLayerIntoRegion(
          base,
          layerBuf,
          rect,
          docWidth,
          docHeight,
          dx,
          dy,
          1
        );
        if (hasLevels) applyLevelsToBuffer(layerBuf, effLevels);
        if (hasHsb) applyHsbToBuffer(layerBuf, effHsb);
        blendBufferOnto(out, layerBuf, base.blendMode, effOpacity);
      }
      i = j;
      continue;
    }

    const baseBuf = new Uint32Array(total);
    renderNodeRawRegion(
      base,
      baseBuf,
      rect,
      docWidth,
      docHeight,
      1,
      overrides,
      parentDx,
      parentDy
    );
    if (hasLevels) applyLevelsToBuffer(baseBuf, effLevels);
    if (hasHsb) applyHsbToBuffer(baseBuf, effHsb);

    for (const child of maskNodes) {
      const childOv = overrides?.get(child.id);
      const childOpacity =
        childOv?.opacityOverride !== undefined
          ? childOv.opacityOverride
          : child.opacity / 100;
      if (childOv?.hiddenByTimeline || !child.visible || childOpacity <= 0) {
        continue;
      }
      const childBuf = new Uint32Array(total);
      renderNodeRawRegion(
        child,
        childBuf,
        rect,
        docWidth,
        docHeight,
        childOpacity,
        overrides,
        parentDx,
        parentDy
      );
      if (child.maskMode === "clip") {
        blendClippedOnto(baseBuf, childBuf, child.blendMode);
      } else if (child.maskMode === "erase" || child.maskMode === "alpha-mask") {
        applyMaskBuffer(baseBuf, childBuf, child.maskMode);
      }
    }

    blendBufferOnto(out, baseBuf, base.blendMode, effOpacity);
    i = j;
  }
}

function findNodeInTree(
  nodes: DocumentNode[],
  id: string
): DocumentNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.kind === "folder") {
      const found = findNodeInTree(n.children, id);
      if (found) return found;
    }
  }
  return null;
}

function getAncestorTransform(
  doc: DocumentState,
  node: DocumentNode,
  overrides: Map<string, TimelineNodeOverride>
): { dx: number; dy: number; opacity: number } {
  let dx = 0;
  let dy = 0;
  let opacity = 1;
  let parentId = node.parentId;
  while (parentId) {
    const parent = findNodeInTree(doc.nodes, parentId);
    if (!parent) break;
    const ov = overrides.get(parent.id);
    if (ov) {
      dx += ov.dx;
      dy += ov.dy;
      opacity *=
        ov.opacityOverride !== undefined
          ? ov.opacityOverride
          : parent.opacity / 100;
    } else {
      opacity *= parent.opacity / 100;
    }
    parentId = parent.parentId;
  }
  return { dx, dy, opacity };
}

/**
 * Resolves the inclusive 0-based export frame range for a node (or Full Canvas
 * when `node` is null), honoring an explicit Play Range selection in `settings`.
 */
export function resolveExportFrameRange(
  doc: DocumentState,
  node: DocumentNode | null,
  settings?: ExportZoneSettings
): ExportFrameRange {
  const tl = doc.timeline;
  if (!tl) {
    return { startFrame: 0, endFrame: 0 };
  }

  if (settings?.frameSource === "range" && settings.playRangeId) {
    const selectedRange = tl.playRanges?.find(
      (r) => r.id === settings.playRangeId
    );
    if (selectedRange) {
      const start = Math.max(0, Math.round(selectedRange.startFrame));
      const end = Math.max(start, Math.round(selectedRange.endFrame));
      return { startFrame: start, endFrame: end };
    }
  }

  if (node === null) {
    let hasAnimation = false;
    let maxFrame = 0;
    for (const track of tl.tracks) {
      for (const cel of track.cels) {
        hasAnimation = true;
        const end = Math.max(0, cel.startFrame) + Math.max(1, cel.duration) - 1;
        if (end > maxFrame) maxFrame = end;
      }
      for (const kf of track.keyframes) {
        hasAnimation = true;
        if (kf.frame > maxFrame) maxFrame = kf.frame;
      }
      for (const kf of track.opacityKeyframes) {
        hasAnimation = true;
        if (kf.frame > maxFrame) maxFrame = kf.frame;
      }
      if (track.levelsKeyframes) {
        for (const kf of track.levelsKeyframes) {
          hasAnimation = true;
          if (kf.frame > maxFrame) maxFrame = kf.frame;
        }
      }
      if (track.hsbKeyframes) {
        for (const kf of track.hsbKeyframes) {
          hasAnimation = true;
          if (kf.frame > maxFrame) maxFrame = kf.frame;
        }
      }
    }
    if (!hasAnimation) {
      const curr = Math.max(0, Math.round(tl.currentFrame));
      return { startFrame: curr, endFrame: curr };
    }
    return { startFrame: 0, endFrame: Math.max(0, Math.round(maxFrame)) };
  }

  const animated = isNodeInAnimatedHierarchy(doc, node.id);
  if (!animated) {
    const curr = Math.max(0, Math.round(tl.currentFrame));
    return { startFrame: curr, endFrame: curr };
  }

  const autoBounds = getNodeAnimationFrameBounds(doc, node) ?? {
    startFrame: 0,
    endFrame: Math.max(0, tl.totalFrames - 1),
  };
  const fr = node.cropZone?.frameRange;
  if (fr?.mode === "custom" && fr.startFrame !== undefined) {
    const start = Math.max(0, Math.round(fr.startFrame));
    const end =
      fr.endFrame !== undefined
        ? Math.max(start, Math.round(fr.endFrame))
        : Math.max(start, autoBounds.endFrame);
    return { startFrame: start, endFrame: end };
  }
  return {
    startFrame: autoBounds.startFrame,
    endFrame: Math.max(autoBounds.startFrame, autoBounds.endFrame),
  };
}

/**
 * Nearest-neighbor integer upscaling of a packed ABGR pixel buffer.
 */
export function scaleNearestBuffer(
  src: Uint32Array,
  srcW: number,
  srcH: number,
  scale: number
): Uint32Array {
  const s = Math.max(1, Math.round(scale));
  if (s === 1) return src;
  const dstW = srcW * s;
  const dstH = srcH * s;
  const dst = new Uint32Array(dstW * dstH);

  for (let y = 0; y < srcH; y++) {
    const srcRow = y * srcW;
    const baseDstY = y * s;
    for (let x = 0; x < srcW; x++) {
      const px = src[srcRow + x];
      if (px === 0) continue;
      const baseDstX = x * s;
      for (let sy = 0; sy < s; sy++) {
        const dstRow = (baseDstY + sy) * dstW + baseDstX;
        for (let sx = 0; sx < s; sx++) {
          dst[dstRow + sx] = px;
        }
      }
    }
  }

  return dst;
}

/**
 * Resolves the document-space export rectangle for a node (or full canvas).
 */
export function resolveExportTargetRect(
  doc: DocumentState,
  node: DocumentNode | null
): Rect {
  if (node === null || !node.cropZone) {
    return {
      x: 0,
      y: 0,
      w: Math.max(1, doc.width),
      h: Math.max(1, doc.height),
    };
  }
  return resolveExportCropZoneRect(doc, node, node.cropZone);
}

/**
 * Renders all frames for an export target (`node === null` renders the full
 * document composite; otherwise renders only that folder or layer isolated).
 */
export function renderExportFrames(
  doc: DocumentState,
  node: DocumentNode | null,
  scale = 1,
  rangeOverride?: ExportFrameRange
): ExportRenderedFrame[] {
  const rect = resolveExportTargetRect(doc, node);
  const range = rangeOverride ?? resolveExportFrameRange(doc, node);
  const s = Math.max(1, Math.min(MAX_EXPORT_SCALE, Math.round(scale)));
  const outW = rect.w * s;
  const outH = rect.h * s;
  const frames: ExportRenderedFrame[] = [];

  for (let f = range.startFrame; f <= range.endFrame; f++) {
    const overrides = doc.timeline
      ? evaluateTimelineOverrides({ ...doc.timeline, currentFrame: f })
      : undefined;
    const buf = new Uint32Array(rect.w * rect.h);

    if (node === null) {
      compositeRegionTree(
        doc.nodes,
        buf,
        rect,
        doc.width,
        doc.height,
        1,
        overrides,
        0,
        0,
        false
      );
    } else {
      const anc = overrides
        ? getAncestorTransform(doc, node, overrides)
        : { dx: 0, dy: 0, opacity: 1 };
      compositeRegionTree(
        [node],
        buf,
        rect,
        doc.width,
        doc.height,
        anc.opacity,
        overrides,
        anc.dx,
        anc.dy,
        true
      );
    }

    frames.push({
      frameIndex: f,
      width: outW,
      height: outH,
      pixels: scaleNearestBuffer(buf, rect.w, rect.h, s),
    });
  }

  return frames;
}
