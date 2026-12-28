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
  type ShapeStarItem,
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
    fill: {
      enabled: true,
      color: fillColor >>> 0,
      opacity: 100,
    },
    stroke: {
      enabled: true,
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
  if (item.kind === "rect" && item.cornerRadii) {
    return {
      ...item,
      cornerRadii: [
        item.cornerRadii[0],
        item.cornerRadii[1],
        item.cornerRadii[2],
        item.cornerRadii[3],
      ],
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
    if (Array.isArray(o.cornerRadii) && o.cornerRadii.length === 4) {
      const radii = o.cornerRadii.map((r) =>
        typeof r === "number" && Number.isFinite(r) ? Math.max(0, r) : 0
      ) as [number, number, number, number];
      if (radii.some((r) => r > 1e-4)) {
        item.cornerRadii = radii;
      }
    }
    return item;
  }

  if (
    o.kind === "ellipse" ||
    o.kind === "triangle" ||
    o.kind === "polygon" ||
    o.kind === "star"
  ) {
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
      if (
        typeof o.cornerRadius === "number" &&
        Number.isFinite(o.cornerRadius) &&
        o.cornerRadius > 1e-4
      ) {
        item.cornerRadius = o.cornerRadius;
      }
      if (rotationDeg !== 0) item.rotationDeg = rotationDeg;
      return item;
    }
    if (o.kind === "star") {
      const ptsRaw =
        typeof o.points === "number" && Number.isFinite(o.points)
          ? Math.round(o.points)
          : 5;
      const ratioRaw =
        typeof o.innerRatio === "number" && Number.isFinite(o.innerRatio)
          ? o.innerRatio
          : 0.45;
      const item: ShapeStarItem = {
        id,
        name,
        kind: "star",
        visible,
        boolOp,
        cx: o.cx,
        cy: o.cy,
        rx: Math.max(0, o.rx),
        ry: Math.max(0, o.ry),
        points: Math.max(3, Math.min(64, ptsRaw)),
        innerRatio: Math.max(0.05, Math.min(0.95, ratioRaw)),
      };
      if (
        typeof o.outerRadius === "number" &&
        Number.isFinite(o.outerRadius) &&
        o.outerRadius > 1e-4
      ) {
        item.outerRadius = o.outerRadius;
      }
      if (
        typeof o.innerRadius === "number" &&
        Number.isFinite(o.innerRadius) &&
        o.innerRadius > 1e-4
      ) {
        item.innerRadius = o.innerRadius;
      }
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
    if (
      typeof o.cornerRadius === "number" &&
      Number.isFinite(o.cornerRadius) &&
      o.cornerRadius > 1e-4
    ) {
      item.cornerRadius = o.cornerRadius;
    }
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
 * Returns true if the rectangle has any positive corner radius.
 */
export function hasRectCornerRadii(item: ShapeRectItem): boolean {
  return Boolean(item.cornerRadii && item.cornerRadii.some((r) => r > 1e-4));
}

/**
 * Returns clamped corner radii [topLeft, topRight, bottomRight, bottomLeft] so adjacent arcs never overlap.
 */
export function getClampedRectCornerRadii(
  item: ShapeRectItem
): [number, number, number, number] {
  const raw = item.cornerRadii;
  if (!raw) return [0, 0, 0, 0];
  let tl = Math.max(0, raw[0]);
  let tr = Math.max(0, raw[1]);
  let br = Math.max(0, raw[2]);
  let bl = Math.max(0, raw[3]);
  const w = Math.max(0, item.w);
  const h = Math.max(0, item.h);
  let scale = 1;
  if (tl + tr > w && tl + tr > 0) scale = Math.min(scale, w / (tl + tr));
  if (bl + br > w && bl + br > 0) scale = Math.min(scale, w / (bl + br));
  if (tl + bl > h && tl + bl > 0) scale = Math.min(scale, h / (tl + bl));
  if (tr + br > h && tr + br > 0) scale = Math.min(scale, h / (tr + br));
  if (scale < 1) {
    tl *= scale;
    tr *= scale;
    br *= scale;
    bl *= scale;
  }
  return [tl, tr, br, bl];
}

/**
 * Builds cubic Bezier anchors for a rectangle (including optional per-corner radii and rotation).
 */
function getRectPathAnchors(item: ShapeRectItem): ShapeAnchor[] {
  const [tl, tr, br, bl] = getClampedRectCornerRadii(item);
  if (tl <= 1e-4 && tr <= 1e-4 && br <= 1e-4 && bl <= 1e-4) {
    return getRectVertices(item).map((v) => ({
      x: v.x,
      y: v.y,
      inHandle: null,
      outHandle: null,
    }));
  }

  const x0 = item.x;
  const y0 = item.y;
  const x1 = item.x + item.w;
  const y1 = item.y + item.h;
  const cx = x0 + item.w / 2;
  const cy = y0 + item.h / 2;
  const rot = item.rotationDeg ?? 0;
  const rp = (x: number, y: number): ShapeVec2 => rotatePoint(x, y, cx, cy, rot);

  const anchors: ShapeAnchor[] = [];
  const pushCorner = (
    pIn: ShapeVec2,
    pOut: ShapeVec2,
    r: number,
    hIn: ShapeVec2,
    hOut: ShapeVec2
  ) => {
    if (r <= 1e-4) {
      anchors.push({ x: rp(pIn.x, pIn.y).x, y: rp(pIn.x, pIn.y).y, inHandle: null, outHandle: null });
      return;
    }
    const a1 = rp(pIn.x, pIn.y);
    const a2 = rp(pOut.x, pOut.y);
    anchors.push({ x: a1.x, y: a1.y, inHandle: null, outHandle: rp(hIn.x, hIn.y) });
    anchors.push({ x: a2.x, y: a2.y, inHandle: rp(hOut.x, hOut.y), outHandle: null });
  };

  // Top-left (west edge -> north edge)
  pushCorner({ x: x0, y: y0 + tl }, { x: x0 + tl, y: y0 }, tl, { x: x0, y: y0 + tl * (1 - KAPPA) }, { x: x0 + tl * (1 - KAPPA), y: y0 });
  // Top-right (north edge -> east edge)
  pushCorner({ x: x1 - tr, y: y0 }, { x: x1, y: y0 + tr }, tr, { x: x1 - tr * (1 - KAPPA), y: y0 }, { x: x1, y: y0 + tr * (1 - KAPPA) });
  // Bottom-right (east edge -> south edge)
  pushCorner({ x: x1, y: y1 - br }, { x: x1 - br, y: y1 }, br, { x: x1, y: y1 - br * (1 - KAPPA) }, { x: x1 - br * (1 - KAPPA), y: y1 });
  // Bottom-left (south edge -> west edge)
  pushCorner({ x: x0 + bl, y: y1 }, { x: x0, y: y1 - bl }, bl, { x: x0 + bl * (1 - KAPPA), y: y1 }, { x: x0, y: y1 - bl * (1 - KAPPA) });

  return anchors;
}

/**
 * Returns true if the item is a straight 2-point open line (no Bezier handles).
 */
export function isLinePrimitiveItem(item: ShapeItem): item is ShapePathItem {
  return (
    item.kind === "path" &&
    !item.closed &&
    item.anchors.length === 2 &&
    !hasBezierHandles(item.anchors[0]) &&
    !hasBezierHandles(item.anchors[1])
  );
}

/**
 * Returns alternating outer and inner vertices of a star inscribed inside `(cx, cy, rx, ry)`.
 */
function getStarVertices(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  points: number,
  innerRatio: number,
  rotationDeg = 0
): ShapeVec2[] {
  const n = Math.max(3, Math.min(64, Math.round(points)));
  const ratio = Math.max(0.05, Math.min(0.95, innerRatio));
  const rotRad = (rotationDeg * Math.PI) / 180;
  const total = n * 2;
  const verts: ShapeVec2[] = [];
  for (let i = 0; i < total; i++) {
    // Start at top (-90 deg) matching triangles and regular polygons.
    const a = -Math.PI / 2 + (i * Math.PI * 2) / total + rotRad;
    const scale = i % 2 === 0 ? 1 : ratio;
    verts.push({
      x: cx + Math.cos(a) * rx * scale,
      y: cy + Math.sin(a) * ry * scale,
    });
  }
  return verts;
}

/**
 * Builds cubic Bezier anchors for a closed polygon with per-vertex circular corner fillets.
 * Works uniformly for both convex corners (triangles, polygons, star tips) and concave corners (star valleys).
 */
function buildRoundedPolygonAnchors(
  verts: ShapeVec2[],
  radii: number[]
): ShapeAnchor[] {
  const n = verts.length;
  if (n < 3 || !radii.some((r) => r > 1e-4)) {
    return verts.map((v) => ({
      x: v.x,
      y: v.y,
      inHandle: null,
      outHandle: null,
    }));
  }

  const rawD = new Array<number>(n).fill(0);
  const tanHalf = new Array<number>(n).fill(0);
  const thetaArr = new Array<number>(n).fill(0);
  const u1xArr = new Array<number>(n).fill(0);
  const u1yArr = new Array<number>(n).fill(0);
  const u2xArr = new Array<number>(n).fill(0);
  const u2yArr = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i++) {
    const r = Math.max(0, radii[i] ?? 0);
    if (r <= 1e-4) continue;
    const prev = verts[(i - 1 + n) % n];
    const curr = verts[i];
    const next = verts[(i + 1) % n];
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    const u1x = v1x / l1;
    const u1y = v1y / l1;
    const u2x = v2x / l2;
    const u2y = v2y / l2;
    const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    const theta = Math.acos(dot);
    if (theta < 1e-4 || Math.PI - theta < 1e-4) continue;
    const th = Math.tan(theta * 0.5);
    if (th < 1e-5) continue;
    rawD[i] = r / th;
    tanHalf[i] = th;
    thetaArr[i] = theta;
    u1xArr[i] = u1x;
    u1yArr[i] = u1y;
    u2xArr[i] = u2x;
    u2yArr[i] = u2y;
  }

  // Clamp per edge so adjacent corner fillets never overlap.
  const edgeScale = new Array<number>(n).fill(1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const edgeLen = Math.hypot(verts[j].x - verts[i].x, verts[j].y - verts[i].y);
    const sum = rawD[i] + rawD[j];
    if (sum > edgeLen && sum > 1e-6) {
      const s = edgeLen / sum;
      if (s < edgeScale[i]) edgeScale[i] = s;
      if (s < edgeScale[j]) edgeScale[j] = s;
    }
  }

  const anchors: ShapeAnchor[] = [];
  for (let i = 0; i < n; i++) {
    const curr = verts[i];
    const d = rawD[i] * edgeScale[i];
    if (d <= 1e-4) {
      anchors.push({ x: curr.x, y: curr.y, inHandle: null, outHandle: null });
      continue;
    }
    const actualR = d * tanHalf[i];
    const alpha = Math.PI - thetaArr[i];
    const h = actualR * (4 / 3) * Math.tan(alpha * 0.25);
    const u1x = u1xArr[i];
    const u1y = u1yArr[i];
    const u2x = u2xArr[i];
    const u2y = u2yArr[i];
    const pInX = curr.x + u1x * d;
    const pInY = curr.y + u1y * d;
    const pOutX = curr.x + u2x * d;
    const pOutY = curr.y + u2y * d;
    anchors.push({
      x: pInX,
      y: pInY,
      inHandle: null,
      outHandle: { x: pInX - u1x * h, y: pInY - u1y * h },
    });
    anchors.push({
      x: pOutX,
      y: pOutY,
      inHandle: { x: pOutX - u2x * h, y: pOutY - u2y * h },
      outHandle: null,
    });
  }
  return anchors;
}

/**
 * Converts any parametric primitive into an editable cubic Bezier ShapePathItem.
 */
export function primitiveToPathItem(item: ShapeItem): ShapePathItem {
  if (item.kind === "path") {
    return cloneShapeItem(item) as ShapePathItem;
  }

  if (item.kind === "rect") {
    return {
      id: item.id,
      name: item.name,
      kind: "path",
      visible: item.visible,
      boolOp: item.boolOp,
      closed: true,
      anchors: getRectPathAnchors(item),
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
    const r = Math.max(0, item.cornerRadius ?? 0);
    return {
      id: item.id,
      name: item.name,
      kind: "path",
      visible: item.visible,
      boolOp: item.boolOp,
      closed: true,
      anchors: buildRoundedPolygonAnchors(
        verts,
        verts.map(() => r)
      ),
    };
  }

  if (item.kind === "star") {
    const verts = getStarVertices(
      item.cx,
      item.cy,
      item.rx,
      item.ry,
      item.points,
      item.innerRatio,
      item.rotationDeg ?? 0
    );
    const outerR = Math.max(0, item.outerRadius ?? 0);
    const innerR = Math.max(0, item.innerRadius ?? 0);
    return {
      id: item.id,
      name: item.name,
      kind: "path",
      visible: item.visible,
      boolOp: item.boolOp,
      closed: true,
      anchors: buildRoundedPolygonAnchors(
        verts,
        verts.map((_, i) => (i % 2 === 0 ? outerR : innerR))
      ),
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
    if (hasRectCornerRadii(item)) {
      return flattenShapeItem(primitiveToPathItem(item), tolerance);
    }
    return { points: getRectVertices(item), closed: true };
  }

  if (item.kind === "triangle") {
    if ((item.cornerRadius ?? 0) > 1e-4) {
      return flattenShapeItem(primitiveToPathItem(item), tolerance);
    }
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
    if ((item.cornerRadius ?? 0) > 1e-4) {
      return flattenShapeItem(primitiveToPathItem(item), tolerance);
    }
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

  if (item.kind === "star") {
    if ((item.outerRadius ?? 0) > 1e-4 || (item.innerRadius ?? 0) > 1e-4) {
      return flattenShapeItem(primitiveToPathItem(item), tolerance);
    }
    return {
      points: getStarVertices(
        item.cx,
        item.cy,
        item.rx,
        item.ry,
        item.points,
        item.innerRatio,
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

export interface AdaptiveTransformOptions {
  /** Maximum midpoint deviation in canvas pixels before splitting a segment (default 0.35). */
  tolerance?: number;
  /** Maximum recursive subdivision depth per segment (default 4). */
  maxDepth?: number;
}

/**
 * Applies a nonlinear point transformation (Distort homography or Warp Bezier mesh)
 * to a ShapeItem, adaptively subdividing cubic Bezier segments via `splitCubicBezier`
 * so curved and straight edges stay faithful to the deformed surface.
 */
export function transformShapeItemWithMap(
  item: ShapeItem,
  mapPoint: (p: ShapeVec2) => ShapeVec2,
  opts?: AdaptiveTransformOptions
): ShapePathItem {
  const tol = opts?.tolerance ?? 0.35;
  const tolSq = tol * tol;
  const maxDepth = opts?.maxDepth ?? 4;
  const path = primitiveToPathItem(item);
  const srcAnchors = path.anchors;
  const n = srcAnchors.length;
  if (n === 0) return path;
  if (n === 1) {
    const p = mapPoint({ x: srcAnchors[0].x, y: srcAnchors[0].y });
    path.anchors = [
      {
        x: p.x,
        y: p.y,
        inHandle: srcAnchors[0].inHandle ? mapPoint(srcAnchors[0].inHandle) : null,
        outHandle: srcAnchors[0].outHandle ? mapPoint(srcAnchors[0].outHandle) : null,
      },
    ];
    return path;
  }

  const outAnchors: ShapeAnchor[] = [];
  const segCount = path.closed ? n : n - 1;

  const ensureStart = (a: ShapeAnchor): ShapeAnchor => {
    const p = mapPoint({ x: a.x, y: a.y });
    return {
      x: p.x,
      y: p.y,
      inHandle: a.inHandle ? mapPoint(a.inHandle) : null,
      outHandle: a.outHandle ? mapPoint(a.outHandle) : null,
    };
  };

  // Seed first anchor (inHandle updated if closed wrap-around splits final segment)
  outAnchors.push(ensureStart(srcAnchors[0]));

  const emitSegment = (
    p0: ShapeVec2,
    c1: ShapeVec2 | null,
    c2: ShapeVec2 | null,
    p3: ShapeVec2,
    endOrigInHandle: ShapeVec2 | null,
    endOrigOutHandle: ShapeVec2 | null,
    isLastClosing: boolean,
    depth: number
  ): void => {
    const effC1 = c1 ?? { x: p0.x + (p3.x - p0.x) / 3, y: p0.y + (p3.y - p0.y) / 3 };
    const effC2 = c2 ?? { x: p0.x + (p3.x - p0.x) * (2 / 3), y: p0.y + (p3.y - p0.y) * (2 / 3) };
    const mp0 = mapPoint(p0);
    const mp3 = mapPoint(p3);
    const mc1 = c1 ? mapPoint(c1) : null;
    const mc2 = c2 ? mapPoint(c2) : null;

    let shouldSplit = false;
    if (depth < maxDepth) {
      const midSrc = evalCubicBezier(p0, effC1, effC2, p3, 0.5);
      const midTrue = mapPoint(midSrc);
      const midApprox = evalCubicBezier(
        mp0,
        mc1 ?? { x: mp0.x + (mp3.x - mp0.x) / 3, y: mp0.y + (mp3.y - mp0.y) / 3 },
        mc2 ?? { x: mp0.x + (mp3.x - mp0.x) * (2 / 3), y: mp0.y + (mp3.y - mp0.y) * (2 / 3) },
        mp3,
        0.5
      );
      const dx = midTrue.x - midApprox.x;
      const dy = midTrue.y - midApprox.y;
      if (dx * dx + dy * dy > tolSq) {
        shouldSplit = true;
      } else {
        // Also check quarter points to catch S-curves under strong warp
        const q1Src = evalCubicBezier(p0, effC1, effC2, p3, 0.25);
        const q1True = mapPoint(q1Src);
        const q1Approx = evalCubicBezier(
          mp0,
          mc1 ?? { x: mp0.x + (mp3.x - mp0.x) / 3, y: mp0.y + (mp3.y - mp0.y) / 3 },
          mc2 ?? { x: mp0.x + (mp3.x - mp0.x) * (2 / 3), y: mp0.y + (mp3.y - mp0.y) * (2 / 3) },
          mp3,
          0.25
        );
        const d1x = q1True.x - q1Approx.x;
        const d1y = q1True.y - q1Approx.y;
        if (d1x * d1x + d1y * d1y > tolSq) shouldSplit = true;
      }
    }

    if (shouldSplit) {
      const split = splitCubicBezier(
        { x: p0.x, y: p0.y, inHandle: null, outHandle: effC1 },
        { x: p3.x, y: p3.y, inHandle: effC2, outHandle: null },
        0.5
      );
      const prevAnchor = outAnchors[outAnchors.length - 1];
      prevAnchor.outHandle = split.aOut ? mapPoint(split.aOut) : null;
      const midIn = split.mid.inHandle ? mapPoint(split.mid.inHandle) : null;
      const midOut = split.mid.outHandle ? mapPoint(split.mid.outHandle) : null;
      const midMapped = mapPoint({ x: split.mid.x, y: split.mid.y });
      outAnchors.push({
        x: midMapped.x,
        y: midMapped.y,
        inHandle: midIn,
        outHandle: midOut,
      });
      emitSegment(
        { x: split.mid.x, y: split.mid.y },
        split.mid.outHandle,
        split.bIn,
        p3,
        split.bIn,
        endOrigOutHandle,
        isLastClosing,
        depth + 1
      );
      return;
    }

    // No further split needed: attach exact mapped handles on previous and end anchors
    const prevAnchor = outAnchors[outAnchors.length - 1];
    prevAnchor.outHandle = mc1;
    if (isLastClosing) {
      outAnchors[0].inHandle = mc2;
    } else {
      outAnchors.push({
        x: mp3.x,
        y: mp3.y,
        inHandle: mc2 ?? (endOrigInHandle ? mapPoint(endOrigInHandle) : null),
        outHandle: endOrigOutHandle ? mapPoint(endOrigOutHandle) : null,
      });
    }
  };

  for (let s = 0; s < segCount; s++) {
    const a = srcAnchors[s];
    const b = srcAnchors[(s + 1) % n];
    const isLastClosing = path.closed && s === segCount - 1;
    emitSegment(
      { x: a.x, y: a.y },
      a.outHandle,
      b.inHandle,
      { x: b.x, y: b.y },
      b.inHandle,
      b.outHandle,
      isLastClosing,
      0
    );
  }

  path.anchors = outAnchors;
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
 * Returns true if the anchor has at least one Bezier handle.
 */
export function hasBezierHandles(anchor: ShapeAnchor): boolean {
  return anchor.inHandle !== null || anchor.outHandle !== null;
}

/**
 * Returns true if an open path can be closed into a valid shape.
 * Requires 3+ anchors, or 2 anchors when at least one has a Bezier handle.
 */
export function canCloseShapePath(path: ShapePathItem): boolean {
  if (path.closed) return false;
  if (path.anchors.length >= 3) return true;
  if (path.anchors.length === 2) {
    return path.anchors.some(hasBezierHandles);
  }
  return false;
}

function polygonArea(points: ShapeVec2[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

/**
 * Closes a path and, for a 2-point Bezier path whose handles lie flat along
 * the chord (zero enclosed area), offsets existing handles perpendicular to
 * the chord so closing forms a visible curved shape instead of a flat line.
 */
export function closeShapePath(path: ShapePathItem): void {
  path.closed = true;
  if (path.anchors.length !== 2) return;

  const [a, b] = path.anchors;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const chordLen = Math.hypot(dx, dy);
  if (chordLen < 1) return;

  const flat = flattenShapeItem(path, 0.5);
  const minArea = Math.max(0.5, chordLen * 0.15);
  if (flat.points.length >= 3 && polygonArea(flat.points) >= minArea) {
    return;
  }

  const nx = -dy / chordLen;
  const ny = dx / chordLen;
  const bow = Math.max(4, chordLen * 0.25);

  const nudgeAnchor = (anchor: ShapeAnchor, sideSign: 1 | -1): void => {
    if (!hasBezierHandles(anchor)) return;

    // Always place both symmetric perpendicular handles so both the original
    // segment and the newly added closing segment get their own Bezier handle.
    // Flip normal sign on anchor `b` so `a.outHandle`/`b.inHandle` arch together
    // on one side and `b.outHandle`/`a.inHandle` arch together on the opposite side.
    const outX = nx * bow * sideSign;
    const outY = ny * bow * sideSign;
    anchor.outHandle = { x: anchor.x + outX, y: anchor.y + outY };
    anchor.inHandle = { x: anchor.x - outX, y: anchor.y - outY };
  };

  nudgeAnchor(a, 1);
  nudgeAnchor(b, -1);
}

/**
 * Reverses an open path's anchor order and swaps each anchor's in/out handles
 * so new points appended to the end continue from the original start node.
 */
export function reverseShapePath(path: ShapePathItem): void {
  path.anchors.reverse();
  for (const a of path.anchors) {
    const prevIn = a.inHandle;
    a.inHandle = a.outHandle;
    a.outHandle = prevIn;
  }
}

/**
 * Deletes a single segment (`anchors[segmentIndex]` -> `anchors[(segmentIndex + 1) % n]`).
 * - Closed paths open at the deleted segment (preserving the rest as one open path).
 * - Open paths split into 0, 1, or 2 open paths (discarding fragments with < 2 anchors).
 */
export function deleteShapePathSegment(
  path: ShapePathItem,
  segmentIndex: number
): ShapePathItem[] {
  const n = path.anchors.length;
  if (n < 2) return [];

  if (path.closed) {
    const start = (segmentIndex + 1) % n;
    const reordered: ShapeAnchor[] = [];
    for (let i = 0; i < n; i++) {
      reordered.push(cloneShapeAnchor(path.anchors[(start + i) % n]));
    }
    reordered[0].inHandle = null;
    reordered[reordered.length - 1].outHandle = null;
    return [
      {
        ...path,
        closed: false,
        anchors: reordered,
      },
    ];
  }

  if (segmentIndex < 0 || segmentIndex >= n - 1) return [path];

  const leftAnchors = path.anchors
    .slice(0, segmentIndex + 1)
    .map((a) => cloneShapeAnchor(a));
  const rightAnchors = path.anchors
    .slice(segmentIndex + 1)
    .map((a) => cloneShapeAnchor(a));

  if (leftAnchors.length > 0) {
    leftAnchors[leftAnchors.length - 1].outHandle = null;
  }
  if (rightAnchors.length > 0) {
    rightAnchors[0].inHandle = null;
  }

  const result: ShapePathItem[] = [];
  if (leftAnchors.length >= 2) {
    result.push({
      ...path,
      closed: false,
      anchors: leftAnchors,
    });
  }
  if (rightAnchors.length >= 2) {
    result.push({
      ...path,
      id: result.length === 0 ? path.id : nextShapeItemId("path"),
      closed: false,
      anchors: rightAnchors,
    });
  }
  return result;
}

function cleanClosedPolygon(points: ShapeVec2[]): ShapeVec2[] {
  const out: ShapeVec2[] = [];
  for (const p of points) {
    if (
      out.length === 0 ||
      Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) > 1e-4
    ) {
      out.push({ x: p.x, y: p.y });
    }
  }
  while (
    out.length > 1 &&
    Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= 1e-4
  ) {
    out.pop();
  }
  return out;
}

function shapeItemHasCurves(item: ShapeItem): boolean {
  if (item.kind === "ellipse") return true;
  if (item.kind === "path") {
    return item.anchors.some((a) => a.inHandle !== null || a.outHandle !== null);
  }
  return false;
}

function quantizePointKey(p: ShapeVec2): string {
  return `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;
}

function perpendicularDistance(
  p: ShapeVec2,
  a: ShapeVec2,
  b: ShapeVec2
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
}

function simplifyPolylineRdp(points: ShapeVec2[], eps: number): ShapeVec2[] {
  if (points.length <= 2) return points;
  let maxDist = -1;
  let splitIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }
  if (maxDist <= eps) return [first, last];
  const left = simplifyPolylineRdp(points.slice(0, splitIdx + 1), eps);
  const right = simplifyPolylineRdp(points.slice(splitIdx), eps);
  return [...left.slice(0, -1), ...right];
}

function simplifyClosedLoop(points: ShapeVec2[], eps: number): ShapeVec2[] {
  let pts = cleanClosedPolygon(points);
  if (pts.length <= 3) return pts;

  // Pass 1: remove strictly collinear vertices around the closed ring.
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    const next: ShapeVec2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length];
      const curr = pts[i];
      const nxt = pts[(i + 1) % pts.length];
      if (perpendicularDistance(curr, prev, nxt) <= 1e-3) {
        changed = true;
      } else {
        next.push(curr);
      }
    }
    pts = next;
  }

  // Pass 2: gentle RDP simplification for merged curved contours.
  if (eps > 0.02 && pts.length > 4) {
    // Split ring at the two farthest vertices so RDP preserves overall silhouette.
    let idxA = 0;
    let idxB = 0;
    let bestD = -1;
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const d = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
        if (d > bestD) {
          bestD = d;
          idxA = i;
          idxB = j;
        }
      }
    }
    const chain1: ShapeVec2[] = [];
    for (let i = idxA; ; i = (i + 1) % pts.length) {
      chain1.push(pts[i]);
      if (i === idxB) break;
    }
    const chain2: ShapeVec2[] = [];
    for (let i = idxB; ; i = (i + 1) % pts.length) {
      chain2.push(pts[i]);
      if (i === idxA) break;
    }
    const s1 = simplifyPolylineRdp(chain1, eps);
    const s2 = simplifyPolylineRdp(chain2, eps);
    pts = cleanClosedPolygon([...s1.slice(0, -1), ...s2.slice(0, -1)]);
  }

  return pts;
}

/**
 * Merges 2+ closed shape items into unified vector `ShapePathItem` contour(s)
 * by evaluating their boolean stack (`boolOp`: union / subtract / intersect / exclude).
 * Exact segment-splitting + boundary-walk handles overlaps, collinear edges, holes,
 * and nested shapes without external dependencies.
 */
export function mergeShapeItemsToPaths(items: ShapeItem[]): ShapePathItem[] {
  const closedItems = items.filter((it) =>
    it.kind === "path" ? it.closed && it.anchors.length >= 2 : true
  );
  if (closedItems.length < 2) return [];

  const hasCurves = closedItems.some(shapeItemHasCurves);
  const flatTol = hasCurves ? 0.25 : 0.5;
  const polys: Array<{ pts: ShapeVec2[]; boolOp: ShapeBoolOp }> = [];
  for (const item of closedItems) {
    const flat = flattenShapeItem(item, flatTol);
    const cleaned = cleanClosedPolygon(flat.points);
    if (flat.closed && cleaned.length >= 3) {
      polys.push({ pts: cleaned, boolOp: item.boolOp });
    }
  }
  if (polys.length < 2) return [];

  const evalCombined = (x: number, y: number): boolean => {
    let inside = false;
    for (let i = 0; i < polys.length; i++) {
      const hit = pointInPolygonEvenOdd(x, y, polys[i].pts);
      if (i === 0) {
        inside = hit;
      } else {
        switch (polys[i].boolOp) {
          case "union":
            inside = inside || hit;
            break;
          case "subtract":
            inside = inside && !hit;
            break;
          case "intersect":
            inside = inside && hit;
            break;
          case "exclude":
            inside = inside !== hit;
            break;
        }
      }
    }
    return inside;
  };

  interface RawEdge {
    a: ShapeVec2;
    b: ShapeVec2;
    polyIndex: number;
    splits: number[];
  }
  const edges: RawEdge[] = [];
  for (let pIdx = 0; pIdx < polys.length; pIdx++) {
    const pts = polys[pIdx].pts;
    for (let i = 0; i < pts.length; i++) {
      edges.push({
        a: pts[i],
        b: pts[(i + 1) % pts.length],
        polyIndex: pIdx,
        splits: [0, 1],
      });
    }
  }

  // Pairwise segment intersection (including collinear overlaps).
  const addSplit = (arr: number[], t: number) => {
    if (t <= 1e-7 || t >= 1 - 1e-7) return;
    for (const existing of arr) {
      if (Math.abs(existing - t) <= 1e-6) return;
    }
    arr.push(t);
  };

  for (let i = 0; i < edges.length; i++) {
    const e1 = edges[i];
    const d1x = e1.b.x - e1.a.x;
    const d1y = e1.b.y - e1.a.y;
    const len1Sq = d1x * d1x + d1y * d1y;
    if (len1Sq <= 1e-12) continue;

    for (let j = i + 1; j < edges.length; j++) {
      const e2 = edges[j];
      if (e1.polyIndex === e2.polyIndex) continue;
      const d2x = e2.b.x - e2.a.x;
      const d2y = e2.b.y - e2.a.y;
      const len2Sq = d2x * d2x + d2y * d2y;
      if (len2Sq <= 1e-12) continue;

      const cross = d1x * d2y - d1y * d2x;
      const acx = e2.a.x - e1.a.x;
      const acy = e2.a.y - e1.a.y;

      if (Math.abs(cross) > 1e-9) {
        const t = (acx * d2y - acy * d2x) / cross;
        const u = (acx * d1y - acy * d1x) / cross;
        if (t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
          addSplit(e1.splits, t);
          addSplit(e2.splits, u);
        }
      } else {
        // Collinear overlap check
        const area = Math.abs(acx * d1y - acy * d1x);
        if (area <= 1e-6 * Math.sqrt(len1Sq)) {
          addSplit(e1.splits, (acx * d1x + acy * d1y) / len1Sq);
          addSplit(
            e1.splits,
            ((e2.b.x - e1.a.x) * d1x + (e2.b.y - e1.a.y) * d1y) / len1Sq
          );
          addSplit(e2.splits, (-acx * d2x - acy * d2y) / len2Sq);
          addSplit(
            e2.splits,
            ((e1.b.x - e2.a.x) * d2x + (e1.b.y - e2.a.y) * d2y) / len2Sq
          );
        }
      }
    }
  }

  // Build deduplicated atomic boundary segments oriented with interior on the left.
  interface DirEdge {
    a: ShapeVec2;
    b: ShapeVec2;
    ak: string;
    bk: string;
    used: boolean;
  }
  const seenUndirected = new Set<string>();
  const boundary: DirEdge[] = [];

  for (const e of edges) {
    e.splits.sort((x, y) => x - y);
    for (let k = 0; k < e.splits.length - 1; k++) {
      const t0 = e.splits[k];
      const t1 = e.splits[k + 1];
      if (t1 - t0 <= 1e-7) continue;
      const p: ShapeVec2 = {
        x: e.a.x + (e.b.x - e.a.x) * t0,
        y: e.a.y + (e.b.y - e.a.y) * t0,
      };
      const q: ShapeVec2 = {
        x: e.a.x + (e.b.x - e.a.x) * t1,
        y: e.a.y + (e.b.y - e.a.y) * t1,
      };
      const pk = quantizePointKey(p);
      const qk = quantizePointKey(q);
      if (pk === qk) continue;
      const undirKey = pk < qk ? `${pk}|${qk}` : `${qk}|${pk}`;
      if (seenUndirected.has(undirKey)) continue;
      seenUndirected.add(undirKey);

      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-6) continue;
      const mx = (p.x + q.x) * 0.5;
      const my = (p.y + q.y) * 0.5;
      const nx = -dy / len;
      const ny = dx / len;
      const eps = Math.min(1e-3, len * 0.25);

      const inLeft = evalCombined(mx + nx * eps, my + ny * eps);
      const inRight = evalCombined(mx - nx * eps, my - ny * eps);
      if (inLeft === inRight) continue;

      if (inLeft) {
        boundary.push({ a: p, b: q, ak: pk, bk: qk, used: false });
      } else {
        boundary.push({ a: q, b: p, ak: qk, bk: pk, used: false });
      }
    }
  }

  // Stitch directed boundary edges into closed loops.
  const outgoing = new Map<string, DirEdge[]>();
  for (const e of boundary) {
    let arr = outgoing.get(e.ak);
    if (!arr) {
      arr = [];
      outgoing.set(e.ak, arr);
    }
    arr.push(e);
  }

  const loops: ShapeVec2[][] = [];
  for (const startEdge of boundary) {
    if (startEdge.used) continue;
    startEdge.used = true;
    const pts: ShapeVec2[] = [startEdge.a];
    let cur = startEdge;
    let guard = 0;

    while (guard++ <= boundary.length + 2) {
      if (cur.bk === startEdge.ak) break;
      pts.push(cur.b);
      const candidates = (outgoing.get(cur.bk) ?? []).filter((c) => !c.used);
      if (candidates.length === 0) break;

      let chosen = candidates[0];
      if (candidates.length > 1) {
        // Choose sharpest left turn so touching corners never cross into figure-8s.
        const inAngle = Math.atan2(cur.b.y - cur.a.y, cur.b.x - cur.a.x);
        let bestTurn = Infinity;
        for (const c of candidates) {
          const outAngle = Math.atan2(c.b.y - c.a.y, c.b.x - c.a.x);
          let turn = outAngle - inAngle;
          while (turn <= -Math.PI) turn += Math.PI * 2;
          while (turn > Math.PI) turn -= Math.PI * 2;
          if (turn < bestTurn) {
            bestTurn = turn;
            chosen = c;
          }
        }
      }
      chosen.used = true;
      cur = chosen;
    }

    const simplified = simplifyClosedLoop(pts, hasCurves ? 0.3 : 0.01);
    if (simplified.length >= 3) {
      loops.push(simplified);
    }
  }

  const signedArea = (pts: ShapeVec2[]): number => {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      sum += a.x * b.y - b.x * a.y;
    }
    return sum * 0.5;
  };

  // Place outer contours (positive signed area) before holes (negative signed area)
  // so hole loops subtract cleanly from their enclosing outer contour.
  const ranked = loops
    .map((pts) => ({ pts, area: signedArea(pts) }))
    .sort((a, b) => b.area - a.area);

  const baseOp = closedItems[0].boolOp;
  return ranked.map((entry, idx) => ({
    id: nextShapeItemId("path"),
    name: ranked.length > 1 ? `Merged Path ${idx + 1}` : "Merged Shape",
    kind: "path",
    visible: true,
    boolOp: entry.area < 0 ? "subtract" : idx === 0 ? baseOp : "union",
    closed: true,
    anchors: entry.pts.map((p) => ({
      x: p.x,
      y: p.y,
      inHandle: null,
      outHandle: null,
    })),
  }));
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
