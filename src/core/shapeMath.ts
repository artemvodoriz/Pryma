import {
  getSymmetryTransforms,
} from "./symmetry";
import {
  packRgba,
  type DocumentNode,
  type LayerNode,
  type ShapeAnchor,
  type ShapeBoolOp,
  type ShapeEllipseItem,
  type ShapeFillStyle,
  type ShapeItem,
  type ShapeLayerData,
  type ShapePathItem,
  type ShapePolygonItem,
  type ShapeRectItem,
  type ShapeStrokeStyle,
  type ShapeTriangleItem,
  type ShapeVec2,
  type SymmetrySource,
} from "./types";

const KAPPA = 0.5522847498307936; // 4/3 * (sqrt(2) - 1)
const VALID_BOOL_OPS = new Set<ShapeBoolOp>([
  "union",
  "subtract",
  "intersect",
  "exclude",
]);

let shapeItemSeq = 1;

/**
 * Generates a unique identifier for a shape sub-item.
 */
export function nextShapeItemId(prefix = "shp"): string {
  return `${prefix}-${Date.now().toString(36)}-${(shapeItemSeq++).toString(36)}`;
}

/**
 * Returns true if the given document node is a non-destructive vector shape layer.
 */
export function isShapeLayer(
  node: DocumentNode | null | undefined
): node is LayerNode & { shape: ShapeLayerData } {
  return Boolean(node && node.kind === "layer" && node.shape !== undefined);
}

/**
 * Creates a default ShapeLayerData container using the provided fill/stroke colors.
 */
export function createDefaultShapeLayerData(
  fillColor = packRgba(0, 0, 0, 255),
  strokeColor = packRgba(0, 0, 0, 255)
): ShapeLayerData {
  return {
    version: 1,
    antiAliased: false,
    fill: {
      enabled: true,
      color: fillColor >>> 0,
      opacity: 100,
    },
    stroke: {
      enabled: false,
      color: strokeColor >>> 0,
      width: 1,
      opacity: 100,
    },
    items: [],
  };
}

export function cloneShapeVec2(v: ShapeVec2 | null): ShapeVec2 | null {
  return v ? { x: v.x, y: v.y } : null;
}

export function cloneShapeAnchor(a: ShapeAnchor): ShapeAnchor {
  return {
    x: a.x,
    y: a.y,
    inHandle: cloneShapeVec2(a.inHandle),
    outHandle: cloneShapeVec2(a.outHandle),
  };
}

export function cloneShapeItem(item: ShapeItem): ShapeItem {
  if (item.kind === "path") {
    return {
      ...item,
      anchors: item.anchors.map(cloneShapeAnchor),
    };
  }
  return { ...item };
}

export function cloneShapeLayerData(
  data: ShapeLayerData | null | undefined
): ShapeLayerData | undefined {
  if (!data) return undefined;
  return {
    version: 1,
    antiAliased: Boolean(data.antiAliased),
    fill: { ...data.fill },
    stroke: { ...data.stroke },
    items: data.items.map(cloneShapeItem),
  };
}

function clampOpacity(val: unknown, fallback: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function normalizeBoolOp(val: unknown): ShapeBoolOp {
  if (typeof val === "string" && VALID_BOOL_OPS.has(val as ShapeBoolOp)) {
    return val as ShapeBoolOp;
  }
  return "union";
}

function normalizeVec2(val: unknown): ShapeVec2 | null {
  if (!val || typeof val !== "object") return null;
  const obj = val as Record<string, unknown>;
  if (
    typeof obj.x !== "number" ||
    !Number.isFinite(obj.x) ||
    typeof obj.y !== "number" ||
    !Number.isFinite(obj.y)
  ) {
    return null;
  }
  return { x: obj.x, y: obj.y };
}

function normalizeShapeItem(raw: unknown): ShapeItem | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" && o.id ? o.id : nextShapeItemId();
  const name = typeof o.name === "string" && o.name ? o.name : "Shape";
  const visible = o.visible !== false;
  const boolOp = normalizeBoolOp(o.boolOp);
  const rotationDeg =
    typeof o.rotationDeg === "number" && Number.isFinite(o.rotationDeg)
      ? o.rotationDeg
      : 0;

  if (o.kind === "rect") {
    if (
      typeof o.x !== "number" ||
      typeof o.y !== "number" ||
      typeof o.w !== "number" ||
      typeof o.h !== "number"
    ) {
      return null;
    }
    const item: ShapeRectItem = {
      id,
      name,
      kind: "rect",
      visible,
      boolOp,
      x: o.x,
      y: o.y,
      w: Math.max(0, o.w),
      h: Math.max(0, o.h),
    };
    if (rotationDeg !== 0) item.rotationDeg = rotationDeg;
    return item;
  }

  if (o.kind === "ellipse" || o.kind === "triangle" || o.kind === "polygon") {
    if (
      typeof o.cx !== "number" ||
      typeof o.cy !== "number" ||
      typeof o.rx !== "number" ||
      typeof o.ry !== "number"
    ) {
      return null;
    }
    if (o.kind === "ellipse") {
      const item: ShapeEllipseItem = {
        id,
        name,
        kind: "ellipse",
        visible,
        boolOp,
        cx: o.cx,
        cy: o.cy,
        rx: Math.max(0, o.rx),
        ry: Math.max(0, o.ry),
      };
      if (rotationDeg !== 0) item.rotationDeg = rotationDeg;
      return item;
    }
    if (o.kind === "triangle") {
      const item: ShapeTriangleItem = {
        id,
        name,
        kind: "triangle",
        visible,
        boolOp,
        cx: o.cx,
        cy: o.cy,
        rx: Math.max(0, o.rx),
        ry: Math.max(0, o.ry),
      };
      if (rotationDeg !== 0) item.rotationDeg = rotationDeg;
      return item;
    }
    const sidesRaw =
      typeof o.sides === "number" && Number.isFinite(o.sides)
        ? Math.round(o.sides)
        : 5;
    const item: ShapePolygonItem = {
      id,
      name,
      kind: "polygon",
      visible,
      boolOp,
      cx: o.cx,
      cy: o.cy,
      rx: Math.max(0, o.rx),
      ry: Math.max(0, o.ry),
      sides: Math.max(3, Math.min(64, sidesRaw)),
    };
    if (rotationDeg !== 0) item.rotationDeg = rotationDeg;
    return item;
  }

  if (o.kind === "path") {
    const anchorsRaw = Array.isArray(o.anchors) ? o.anchors : [];
    const anchors: ShapeAnchor[] = [];
    for (const aRaw of anchorsRaw) {
      if (!aRaw || typeof aRaw !== "object") continue;
      const a = aRaw as Record<string, unknown>;
      if (
        typeof a.x !== "number" ||
        !Number.isFinite(a.x) ||
        typeof a.y !== "number" ||
        !Number.isFinite(a.y)
      ) {
        continue;
      }
      anchors.push({
        x: a.x,
        y: a.y,
        inHandle: normalizeVec2(a.inHandle),
        outHandle: normalizeVec2(a.outHandle),
      });
    }
    return {
      id,
      name,
      kind: "path",
      visible,
      boolOp,
      closed: Boolean(o.closed),
      anchors,
    };
  }

  return null;
}

/**
 * Validates and normalizes persisted shape layer data loaded from a .pryma file.
 */
export function normalizeShapeLayerData(raw: unknown): ShapeLayerData | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const fillRaw = (o.fill ?? {}) as Partial<ShapeFillStyle>;
  const strokeRaw = (o.stroke ?? {}) as Partial<ShapeStrokeStyle>;
  const itemsRaw = Array.isArray(o.items) ? o.items : [];
  const items: ShapeItem[] = [];
  for (const itemRaw of itemsRaw) {
    const norm = normalizeShapeItem(itemRaw);
    if (norm) items.push(norm);
  }
  const strokeWidth =
    typeof strokeRaw.width === "number" && Number.isFinite(strokeRaw.width)
      ? Math.max(1, Math.min(128, Math.round(strokeRaw.width)))
      : 1;
  return {
    version: 1,
    antiAliased: Boolean(o.antiAliased),
    fill: {
      enabled: fillRaw.enabled !== false,
      color: typeof fillRaw.color === "number" ? fillRaw.color >>> 0 : packRgba(0, 0, 0, 255),
      opacity: clampOpacity(fillRaw.opacity, 100),
    },
    stroke: {
      enabled: Boolean(strokeRaw.enabled),
      color: typeof strokeRaw.color === "number" ? strokeRaw.color >>> 0 : packRgba(0, 0, 0, 255),
      width: strokeWidth,
      opacity: clampOpacity(strokeRaw.opacity, 100),
    },
    items,
  };
}

/**
 * Compares two ShapeLayerData values structurally for history deduplication.
 */
export function shapeLayerDataEqual(
  a: ShapeLayerData | undefined,
  b: ShapeLayerData | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Rotates a point around center `(cx, cy)` by `angleDeg` degrees clockwise in canvas coordinates.
 */
export function rotatePoint(
  x: number,
  y: number,
  cx: number,
  cy: number,
  angleDeg: number
): ShapeVec2 {
  if (!angleDeg) return { x, y };
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = x - cx;
  const dy = y - cy;
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
  };
}

/**
 * Returns the corner vertices of a regular polygon/triangle inscribed inside `(cx, cy, rx, ry)`.
 */
export function getRegularPolygonVertices(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  sides: number,
  rotationDeg = 0
): ShapeVec2[] {
  const n = Math.max(3, Math.min(64, Math.round(sides)));
  const rotRad = (rotationDeg * Math.PI) / 180;
  const pts: ShapeVec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / n + rotRad;
    pts.push({
      x: cx + Math.cos(a) * rx,
      y: cy + Math.sin(a) * ry,
    });
  }
  return pts;
}

/**
 * Returns the 4 corner vertices of a rectangle (respecting optional rotation).
 */
export function getRectVertices(item: ShapeRectItem): ShapeVec2[] {
  const x0 = item.x;
  const y0 = item.y;
  const x1 = item.x + item.w;
  const y1 = item.y + item.h;
  const cx = x0 + item.w / 2;
  const cy = y0 + item.h / 2;
  const rot = item.rotationDeg ?? 0;
  return [
    rotatePoint(x0, y0, cx, cy, rot),
    rotatePoint(x1, y0, cx, cy, rot),
    rotatePoint(x1, y1, cx, cy, rot),
    rotatePoint(x0, y1, cx, cy, rot),
  ];
}

/**
 * Converts any parametric primitive into an editable cubic Bezier ShapePathItem.
 */
export function primitiveToPathItem(item: ShapeItem): ShapePathItem {
  if (item.kind === "path") {
    return cloneShapeItem(item) as ShapePathItem;
  }

  if (item.kind === "rect") {
    const verts = getRectVertices(item);
    return {
      id: item.id,
      name: item.name,
      kind: "path",
      visible: item.visible,
      boolOp: item.boolOp,
      closed: true,
      anchors: verts.map((v) => ({
        x: v.x,
        y: v.y,
        inHandle: null,
        outHandle: null,
      })),
    };
  }

  if (item.kind === "triangle" || item.kind === "polygon") {
    const sides = item.kind === "triangle" ? 3 : item.sides;
    const verts = getRegularPolygonVertices(
      item.cx,
      item.cy,
      item.rx,
      item.ry,
      sides,
      item.rotationDeg ?? 0
    );
    return {
      id: item.id,
      name: item.name,
      kind: "path",
      visible: item.visible,
      boolOp: item.boolOp,
      closed: true,
      anchors: verts.map((v) => ({
        x: v.x,
        y: v.y,
        inHandle: null,
        outHandle: null,
      })),
    };
  }

  // Ellipse -> 4 cubic Bezier anchors using standard kappa constant.
  const { cx, cy, rx, ry } = item;
  const rot = item.rotationDeg ?? 0;
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;

  const make = (
    ax: number,
    ay: number,
    ix: number,
    iy: number,
    ox: number,
    oy: number
  ): ShapeAnchor => {
    const p = rotatePoint(ax, ay, cx, cy, rot);
    return {
      x: p.x,
      y: p.y,
      inHandle: rotatePoint(ix, iy, cx, cy, rot),
      outHandle: rotatePoint(ox, oy, cx, cy, rot),
    };
  };

  return {
    id: item.id,
    name: item.name,
    kind: "path",
    visible: item.visible,
    boolOp: item.boolOp,
    closed: true,
    anchors: [
      make(cx, cy - ry, cx - kx, cy - ry, cx + kx, cy - ry),
      make(cx + rx, cy, cx + rx, cy - ky, cx + rx, cy + ky),
      make(cx, cy + ry, cx + kx, cy + ry, cx - kx, cy + ry),
      make(cx - rx, cy, cx - rx, cy + ky, cx - rx, cy - ky),
    ],
  };
}

/**
 * Evaluates a single cubic Bezier curve at parameter t in [0..1].
 */
export function evalCubicBezier(
  p0: ShapeVec2,
  p1: ShapeVec2,
  p2: ShapeVec2,
  p3: ShapeVec2,
  t: number
): ShapeVec2 {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
  };
}

function flattenCubicRecursive(
  p0: ShapeVec2,
  p1: ShapeVec2,
  p2: ShapeVec2,
  p3: ShapeVec2,
  tolSq: number,
  out: ShapeVec2[],
  depth: number
): void {
  if (depth >= 10) {
    out.push(p3);
    return;
  }
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const lenSq = dx * dx + dy * dy;

  // Measure control point deviations from the chord p0->p3.
  let d1Sq: number;
  let d2Sq: number;
  if (lenSq < 1e-6) {
    d1Sq = (p1.x - p0.x) ** 2 + (p1.y - p0.y) ** 2;
    d2Sq = (p2.x - p0.x) ** 2 + (p2.y - p0.y) ** 2;
  } else {
    const cross1 = (p1.x - p0.x) * dy - (p1.y - p0.y) * dx;
    const cross2 = (p2.x - p0.x) * dy - (p2.y - p0.y) * dx;
    d1Sq = (cross1 * cross1) / lenSq;
    d2Sq = (cross2 * cross2) / lenSq;
  }

  if (d1Sq <= tolSq && d2Sq <= tolSq) {
    out.push(p3);
    return;
  }

  // De Casteljau midpoint split.
  const p01 = { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 };
  const p12 = { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
  const p23 = { x: (p2.x + p3.x) * 0.5, y: (p2.y + p3.y) * 0.5 };
  const p012 = { x: (p01.x + p12.x) * 0.5, y: (p01.y + p12.y) * 0.5 };
  const p123 = { x: (p12.x + p23.x) * 0.5, y: (p12.y + p23.y) * 0.5 };
  const mid = { x: (p012.x + p123.x) * 0.5, y: (p012.y + p123.y) * 0.5 };

  flattenCubicRecursive(p0, p01, p012, mid, tolSq, out, depth + 1);
  flattenCubicRecursive(mid, p123, p23, p3, tolSq, out, depth + 1);
}

export interface FlattenedShape {
  points: ShapeVec2[];
  closed: boolean;
}

/**
 * Flattens any ShapeItem into a polyline with the specified geometric flatness tolerance.
 */
export function flattenShapeItem(item: ShapeItem, tolerance = 0.2): FlattenedShape {
  if (item.kind === "rect") {
    return { points: getRectVertices(item), closed: true };
  }

  if (item.kind === "triangle") {
    return {
      points: getRegularPolygonVertices(
        item.cx,
        item.cy,
        item.rx,
        item.ry,
        3,
        item.rotationDeg ?? 0
      ),
      closed: true,
    };
  }

  if (item.kind === "polygon") {
    return {
      points: getRegularPolygonVertices(
        item.cx,
        item.cy,
        item.rx,
        item.ry,
        item.sides,
        item.rotationDeg ?? 0
      ),
      closed: true,
    };
  }

  if (item.kind === "ellipse") {
    const maxR = Math.max(item.rx, item.ry);
    const steps = Math.max(24, Math.min(256, Math.ceil(maxR * 4)));
    const rotRad = ((item.rotationDeg ?? 0) * Math.PI) / 180;
    const cosR = Math.cos(rotRad);
    const sinR = Math.sin(rotRad);
    const points: ShapeVec2[] = [];
    for (let i = 0; i < steps; i++) {
      const a = (i * Math.PI * 2) / steps;
      const lx = Math.cos(a) * item.rx;
      const ly = Math.sin(a) * item.ry;
      points.push({
        x: item.cx + lx * cosR - ly * sinR,
        y: item.cy + lx * sinR + ly * cosR,
      });
    }
    return { points, closed: true };
  }

  // Freeform cubic Bezier path
  const { anchors, closed } = item;
  if (anchors.length === 0) return { points: [], closed };
  if (anchors.length === 1) return { points: [{ x: anchors[0].x, y: anchors[0].y }], closed: false };

  const tolSq = Math.max(0.01, tolerance) ** 2;
  const out: ShapeVec2[] = [{ x: anchors[0].x, y: anchors[0].y }];
  const segCount = closed ? anchors.length : anchors.length - 1;

  for (let i = 0; i < segCount; i++) {
    const a = anchors[i];
    const b = anchors[(i + 1) % anchors.length];
    const p0 = { x: a.x, y: a.y };
    const p3 = { x: b.x, y: b.y };
    if (!a.outHandle && !b.inHandle) {
      if (!(closed && i === segCount - 1)) {
        out.push(p3);
      }
      continue;
    }
    const p1 = a.outHandle ?? p0;
    const p2 = b.inHandle ?? p3;
    flattenCubicRecursive(p0, p1, p2, p3, tolSq, out, 0);
  }

  if (closed && out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-4) {
      out.pop();
    }
  }

  return { points: out, closed };
}

/**
 * Computes the axis-aligned bounding box of a ShapeItem in canvas space.
 */
export function getShapeItemBounds(
  item: ShapeItem
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const flat = flattenShapeItem(item, 0.5);
  if (flat.points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of flat.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Translates a ShapeItem in-place by `(dx, dy)` in canvas coordinates.
 */
export function translateShapeItem(item: ShapeItem, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  if (item.kind === "rect") {
    item.x += dx;
    item.y += dy;
    return;
  }
  if (item.kind === "path") {
    for (const a of item.anchors) {
      a.x += dx;
      a.y += dy;
      if (a.inHandle) {
        a.inHandle.x += dx;
        a.inHandle.y += dy;
      }
      if (a.outHandle) {
        a.outHandle.x += dx;
        a.outHandle.y += dy;
      }
    }
    return;
  }
  item.cx += dx;
  item.cy += dy;
}

/**
 * Translates all items in a ShapeLayerData by `(dx, dy)`.
 */
export function translateShapeLayerData(
  data: ShapeLayerData,
  dx: number,
  dy: number
): void {
  for (const item of data.items) {
    translateShapeItem(item, dx, dy);
  }
}

/**
 * Applies an arbitrary point transformation to a ShapeItem (converting primitives to paths).
 */
export function transformShapeItem(
  item: ShapeItem,
  mapPoint: (p: ShapeVec2) => ShapeVec2
): ShapePathItem {
  const path = primitiveToPathItem(item);
  path.anchors = path.anchors.map((a) => {
    const p = mapPoint({ x: a.x, y: a.y });
    return {
      x: p.x,
      y: p.y,
      inHandle: a.inHandle ? mapPoint(a.inHandle) : null,
      outHandle: a.outHandle ? mapPoint(a.outHandle) : null,
    };
  });
  return path;
}

/**
 * Generates exact symmetric copies of a ShapeItem using the active SymmetrySource.
 * Index 0 is always the original item; subsequent entries are transformed copies
 * aligned strictly to the grid intersection `(cx, cy)`.
 */
export function mirrorShapeItemWithSymmetry(
  item: ShapeItem,
  source: SymmetrySource | null | undefined
): ShapeItem[] {
  if (!source) return [cloneShapeItem(item)];
  const transforms = getSymmetryTransforms(source.preset);
  if (transforms.length <= 1) return [cloneShapeItem(item)];

  const { cx, cy } = source;
  // Map continuous canvas coordinate (pixel center ix + 0.5) using the exact discrete formula.
  const out: ShapeItem[] = [cloneShapeItem(item)];
  for (let i = 1; i < transforms.length; i++) {
    const fn = transforms[i];
    const mapped = transformShapeItem(item, (p) => {
      const r = fn(p.x - 0.5, p.y - 0.5, cx, cy);
      return { x: r.x + 0.5, y: r.y + 0.5 };
    });
    mapped.id = nextShapeItemId(item.kind);
    mapped.name = `${item.name} sym`;
    out.push(mapped);
  }
  return out;
}

/**
 * Computes the shortest distance from point `p` to line segment `a->b`.
 */
export function distanceToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): { dist: number; t: number } {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-8) {
    return { dist: Math.hypot(px - ax, py - ay), t: 0 };
  }
  let t = ((px - ax) * vx + (py - ay) * vy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = ax + vx * t;
  const projY = ay + vy * t;
  return { dist: Math.hypot(px - projX, py - projY), t };
}

/**
 * Tests if a point `(x, y)` lies inside a closed polygon using the even-odd rule.
 */
export function pointInPolygonEvenOdd(
  x: number,
  y: number,
  pts: ShapeVec2[]
): boolean {
  const n = pts.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    const intersects =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Splits a cubic Bezier segment at parameter `t` using de Casteljau's algorithm.
 */
export function splitCubicBezier(
  a: ShapeAnchor,
  b: ShapeAnchor,
  t: number
): {
  aOut: ShapeVec2 | null;
  mid: ShapeAnchor;
  bIn: ShapeVec2 | null;
} {
  if (!a.outHandle && !b.inHandle) {
    const mx = a.x + (b.x - a.x) * t;
    const my = a.y + (b.y - a.y) * t;
    return {
      aOut: null,
      mid: { x: mx, y: my, inHandle: null, outHandle: null },
      bIn: null,
    };
  }
  const p0 = { x: a.x, y: a.y };
  const p1 = a.outHandle ?? p0;
  const p3 = { x: b.x, y: b.y };
  const p2 = b.inHandle ?? p3;

  const p01 = { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t };
  const p12 = { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t };
  const p23 = { x: p2.x + (p3.x - p2.x) * t, y: p2.y + (p3.y - p2.y) * t };
  const p012 = { x: p01.x + (p12.x - p01.x) * t, y: p01.y + (p12.y - p01.y) * t };
  const p123 = { x: p12.x + (p23.x - p12.x) * t, y: p12.y + (p23.y - p12.y) * t };
  const m = { x: p012.x + (p123.x - p012.x) * t, y: p012.y + (p123.y - p012.y) * t };

  return {
    aOut: p01,
    mid: { x: m.x, y: m.y, inHandle: p012, outHandle: p123 },
    bIn: p23,
  };
}

export interface ShapeSegmentHit {
  itemId: string;
  segmentIndex: number;
  t: number;
}

/**
 * Hit-tests the visible outline segments of shape items (including primitives
 * evaluated via `primitiveToPathItem`, matching the rendered Pen overlay).
 */
export function hitTestShapeSegment(
  items: ShapeItem[],
  pt: ShapeVec2,
  radius: number
): ShapeSegmentHit | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item.visible) continue;
    const pathItem = item.kind === "path" ? item : primitiveToPathItem(item);
    const segCount = pathItem.closed
      ? pathItem.anchors.length
      : pathItem.anchors.length - 1;
    for (let s = 0; s < segCount; s++) {
      const a = pathItem.anchors[s];
      const b = pathItem.anchors[(s + 1) % pathItem.anchors.length];
      const samples = a.outHandle || b.inHandle ? 16 : 1;
      let prev = { x: a.x, y: a.y };
      let bestDist = Infinity;
      let bestT = 0.5;
      for (let k = 1; k <= samples; k++) {
        const next =
          samples === 1
            ? { x: b.x, y: b.y }
            : evalCubicBezier(
                { x: a.x, y: a.y },
                a.outHandle ?? { x: a.x, y: a.y },
                b.inHandle ?? { x: b.x, y: b.y },
                { x: b.x, y: b.y },
                k / samples
              );
        const res = distanceToSegment(pt.x, pt.y, prev.x, prev.y, next.x, next.y);
        if (res.dist < bestDist) {
          bestDist = res.dist;
          bestT = (k - 1 + res.t) / samples;
        }
        prev = next;
      }
      if (bestDist <= radius) {
        return { itemId: item.id, segmentIndex: s, t: bestT };
      }
    }
  }
  return null;
}
