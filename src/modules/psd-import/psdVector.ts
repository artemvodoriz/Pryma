import type { Layer as AgPsdLayer } from "ag-psd";
import {
  packRgba,
  type ShapeAnchor,
  type ShapeBoolOp,
  type ShapeFillStyle,
  type ShapeLayerData,
  type ShapePathItem,
  type ShapeStrokeStyle,
} from "../../core";

function rgbObjToPacked(color: unknown): number | null {
  if (!color || typeof color !== "object") return null;
  const o = color as Record<string, unknown>;
  if (typeof o.r === "number" && typeof o.g === "number" && typeof o.b === "number") {
    return packRgba(
      Math.max(0, Math.min(255, Math.round(o.r))),
      Math.max(0, Math.min(255, Math.round(o.g))),
      Math.max(0, Math.min(255, Math.round(o.b))),
      255
    );
  }
  if (typeof o.fr === "number" && typeof o.fg === "number" && typeof o.fb === "number") {
    return packRgba(
      Math.max(0, Math.min(255, Math.round(o.fr * 255))),
      Math.max(0, Math.min(255, Math.round(o.fg * 255))),
      Math.max(0, Math.min(255, Math.round(o.fb * 255))),
      255
    );
  }
  return null;
}

function mapPathOperation(op?: string): ShapeBoolOp {
  switch (op) {
    case "subtract":
      return "subtract";
    case "intersect":
      return "intersect";
    case "exclude":
      return "exclude";
    case "combine":
    default:
      return "union";
  }
}

function isHandleDifferent(hx: number, hy: number, ax: number, ay: number): boolean {
  return Math.abs(hx - ax) > 0.01 || Math.abs(hy - ay) > 0.01;
}

/**
 * Extracts a native Pryma `ShapeLayerData` from an `ag-psd` vector shape layer.
 * Returns `null` when the layer lacks a solid fill/stroke or has no valid paths,
 * so the importer cleanly falls back to PSD rendered pixels.
 */
export function extractShapeLayerData(agLayer: AgPsdLayer): ShapeLayerData | null {
  const vm = agLayer.vectorMask;
  if (!vm || vm.disable || !Array.isArray(vm.paths) || vm.paths.length === 0) {
    return null;
  }

  // Only convert solid-color fills natively; gradient/pattern fills fall back to raster pixels
  const vf = agLayer.vectorFill;
  let fill: ShapeFillStyle = {
    enabled: false,
    color: packRgba(0, 0, 0, 255),
    opacity: 100,
  };
  if (vf) {
    if (vf.type !== "color") return null;
    const packed = rgbObjToPacked(vf.color);
    if (packed === null) return null;
    fill = {
      enabled: agLayer.vectorStroke ? agLayer.vectorStroke.fillEnabled !== false : true,
      color: packed,
      opacity: 100,
    };
  }

  let stroke: ShapeStrokeStyle = {
    enabled: false,
    color: packRgba(0, 0, 0, 255),
    width: 1,
    opacity: 100,
  };
  const vs = agLayer.vectorStroke;
  if (vs && vs.strokeEnabled) {
    if (!vs.content || vs.content.type !== "color") {
      // Non-solid strokes fall back to raster pixels for fidelity
      return null;
    }
    const packed = rgbObjToPacked(vs.content.color);
    if (packed === null) return null;
    const rawWidth = vs.lineWidth?.value ?? 1;
    stroke = {
      enabled: true,
      color: packed,
      width: Math.max(1, Math.round(rawWidth)),
      opacity: Math.max(0, Math.min(100, Math.round((vs.opacity ?? 1) * 100))),
    };
  }

  if (!fill.enabled && !stroke.enabled) return null;

  const items: ShapePathItem[] = [];
  for (let pIdx = 0; pIdx < vm.paths.length; pIdx++) {
    const path = vm.paths[pIdx];
    if (!path || !Array.isArray(path.knots) || path.knots.length < 2) continue;

    const anchors: ShapeAnchor[] = path.knots.map((k) => {
      const [inX, inY, ax, ay, outX, outY] = k.points;
      return {
        x: ax,
        y: ay,
        inHandle: isHandleDifferent(inX, inY, ax, ay) ? { x: inX, y: inY } : null,
        outHandle: isHandleDifferent(outX, outY, ax, ay) ? { x: outX, y: outY } : null,
      };
    });

    items.push({
      id: `psd-path-${crypto.randomUUID()}`,
      name: `Path ${pIdx + 1}`,
      kind: "path",
      visible: true,
      boolOp: pIdx === 0 ? "union" : mapPathOperation(path.operation),
      closed: !path.open,
      anchors,
    });
  }

  if (items.length === 0) return null;

  return {
    version: 1,
    fill,
    stroke,
    items,
  };
}
