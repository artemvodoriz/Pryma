import {
  buildUnifiedLayerBuffer,
  buildUnifiedSelectionBuffer,
  cloneLayerOverscan,
  cloneSelectionLayerMasks,
  cloneSelectionOverscan,
  extractSelectionWindowFromUnified,
  extractWindowFromUnified,
} from "./layerOverscan";
import { compositeNodeTree } from "./blendOps";
import { cloneExportCropZone } from "./exportCropZone";
import { cloneFxList } from "./fxOps";
import {
  computePlaybackEndFrame,
  evaluateTimelineOverrides,
} from "./timelineEval";
import {
  cloneShapeLayerData,
  isShapeLayer,
  transformShapeItemWithMap,
} from "./shapeMath";
import { rasterizeShapeLayerData } from "./shapeRasterizer";
import {
  cloneSmartObjectInstance,
  isSmartObjectLayer,
} from "./smartObject";
import { cloneTextLayerData, isTextLayer } from "./textMath";
import { rasterizeTextLayerData } from "./textRasterizer";
import type {
  Anchor3x3,
  Command,
  DocumentNode,
  DocumentState,
  ExportCropPadding,
  ExportCropZone,
  GoldenGuideRect,
  GoldenGuideSettings,
  GuideLine,
  LayerFxItem,
  LayerOverscan,
  LayerSelectionMask,
  Rect,
  RulerSettings,
  SelectionOverscan,
  ShapeLayerData,
  SmartObjectInstance,
  SymmetryPreset,
  SymmetryState,
  TextLayerData,
  TimelineData,
  TimelineTransformKey,
} from "./types";
import type { DocumentStore } from "./DocumentStore";

export type CanvasTransformOp =
  | "flip-h"
  | "flip-v"
  | "rot-cw"
  | "rot-ccw"
  | "rot-180";

export const CANVAS_TRANSFORM_LABELS: Record<CanvasTransformOp, string> = {
  "flip-h": "Flip Canvas Horizontal",
  "flip-v": "Flip Canvas Vertical",
  "rot-cw": "Rotate Canvas 90° CW",
  "rot-ccw": "Rotate Canvas 90° CCW",
  "rot-180": "Rotate Canvas 180°",
};

function isSwapAxes(op: CanvasTransformOp): boolean {
  return op === "rot-cw" || op === "rot-ccw";
}

function getNextSize(
  w: number,
  h: number,
  op: CanvasTransformOp
): { w: number; h: number } {
  return isSwapAxes(op) ? { w: h, h: w } : { w, h };
}

function mapPoint(
  x: number,
  y: number,
  w: number,
  h: number,
  op: CanvasTransformOp
): { x: number; y: number } {
  switch (op) {
    case "flip-h":
      return { x: w - x, y };
    case "flip-v":
      return { x, y: h - y };
    case "rot-cw":
      return { x: h - y, y: x };
    case "rot-ccw":
      return { x: y, y: w - x };
    case "rot-180":
      return { x: w - x, y: h - y };
  }
}

function mapPixel(
  px: number,
  py: number,
  w: number,
  h: number,
  op: CanvasTransformOp
): { x: number; y: number } {
  switch (op) {
    case "flip-h":
      return { x: w - 1 - px, y: py };
    case "flip-v":
      return { x: px, y: h - 1 - py };
    case "rot-cw":
      return { x: h - 1 - py, y: px };
    case "rot-ccw":
      return { x: py, y: w - 1 - px };
    case "rot-180":
      return { x: w - 1 - px, y: h - 1 - py };
  }
}

function mapDelta(
  dx: number,
  dy: number,
  op: CanvasTransformOp
): { x: number; y: number } {
  switch (op) {
    case "flip-h":
      return { x: -dx, y: dy };
    case "flip-v":
      return { x: dx, y: -dy };
    case "rot-cw":
      return { x: -dy, y: dx };
    case "rot-ccw":
      return { x: dy, y: -dx };
    case "rot-180":
      return { x: -dx, y: -dy };
  }
}

function normalizeDeg(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

function mapAngleDeg(deg: number, op: CanvasTransformOp): number {
  switch (op) {
    case "flip-h":
      return normalizeDeg(180 - deg);
    case "flip-v":
      return normalizeDeg(-deg);
    case "rot-cw":
      return normalizeDeg(deg + 90);
    case "rot-ccw":
      return normalizeDeg(deg - 90);
    case "rot-180":
      return normalizeDeg(deg + 180);
  }
}

function transformUnifiedPixels(
  pixels: Uint32Array,
  overscan: LayerOverscan | undefined,
  docW: number,
  docH: number,
  op: CanvasTransformOp
): { pixels: Uint32Array; overscan: LayerOverscan | undefined } {
  const src = buildUnifiedLayerBuffer(pixels, overscan, docW, docH);
  const c0 = mapPixel(src.minX, src.minY, docW, docH, op);
  const c1 = mapPixel(src.minX + src.width - 1, src.minY, docW, docH, op);
  const c2 = mapPixel(src.minX, src.minY + src.height - 1, docW, docH, op);
  const c3 = mapPixel(
    src.minX + src.width - 1,
    src.minY + src.height - 1,
    docW,
    docH,
    op
  );

  const dstMinX = Math.min(c0.x, c1.x, c2.x, c3.x);
  const dstMinY = Math.min(c0.y, c1.y, c2.y, c3.y);
  const dstMaxX = Math.max(c0.x, c1.x, c2.x, c3.x);
  const dstMaxY = Math.max(c0.y, c1.y, c2.y, c3.y);
  const dstW = dstMaxX - dstMinX + 1;
  const dstH = dstMaxY - dstMinY + 1;
  const dstPixels = new Uint32Array(dstW * dstH);

  for (let sy = 0; sy < src.height; sy++) {
    const wy = src.minY + sy;
    const srcRow = sy * src.width;
    for (let sx = 0; sx < src.width; sx++) {
      const px = src.pixels[srcRow + sx];
      if (px === 0) continue;
      const wx = src.minX + sx;
      const d = mapPixel(wx, wy, docW, docH, op);
      dstPixels[(d.y - dstMinY) * dstW + (d.x - dstMinX)] = px;
    }
  }

  const next = getNextSize(docW, docH, op);
  return extractWindowFromUnified(
    { minX: dstMinX, minY: dstMinY, width: dstW, height: dstH, pixels: dstPixels },
    { x: 0, y: 0, w: next.w, h: next.h }
  );
}

function transformSelectionPair(
  mask: Uint8Array,
  overscan: SelectionOverscan | undefined,
  docW: number,
  docH: number,
  op: CanvasTransformOp
): { mask: Uint8Array; overscan: SelectionOverscan | undefined } {
  const src = buildUnifiedSelectionBuffer(mask, overscan, docW, docH);
  const c0 = mapPixel(src.minX, src.minY, docW, docH, op);
  const c1 = mapPixel(src.minX + src.width - 1, src.minY, docW, docH, op);
  const c2 = mapPixel(src.minX, src.minY + src.height - 1, docW, docH, op);
  const c3 = mapPixel(
    src.minX + src.width - 1,
    src.minY + src.height - 1,
    docW,
    docH,
    op
  );

  const dstMinX = Math.min(c0.x, c1.x, c2.x, c3.x);
  const dstMinY = Math.min(c0.y, c1.y, c2.y, c3.y);
  const dstMaxX = Math.max(c0.x, c1.x, c2.x, c3.x);
  const dstMaxY = Math.max(c0.y, c1.y, c2.y, c3.y);
  const dstW = dstMaxX - dstMinX + 1;
  const dstH = dstMaxY - dstMinY + 1;
  const dstMask = new Uint8Array(dstW * dstH);

  for (let sy = 0; sy < src.height; sy++) {
    const wy = src.minY + sy;
    const srcRow = sy * src.width;
    for (let sx = 0; sx < src.width; sx++) {
      if (src.mask[srcRow + sx] === 0) continue;
      const wx = src.minX + sx;
      const d = mapPixel(wx, wy, docW, docH, op);
      dstMask[(d.y - dstMinY) * dstW + (d.x - dstMinX)] = 1;
    }
  }

  const next = getNextSize(docW, docH, op);
  return extractSelectionWindowFromUnified(
    { minX: dstMinX, minY: dstMinY, width: dstW, height: dstH, mask: dstMask },
    { x: 0, y: 0, w: next.w, h: next.h }
  );
}

function transformRect(
  rect: Rect,
  docW: number,
  docH: number,
  op: CanvasTransformOp
): Rect {
  const p0 = mapPoint(rect.x, rect.y, docW, docH, op);
  const p1 = mapPoint(rect.x + rect.w, rect.y + rect.h, docW, docH, op);
  const minX = Math.round(Math.min(p0.x, p1.x));
  const minY = Math.round(Math.min(p0.y, p1.y));
  const maxX = Math.round(Math.max(p0.x, p1.x));
  const maxY = Math.round(Math.max(p0.y, p1.y));
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

function transformPadding(
  pad: ExportCropPadding,
  op: CanvasTransformOp
): ExportCropPadding {
  switch (op) {
    case "flip-h":
      return { top: pad.top, right: pad.left, bottom: pad.bottom, left: pad.right };
    case "flip-v":
      return { top: pad.bottom, right: pad.right, bottom: pad.top, left: pad.left };
    case "rot-cw":
      return { top: pad.left, right: pad.top, bottom: pad.right, left: pad.bottom };
    case "rot-ccw":
      return { top: pad.right, right: pad.bottom, bottom: pad.left, left: pad.top };
    case "rot-180":
      return { top: pad.bottom, right: pad.left, bottom: pad.top, left: pad.right };
  }
}

const ANCHOR_ROWS = ["top", "middle", "bottom"] as const;
const ANCHOR_COLS = ["left", "center", "right"] as const;

function transformAnchor(anchor: Anchor3x3, op: CanvasTransformOp): Anchor3x3 {
  const [rowName, colName] = anchor.split("-") as [
    (typeof ANCHOR_ROWS)[number],
    (typeof ANCHOR_COLS)[number],
  ];
  const r = ANCHOR_ROWS.indexOf(rowName);
  const c = ANCHOR_COLS.indexOf(colName);
  if (r === -1 || c === -1) return anchor;
  const p = mapPixel(c, r, 3, 3, op);
  return `${ANCHOR_ROWS[p.y]}-${ANCHOR_COLS[p.x]}` as Anchor3x3;
}

function transformCropZone(
  zone: ExportCropZone,
  docW: number,
  docH: number,
  op: CanvasTransformOp
): ExportCropZone {
  const next = cloneExportCropZone(zone);
  const rect = transformRect(
    { x: zone.x, y: zone.y, w: zone.width, h: zone.height },
    docW,
    docH,
    op
  );
  next.x = rect.x;
  next.y = rect.y;
  next.width = rect.w;
  next.height = rect.h;
  const anchorPt = mapPoint(zone.anchorX, zone.anchorY, docW, docH, op);
  next.anchorX = Math.round(anchorPt.x);
  next.anchorY = Math.round(anchorPt.y);
  next.anchor = transformAnchor(zone.anchor, op);
  next.padding = transformPadding(zone.padding, op);
  return next;
}

function transformFxList(
  fx: LayerFxItem[] | undefined,
  op: CanvasTransformOp
): LayerFxItem[] | undefined {
  if (!fx || fx.length === 0) return fx;
  return fx.map((item) => {
    const cloned = cloneFxList([item])![0];
    if (cloned.kind === "shadow-glow") {
      const d = mapDelta(cloned.params.offsetX, cloned.params.offsetY, op);
      cloned.params.offsetX = Math.round(d.x);
      cloned.params.offsetY = Math.round(d.y);
    } else if (cloned.kind === "motion-blur") {
      cloned.params.angleDeg = mapAngleDeg(cloned.params.angleDeg, op);
    } else if (cloned.kind === "overlay" && cloned.params.mode === "gradient") {
      cloned.params.angleDeg = mapAngleDeg(cloned.params.angleDeg ?? 0, op);
    }
    return cloned;
  });
}

function transformSmartInstance(
  inst: SmartObjectInstance,
  docW: number,
  docH: number,
  op: CanvasTransformOp
): SmartObjectInstance {
  const next = cloneSmartObjectInstance(inst);
  const p = mapPoint(inst.x, inst.y, docW, docH, op);
  next.x = p.x;
  next.y = p.y;
  switch (op) {
    case "flip-h":
      next.flipX = !next.flipX;
      next.angleDeg = normalizeDeg(-next.angleDeg);
      next.skewXDeg = -next.skewXDeg;
      next.skewYDeg = -next.skewYDeg;
      break;
    case "flip-v":
      next.flipY = !next.flipY;
      next.angleDeg = normalizeDeg(-next.angleDeg);
      next.skewXDeg = -next.skewXDeg;
      next.skewYDeg = -next.skewYDeg;
      break;
    case "rot-cw":
      next.angleDeg = normalizeDeg(next.angleDeg + 90);
      break;
    case "rot-ccw":
      next.angleDeg = normalizeDeg(next.angleDeg - 90);
      break;
    case "rot-180":
      next.angleDeg = normalizeDeg(next.angleDeg + 180);
      break;
  }
  return next;
}

function transformSymmetryPreset(
  preset: SymmetryPreset,
  op: CanvasTransformOp
): SymmetryPreset {
  if (op === "flip-h" || op === "flip-v") {
    if (preset === "diag-bs") return "diag-fs";
    if (preset === "diag-fs") return "diag-bs";
    return preset;
  }
  if (isSwapAxes(op)) {
    if (preset === "vertical") return "horizontal";
    if (preset === "horizontal") return "vertical";
    if (preset === "diag-bs") return "diag-fs";
    if (preset === "diag-fs") return "diag-bs";
  }
  return preset;
}

function cloneSymmetryState(sym: SymmetryState): SymmetryState {
  return {
    enabled: sym.enabled,
    activeSourceId: sym.activeSourceId,
    sources: sym.sources.map((s) => ({ ...s })),
  };
}

function transformSymmetryState(
  sym: SymmetryState,
  docW: number,
  docH: number,
  op: CanvasTransformOp
): SymmetryState {
  return {
    enabled: sym.enabled,
    activeSourceId: sym.activeSourceId,
    sources: sym.sources.map((s) => {
      const p = mapPoint(s.cx, s.cy, docW, docH, op);
      return {
        ...s,
        cx: Math.round(p.x),
        cy: Math.round(p.y),
        preset: transformSymmetryPreset(s.preset, op),
      };
    }),
  };
}

function transformGuideLine(
  guide: GuideLine,
  docW: number,
  docH: number,
  op: CanvasTransformOp
): GuideLine {
  const isAngled =
    guide.angleDeg !== undefined && guide.angleDeg !== 0 && guide.angleDeg !== 90;
  if (isAngled) {
    const p = mapPoint(guide.pos, guide.anchorY ?? 0, docW, docH, op);
    return {
      ...guide,
      pos: Math.round(p.x),
      anchorY: Math.round(p.y),
      angleDeg: mapAngleDeg(guide.angleDeg ?? 0, op),
    };
  }
  switch (op) {
    case "flip-h":
      return guide.axis === "x" ? { ...guide, pos: docW - guide.pos } : { ...guide };
    case "flip-v":
      return guide.axis === "y" ? { ...guide, pos: docH - guide.pos } : { ...guide };
    case "rot-cw":
      return guide.axis === "x"
        ? { ...guide, axis: "y", pos: guide.pos }
        : { ...guide, axis: "x", pos: docH - guide.pos };
    case "rot-ccw":
      return guide.axis === "x"
        ? { ...guide, axis: "y", pos: docW - guide.pos }
        : { ...guide, axis: "x", pos: guide.pos };
    case "rot-180":
      return guide.axis === "x"
        ? { ...guide, pos: docW - guide.pos }
        : { ...guide, pos: docH - guide.pos };
  }
}

function transformGoldenGuide(
  g: GoldenGuideSettings,
  docW: number,
  docH: number,
  op: CanvasTransformOp
): GoldenGuideSettings {
  const next: GoldenGuideSettings = {
    ...g,
    rect: g.rect ? { ...g.rect } : null,
  };
  if (g.rect) {
    const r = transformRect(
      { x: g.rect.x, y: g.rect.y, w: g.rect.w, h: g.rect.h },
      docW,
      docH,
      op
    );
    next.rect = { x: r.x, y: r.y, w: r.w, h: r.h } as GoldenGuideRect;
  }
  switch (op) {
    case "flip-h":
      next.flipH = !next.flipH;
      break;
    case "flip-v":
      next.flipV = !next.flipV;
      break;
    case "rot-180":
      next.flipH = !next.flipH;
      next.flipV = !next.flipV;
      break;
    case "rot-cw":
    case "rot-ccw":
      if (next.orientation === "landscape") next.orientation = "portrait";
      else if (next.orientation === "portrait") next.orientation = "landscape";
      if (op === "rot-cw") {
        const oldFlipH = next.flipH;
        next.flipH = !next.flipV;
        next.flipV = oldFlipH;
      } else {
        const oldFlipV = next.flipV;
        next.flipV = !next.flipH;
        next.flipH = oldFlipV;
      }
      break;
  }
  return next;
}

function cloneRulerSettings(r: RulerSettings): RulerSettings {
  return {
    ...r,
    guides: r.guides.map((g) => ({ ...g })),
    goldenGuide: r.goldenGuide
      ? {
          ...r.goldenGuide,
          rect: r.goldenGuide.rect ? { ...r.goldenGuide.rect } : null,
        }
      : undefined,
  };
}

function transformRulerSettings(
  r: RulerSettings,
  docW: number,
  docH: number,
  op: CanvasTransformOp
): RulerSettings {
  const next = cloneRulerSettings(r);
  next.guides = r.guides.map((g) => transformGuideLine(g, docW, docH, op));
  if (r.goldenGuide) {
    next.goldenGuide = transformGoldenGuide(r.goldenGuide, docW, docH, op);
  }
  return next;
}

function cloneTimelineKeyframes(tl: TimelineData): Array<{
  trackId: string;
  keyframes: TimelineTransformKey[];
}> {
  return tl.tracks.map((t) => ({
    trackId: t.id,
    keyframes: t.keyframes.map((k) => ({
      ...k,
      inEase: { ...k.inEase },
      outEase: { ...k.outEase },
    })),
  }));
}

function applyTimelineKeyframes(
  tl: TimelineData,
  snap: Array<{ trackId: string; keyframes: TimelineTransformKey[] }>
): TimelineData {
  const map = new Map(snap.map((s) => [s.trackId, s.keyframes]));
  return {
    ...tl,
    tracks: tl.tracks.map((t) => {
      const kfs = map.get(t.id);
      if (!kfs) return t;
      return {
        ...t,
        keyframes: kfs.map((k) => ({
          ...k,
          inEase: { ...k.inEase },
          outEase: { ...k.outEase },
        })),
      };
    }),
  };
}

function transformTimelineKeyframes(
  tl: TimelineData,
  op: CanvasTransformOp
): Array<{ trackId: string; keyframes: TimelineTransformKey[] }> {
  return tl.tracks.map((t) => ({
    trackId: t.id,
    keyframes: t.keyframes.map((k) => {
      const d = mapDelta(k.x, k.y, op);
      return {
        ...k,
        x: Math.round(d.x),
        y: Math.round(d.y),
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      };
    }),
  }));
}

interface NodeTransformSnap {
  node: DocumentNode;
  beforeCropZone?: ExportCropZone;
  afterCropZone?: ExportCropZone;
  beforeFx?: LayerFxItem[];
  afterFx?: LayerFxItem[];
  // Layer-only fields
  beforePixels?: Uint32Array;
  afterPixels?: Uint32Array;
  beforeOverscan?: LayerOverscan;
  afterOverscan?: LayerOverscan;
  beforeShape?: ShapeLayerData;
  afterShape?: ShapeLayerData;
  beforeText?: TextLayerData;
  afterText?: TextLayerData;
  beforeSmart?: SmartObjectInstance;
  afterSmart?: SmartObjectInstance;
}

function getOpaqueCenter(
  pixels: Uint32Array,
  overscan: LayerOverscan | undefined,
  docW: number,
  docH: number
): { cx: number; cy: number; minX: number; minY: number; w: number; h: number } | null {
  const u = buildUnifiedLayerBuffer(pixels, overscan, docW, docH);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let y = 0; y < u.height; y++) {
    const rowOff = y * u.width;
    for (let x = 0; x < u.width; x++) {
      if (u.pixels[rowOff + x] === 0) continue;
      const wx = u.minX + x;
      const wy = u.minY + y;
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
    }
  }
  if (!Number.isFinite(minX)) return null;
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  return { cx: minX + w / 2, cy: minY + h / 2, minX, minY, w, h };
}

function applyNodeSnap(snap: NodeTransformSnap, which: "before" | "after"): void {
  const cropZone = which === "before" ? snap.beforeCropZone : snap.afterCropZone;
  snap.node.cropZone = cropZone ? cloneExportCropZone(cropZone) : undefined;
  const fx = which === "before" ? snap.beforeFx : snap.afterFx;
  snap.node.fx = fx ? cloneFxList(fx) : undefined;

  if (snap.node.kind === "layer") {
    const px = which === "before" ? snap.beforePixels : snap.afterPixels;
    if (px) snap.node.pixels = new Uint32Array(px);
    const ov = which === "before" ? snap.beforeOverscan : snap.afterOverscan;
    snap.node.overscan = cloneLayerOverscan(ov);
    if (snap.beforeShape !== undefined || snap.afterShape !== undefined) {
      const sh = which === "before" ? snap.beforeShape : snap.afterShape;
      snap.node.shape = sh ? cloneShapeLayerData(sh) : undefined;
    }
    if (snap.beforeText !== undefined || snap.afterText !== undefined) {
      const tx = which === "before" ? snap.beforeText : snap.afterText;
      snap.node.text = tx ? cloneTextLayerData(tx) : undefined;
    }
    if (snap.beforeSmart !== undefined || snap.afterSmart !== undefined) {
      const sm = which === "before" ? snap.beforeSmart : snap.afterSmart;
      snap.node.smart = sm ? cloneSmartObjectInstance(sm) : undefined;
    }
  }
}

/**
 * Applies a full-document flip or 90°/180° rotation atomically across all layers,
 * animation frames, overscan buffers, Movement keyframes, shapes, Smart Objects,
 * FX directions, selection masks, Export Crop Zones, rulers, and symmetry sources.
 * Text layers preserve readability by transforming their position only.
 * RefBoard references are intentionally left untouched.
 */
export function createCanvasTransformCommand(
  doc: DocumentStore,
  op: CanvasTransformOp,
  onApplied: (nextW: number, nextH: number, hasSmart: boolean) => void
): Command {
  const state = doc.getState();
  const beforeW = state.width;
  const beforeH = state.height;
  const next = getNextSize(beforeW, beforeH, op);
  const afterW = next.w;
  const afterH = next.h;

  const nodeSnaps: NodeTransformSnap[] = [];
  let hasSmart = false;

  const collect = (nodes: DocumentNode[]) => {
    for (const node of nodes) {
      const snap: NodeTransformSnap = {
        node,
        beforeCropZone: node.cropZone ? cloneExportCropZone(node.cropZone) : undefined,
        afterCropZone: node.cropZone
          ? transformCropZone(node.cropZone, beforeW, beforeH, op)
          : undefined,
        beforeFx: node.fx ? cloneFxList(node.fx) : undefined,
        afterFx: transformFxList(node.fx, op),
      };

      if (node.kind === "layer") {
        snap.beforePixels = new Uint32Array(node.pixels);
        snap.beforeOverscan = cloneLayerOverscan(node.overscan);

        if (isTextLayer(node)) {
          // Keep text readable; mirror/rotate its position only
          snap.beforeText = cloneTextLayerData(node.text)!;
          const nextText = cloneTextLayerData(node.text)!;
          const box = getOpaqueCenter(node.pixels, node.overscan, beforeW, beforeH);
          if (box) {
            const nextCenter = mapPoint(box.cx, box.cy, beforeW, beforeH, op);
            const dx = Math.round(nextCenter.x - box.cx);
            const dy = Math.round(nextCenter.y - box.cy);
            nextText.x += dx;
            nextText.y += dy;
            const u = buildUnifiedLayerBuffer(node.pixels, node.overscan, beforeW, beforeH);
            const shifted = extractWindowFromUnified(
              {
                minX: u.minX + dx,
                minY: u.minY + dy,
                width: u.width,
                height: u.height,
                pixels: new Uint32Array(u.pixels),
              },
              { x: 0, y: 0, w: afterW, h: afterH }
            );
            snap.afterPixels = shifted.pixels;
            snap.afterOverscan = shifted.overscan;
          } else {
            const p = mapPoint(node.text.x, node.text.y, beforeW, beforeH, op);
            nextText.x = Math.round(p.x);
            nextText.y = Math.round(p.y);
            snap.afterPixels = rasterizeTextLayerData(nextText, afterW, afterH);
            snap.afterOverscan = undefined;
          }
          snap.afterText = nextText;
        } else if (isShapeLayer(node)) {
          snap.beforeShape = cloneShapeLayerData(node.shape)!;
          const nextShape = cloneShapeLayerData(node.shape)!;
          nextShape.items = nextShape.items.map((item) =>
            transformShapeItemWithMap(
              item,
              (p) => mapPoint(p.x, p.y, beforeW, beforeH, op),
              { tolerance: 0.25 }
            )
          );
          snap.afterShape = nextShape;
          snap.afterPixels = rasterizeShapeLayerData(nextShape, afterW, afterH);
          snap.afterOverscan = undefined;
        } else if (isSmartObjectLayer(node)) {
          hasSmart = true;
          snap.beforeSmart = cloneSmartObjectInstance(node.smart);
          snap.afterSmart = transformSmartInstance(node.smart, beforeW, beforeH, op);
          const px = transformUnifiedPixels(node.pixels, node.overscan, beforeW, beforeH, op);
          snap.afterPixels = px.pixels;
          snap.afterOverscan = px.overscan;
        } else {
          const px = transformUnifiedPixels(node.pixels, node.overscan, beforeW, beforeH, op);
          snap.afterPixels = px.pixels;
          snap.afterOverscan = px.overscan;
        }
      }

      nodeSnaps.push(snap);
      if (node.kind === "folder") {
        collect(node.children);
      }
    }
  };
  collect(state.nodes);

  // Timeline Movement (M) keyframes
  const beforeTlKeys = cloneTimelineKeyframes(state.timeline);
  const afterTlKeys = transformTimelineKeyframes(state.timeline, op);

  // Rulers & Symmetry
  const beforeRulers = cloneRulerSettings(state.rulers);
  const afterRulers = transformRulerSettings(state.rulers, beforeW, beforeH, op);
  const beforeSymmetry = cloneSymmetryState(state.symmetry);
  const afterSymmetry = transformSymmetryState(state.symmetry, beforeW, beforeH, op);

  // Selection mask(s) + overscan
  const beforeMask = new Uint8Array(state.selectionMask);
  const beforeSelOv = cloneSelectionOverscan(state.selectionOverscan);
  const beforeLayerMasks = cloneSelectionLayerMasks(state.selectionLayerMasks);
  const beforeSymSector = state.selectionSymmetrySector;

  let afterMask: Uint8Array;
  let afterSelOv: SelectionOverscan | undefined;
  let afterLayerMasks: Map<string, LayerSelectionMask> | undefined;

  if (state.hasSelection) {
    const m = transformSelectionPair(
      state.selectionMask,
      state.selectionOverscan,
      beforeW,
      beforeH,
      op
    );
    afterMask = m.mask;
    afterSelOv = m.overscan;
    if (state.selectionLayerMasks) {
      afterLayerMasks = new Map<string, LayerSelectionMask>();
      for (const [id, entry] of state.selectionLayerMasks) {
        afterLayerMasks.set(
          id,
          transformSelectionPair(entry.mask, entry.overscan, beforeW, beforeH, op)
        );
      }
    }
  } else {
    afterMask = new Uint8Array(afterW * afterH);
  }

  const applyAll = (which: "before" | "after") => {
    const targetW = which === "before" ? beforeW : afterW;
    const targetH = which === "before" ? beforeH : afterH;
    const s = doc.getState();
    s.width = targetW;
    s.height = targetH;
    for (const snap of nodeSnaps) {
      applyNodeSnap(snap, which);
    }
    doc.setTimelineData(
      applyTimelineKeyframes(
        s.timeline,
        which === "before" ? beforeTlKeys : afterTlKeys
      ),
      true
    );
    s.rulers = cloneRulerSettings(which === "before" ? beforeRulers : afterRulers);
    s.symmetry = cloneSymmetryState(which === "before" ? beforeSymmetry : afterSymmetry);
    doc.setSelectionMask(
      new Uint8Array(which === "before" ? beforeMask : afterMask),
      cloneSelectionOverscan(which === "before" ? beforeSelOv : afterSelOv),
      cloneSelectionLayerMasks(
        which === "before" ? beforeLayerMasks : afterLayerMasks
      ),
      which === "before" ? beforeSymSector : undefined
    );
    doc.markDirty();
    onApplied(targetW, targetH, hasSmart);
  };

  return {
    id: crypto.randomUUID(),
    label: CANVAS_TRANSFORM_LABELS[op],
    execute: () => applyAll("after"),
    undo: () => applyAll("before"),
  };
}

/**
 * Computes the tight bounding box of non-transparent composited pixels inside [0..W, 0..H].
 * For animated documents, scans the union of all frames up to the playback end frame so no
 * animation content is clipped. Returns null when the canvas is fully empty or already tight.
 */
export function computeTrimTransparentBounds(state: DocumentState): Rect | null {
  const { width: docW, height: docH, timeline } = state;
  if (docW <= 0 || docH <= 0) return null;

  const hasAnimation = timeline.tracks.some(
    (t) =>
      t.cels.length > 0 ||
      t.keyframes.length > 0 ||
      t.opacityKeyframes.length > 0 ||
      (t.levelsKeyframes?.length ?? 0) > 0 ||
      (t.hsbKeyframes?.length ?? 0) > 0
  );

  const frameCount = hasAnimation
    ? Math.max(1, computePlaybackEndFrame(timeline))
    : 1;
  const buf = new Uint32Array(docW * docH);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let f = 0; f < frameCount; f++) {
    const tl = hasAnimation ? { ...timeline, currentFrame: f } : timeline;
    const overrides = evaluateTimelineOverrides(tl);
    buf.fill(0);
    compositeNodeTree(state.nodes, buf, docW, docH, 1, overrides);

    for (let y = 0; y < docH; y++) {
      const rowOff = y * docW;
      for (let x = 0; x < docW; x++) {
        if (((buf[rowOff + x] >>> 24) & 0xff) === 0) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }

    // Early exit once all four canvas edges contain opaque content
    if (minX === 0 && minY === 0 && maxX === docW - 1 && maxY === docH - 1) {
      return null;
    }
  }

  if (!Number.isFinite(minX)) return null;
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  if (minX === 0 && minY === 0 && w === docW && h === docH) return null;
  return { x: minX, y: minY, w, h };
}
