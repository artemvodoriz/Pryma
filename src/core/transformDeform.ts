import type { ShapeVec2, SmartCornerQuad, WarpMeshData, WarpMeshNode } from "./types";

export type HomographyMatrix = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

export type WarpHandleKey = "inX" | "outX" | "inY" | "outY";

/**
 * Returns a fresh identity quad `[0..1] x [0..1]`.
 */
export function createIdentityQuad(): SmartCornerQuad {
  return {
    nw: { x: 0, y: 0 },
    ne: { x: 1, y: 0 },
    se: { x: 1, y: 1 },
    sw: { x: 0, y: 1 },
  };
}

export function cloneSmartCornerQuad(
  quad: SmartCornerQuad | undefined
): SmartCornerQuad | undefined {
  if (!quad) return undefined;
  return {
    nw: { x: quad.nw.x, y: quad.nw.y },
    ne: { x: quad.ne.x, y: quad.ne.y },
    se: { x: quad.se.x, y: quad.se.y },
    sw: { x: quad.sw.x, y: quad.sw.y },
  };
}

export function isIdentityQuad(
  quad: SmartCornerQuad | undefined,
  eps = 1e-4
): boolean {
  if (!quad) return true;
  return (
    Math.abs(quad.nw.x) <= eps &&
    Math.abs(quad.nw.y) <= eps &&
    Math.abs(quad.ne.x - 1) <= eps &&
    Math.abs(quad.ne.y) <= eps &&
    Math.abs(quad.se.x - 1) <= eps &&
    Math.abs(quad.se.y - 1) <= eps &&
    Math.abs(quad.sw.x) <= eps &&
    Math.abs(quad.sw.y - 1) <= eps
  );
}

export function normalizeSmartCornerQuad(raw: unknown): SmartCornerQuad | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const readPt = (v: unknown): ShapeVec2 | null => {
    if (!v || typeof v !== "object") return null;
    const p = v as Record<string, unknown>;
    if (
      typeof p.x !== "number" ||
      !Number.isFinite(p.x) ||
      typeof p.y !== "number" ||
      !Number.isFinite(p.y)
    ) {
      return null;
    }
    return { x: p.x, y: p.y };
  };
  const nw = readPt(o.nw);
  const ne = readPt(o.ne);
  const se = readPt(o.se);
  const sw = readPt(o.sw);
  if (!nw || !ne || !se || !sw) return undefined;
  const quad: SmartCornerQuad = { nw, ne, se, sw };
  if (isIdentityQuad(quad)) return undefined;
  if (!isQuadStrictlyConvex(quad)) return undefined;
  return quad;
}

export function quadsEqual(
  a: SmartCornerQuad | undefined,
  b: SmartCornerQuad | undefined,
  eps = 1e-6
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.nw.x - b.nw.x) <= eps &&
    Math.abs(a.nw.y - b.nw.y) <= eps &&
    Math.abs(a.ne.x - b.ne.x) <= eps &&
    Math.abs(a.ne.y - b.ne.y) <= eps &&
    Math.abs(a.se.x - b.se.x) <= eps &&
    Math.abs(a.se.y - b.se.y) <= eps &&
    Math.abs(a.sw.x - b.sw.x) <= eps &&
    Math.abs(a.sw.y - b.sw.y) <= eps
  );
}

/**
 * Checks that a quadrilateral is non-degenerate and strictly convex
 * (accepting both clockwise and counter-clockwise winding for flipped layers).
 */
export function isQuadStrictlyConvex(quad: SmartCornerQuad, eps = 1e-6): boolean {
  const pts = [quad.nw, quad.ne, quad.se, quad.sw];
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) & 3];
    const p2 = pts[(i + 2) & 3];
    const cross = (p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x);
    if (Math.abs(cross) <= eps) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/**
 * Closed-form unit-square `[0..1] x [0..1]` -> quadrilateral homography (Heckbert's formulation).
 * Returns `null` if the destination quad is degenerate or singular.
 */
export function solveUnitSquareHomography(
  quad: SmartCornerQuad
): HomographyMatrix | null {
  const x0 = quad.nw.x;
  const y0 = quad.nw.y;
  const x1 = quad.ne.x;
  const y1 = quad.ne.y;
  const x2 = quad.se.x;
  const y2 = quad.se.y;
  const x3 = quad.sw.x;
  const y3 = quad.sw.y;

  const dx1 = x1 - x2;
  const dy1 = y1 - y2;
  const dx2 = x3 - x2;
  const dy2 = y3 - y2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy3 = y0 - y1 + y2 - y3;

  let g = 0;
  let h = 0;
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    const det = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(det) < 1e-9) return null;
    g = (dx3 * dy2 - dx2 * dy3) / det;
    h = (dx1 * dy3 - dx3 * dy1) / det;
  }

  const a = x1 - x0 + g * x1;
  const b = x3 - x0 + h * x3;
  const c = x0;
  const d = y1 - y0 + g * y1;
  const e = y3 - y0 + h * y3;
  const f = y0;

  const mat: HomographyMatrix = [a, b, c, d, e, f, g, h, 1];
  const detH =
    a * (e * 1 - f * h) -
    b * (d * 1 - f * g) +
    c * (d * h - e * g);
  if (!Number.isFinite(detH) || Math.abs(detH) < 1e-9) return null;
  return mat;
}

/**
 * Returns the adjugate-based inverse of a 3x3 homography matrix
 * (scale-invariant in homogeneous coordinates).
 */
export function invertHomography(m: HomographyMatrix): HomographyMatrix | null {
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = m;
  const c00 = m11 * m22 - m12 * m21;
  const c01 = m02 * m21 - m01 * m22;
  const c02 = m01 * m12 - m02 * m11;
  const c10 = m12 * m20 - m10 * m22;
  const c11 = m00 * m22 - m02 * m20;
  const c12 = m02 * m10 - m00 * m12;
  const c20 = m10 * m21 - m11 * m20;
  const c21 = m01 * m20 - m00 * m21;
  const c22 = m00 * m11 - m01 * m10;
  const det = m00 * c00 + m01 * c10 + m02 * c20;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [c00, c01, c02, c10, c11, c12, c20, c21, c22];
}

export function applyHomography(
  m: HomographyMatrix,
  x: number,
  y: number,
  out: ShapeVec2 = { x: 0, y: 0 }
): ShapeVec2 | null {
  const w = m[6] * x + m[7] * y + m[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-9) return null;
  out.x = (m[0] * x + m[1] * y + m[2]) / w;
  out.y = (m[3] * x + m[4] * y + m[5]) / w;
  return out;
}

export function mapQuadPoint(
  quad: SmartCornerQuad,
  u: number,
  v: number,
  hMat?: HomographyMatrix | null
): ShapeVec2 {
  const mat = hMat === undefined ? solveUnitSquareHomography(quad) : hMat;
  if (!mat) {
    // Fallback bilinear blend if quad is nearly degenerate
    const topX = quad.nw.x + (quad.ne.x - quad.nw.x) * u;
    const topY = quad.nw.y + (quad.ne.y - quad.nw.y) * u;
    const botX = quad.sw.x + (quad.se.x - quad.sw.x) * u;
    const botY = quad.sw.y + (quad.se.y - quad.sw.y) * u;
    return { x: topX + (botX - topX) * v, y: topY + (botY - topY) * v };
  }
  const p = applyHomography(mat, u, v);
  return p ?? { x: u, y: v };
}

export function transformQuadPoints(
  quad: SmartCornerQuad,
  mapPoint: (p: ShapeVec2) => ShapeVec2
): SmartCornerQuad {
  return {
    nw: mapPoint(quad.nw),
    ne: mapPoint(quad.ne),
    se: mapPoint(quad.se),
    sw: mapPoint(quad.sw),
  };
}

// ============================================================================
// Bicubic Bezier Warp Mesh (Coons-Hermite tensor-product patches)
// ============================================================================

export function cloneWarpMeshNode(node: WarpMeshNode): WarpMeshNode {
  const out: WarpMeshNode = { x: node.x, y: node.y };
  if (node.inX) out.inX = { x: node.inX.x, y: node.inX.y };
  if (node.outX) out.outX = { x: node.outX.x, y: node.outX.y };
  if (node.inY) out.inY = { x: node.inY.x, y: node.inY.y };
  if (node.outY) out.outY = { x: node.outY.x, y: node.outY.y };
  if (node.smoothX !== undefined) out.smoothX = node.smoothX;
  if (node.smoothY !== undefined) out.smoothY = node.smoothY;
  return out;
}

export function cloneWarpMesh(
  mesh: WarpMeshData | undefined
): WarpMeshData | undefined {
  if (!mesh) return undefined;
  return {
    cols: mesh.cols,
    rows: mesh.rows,
    nodes: mesh.nodes.map(cloneWarpMeshNode),
  };
}

export function warpMeshesEqual(
  a: WarpMeshData | undefined,
  b: WarpMeshData | undefined,
  eps = 1e-6
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.cols !== b.cols || a.rows !== b.rows) return false;
  if (a.nodes.length !== b.nodes.length) return false;
  const ptEq = (p?: ShapeVec2, q?: ShapeVec2): boolean => {
    if (!p && !q) return true;
    if (!p || !q) return false;
    return Math.abs(p.x - q.x) <= eps && Math.abs(p.y - q.y) <= eps;
  };
  for (let i = 0; i < a.nodes.length; i++) {
    const na = a.nodes[i];
    const nb = b.nodes[i];
    if (
      Math.abs(na.x - nb.x) > eps ||
      Math.abs(na.y - nb.y) > eps ||
      !ptEq(na.inX, nb.inX) ||
      !ptEq(na.outX, nb.outX) ||
      !ptEq(na.inY, nb.inY) ||
      !ptEq(na.outY, nb.outY) ||
      Boolean(na.smoothX) !== Boolean(nb.smoothX) ||
      Boolean(na.smoothY) !== Boolean(nb.smoothY)
    ) {
      return false;
    }
  }
  return true;
}

export function isIdentityWarpMesh(
  mesh: WarpMeshData | undefined,
  eps = 1e-4
): boolean {
  if (!mesh) return true;
  const { cols, rows, nodes } = mesh;
  if (cols < 1 || rows < 1 || nodes.length !== (cols + 1) * (rows + 1)) {
    return true;
  }
  const hx = 1 / (3 * cols);
  const hy = 1 / (3 * rows);
  for (let r = 0; r <= rows; r++) {
    const ey = r / rows;
    for (let c = 0; c <= cols; c++) {
      const ex = c / cols;
      const n = nodes[r * (cols + 1) + c];
      if (Math.abs(n.x - ex) > eps || Math.abs(n.y - ey) > eps) return false;
      if (c > 0 && n.inX && (Math.abs(n.inX.x + hx) > eps || Math.abs(n.inX.y) > eps)) return false;
      if (c < cols && n.outX && (Math.abs(n.outX.x - hx) > eps || Math.abs(n.outX.y) > eps)) return false;
      if (r > 0 && n.inY && (Math.abs(n.inY.x) > eps || Math.abs(n.inY.y + hy) > eps)) return false;
      if (r < rows && n.outY && (Math.abs(n.outY.x) > eps || Math.abs(n.outY.y - hy) > eps)) return false;
    }
  }
  return true;
}

export function normalizeWarpMeshData(raw: unknown): WarpMeshData | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const cols =
    typeof o.cols === "number" && Number.isFinite(o.cols)
      ? Math.max(1, Math.min(8, Math.round(o.cols)))
      : 0;
  const rows =
    typeof o.rows === "number" && Number.isFinite(o.rows)
      ? Math.max(1, Math.min(8, Math.round(o.rows)))
      : 0;
  if (cols < 1 || rows < 1 || !Array.isArray(o.nodes)) return undefined;
  if (o.nodes.length !== (cols + 1) * (rows + 1)) return undefined;

  const readOptVec = (v: unknown): ShapeVec2 | undefined => {
    if (!v || typeof v !== "object") return undefined;
    const p = v as Record<string, unknown>;
    if (
      typeof p.x !== "number" ||
      !Number.isFinite(p.x) ||
      typeof p.y !== "number" ||
      !Number.isFinite(p.y)
    ) {
      return undefined;
    }
    return { x: p.x, y: p.y };
  };

  const nodes: WarpMeshNode[] = [];
  for (const item of o.nodes) {
    if (!item || typeof item !== "object") return undefined;
    const n = item as Record<string, unknown>;
    if (
      typeof n.x !== "number" ||
      !Number.isFinite(n.x) ||
      typeof n.y !== "number" ||
      !Number.isFinite(n.y)
    ) {
      return undefined;
    }
    const node: WarpMeshNode = { x: n.x, y: n.y };
    const inX = readOptVec(n.inX);
    const outX = readOptVec(n.outX);
    const inY = readOptVec(n.inY);
    const outY = readOptVec(n.outY);
    if (inX) node.inX = inX;
    if (outX) node.outX = outX;
    if (inY) node.inY = inY;
    if (outY) node.outY = outY;
    if (n.smoothX !== undefined) node.smoothX = Boolean(n.smoothX);
    if (n.smoothY !== undefined) node.smoothY = Boolean(n.smoothY);
    nodes.push(node);
  }
  const mesh: WarpMeshData = { cols, rows, nodes };
  return isIdentityWarpMesh(mesh) ? undefined : mesh;
}

/**
 * Builds a flat identity `cols x rows` Bezier warp mesh in normalized `[0..1] x [0..1]` space.
 */
export function createDefaultWarpMesh(cols = 1, rows = 1): WarpMeshData {
  const cCount = Math.max(1, Math.min(8, Math.round(cols)));
  const rCount = Math.max(1, Math.min(8, Math.round(rows)));
  const hx = 1 / (3 * cCount);
  const hy = 1 / (3 * rCount);
  const nodes: WarpMeshNode[] = [];

  for (let r = 0; r <= rCount; r++) {
    const y = r / rCount;
    for (let c = 0; c <= cCount; c++) {
      const x = c / cCount;
      const node: WarpMeshNode = { x, y, smoothX: true, smoothY: true };
      if (c > 0) node.inX = { x: -hx, y: 0 };
      if (c < cCount) node.outX = { x: hx, y: 0 };
      if (r > 0) node.inY = { x: 0, y: -hy };
      if (r < rCount) node.outY = { x: 0, y: hy };
      nodes.push(node);
    }
  }
  return { cols: cCount, rows: rCount, nodes };
}

/**
 * Converts a quad (from affine or distort mode) into a `cols x rows` Bezier warp mesh,
 * placing tangent handles evenly along the projective edges.
 */
export function quadToWarpMesh(
  quad: SmartCornerQuad,
  cols = 1,
  rows = 1
): WarpMeshData {
  const cCount = Math.max(1, Math.min(8, Math.round(cols)));
  const rCount = Math.max(1, Math.min(8, Math.round(rows)));
  const hMat = solveUnitSquareHomography(quad);
  const du = 1 / cCount;
  const dv = 1 / rCount;
  const nodes: WarpMeshNode[] = [];

  for (let r = 0; r <= rCount; r++) {
    const v = r / rCount;
    for (let c = 0; c <= cCount; c++) {
      const u = c / cCount;
      const p = mapQuadPoint(quad, u, v, hMat);
      const node: WarpMeshNode = { x: p.x, y: p.y, smoothX: true, smoothY: true };
      if (c > 0) {
        const q = mapQuadPoint(quad, u - du / 3, v, hMat);
        node.inX = { x: q.x - p.x, y: q.y - p.y };
      }
      if (c < cCount) {
        const q = mapQuadPoint(quad, u + du / 3, v, hMat);
        node.outX = { x: q.x - p.x, y: q.y - p.y };
      }
      if (r > 0) {
        const q = mapQuadPoint(quad, u, v - dv / 3, hMat);
        node.inY = { x: q.x - p.x, y: q.y - p.y };
      }
      if (r < rCount) {
        const q = mapQuadPoint(quad, u, v + dv / 3, hMat);
        node.outY = { x: q.x - p.x, y: q.y - p.y };
      }
      nodes.push(node);
    }
  }
  return { cols: cCount, rows: rCount, nodes };
}

/**
 * Computes the 16 control points (row-major 4x4) of patch `(ci, ri)` using
 * Coons-Hermite interior points derived from the boundary Bezier curves.
 */
export function getWarpPatchControlPoints(
  mesh: WarpMeshData,
  ci: number,
  ri: number,
  out?: Float64Array
): Float64Array {
  const cp = out ?? new Float64Array(32);
  const stride = mesh.cols + 1;
  const n00 = mesh.nodes[ri * stride + ci];
  const n10 = mesh.nodes[ri * stride + ci + 1];
  const n01 = mesh.nodes[(ri + 1) * stride + ci];
  const n11 = mesh.nodes[(ri + 1) * stride + ci + 1];

  const p00x = n00.x;
  const p00y = n00.y;
  const p30x = n10.x;
  const p30y = n10.y;
  const p03x = n01.x;
  const p03y = n01.y;
  const p33x = n11.x;
  const p33y = n11.y;

  const p10x = n00.x + (n00.outX ? n00.outX.x : (p30x - p00x) / 3);
  const p10y = n00.y + (n00.outX ? n00.outX.y : (p30y - p00y) / 3);
  const p20x = n10.x + (n10.inX ? n10.inX.x : (p00x - p30x) / 3);
  const p20y = n10.y + (n10.inX ? n10.inX.y : (p00y - p30y) / 3);

  const p13x = n01.x + (n01.outX ? n01.outX.x : (p33x - p03x) / 3);
  const p13y = n01.y + (n01.outX ? n01.outX.y : (p33y - p03y) / 3);
  const p23x = n11.x + (n11.inX ? n11.inX.x : (p03x - p33x) / 3);
  const p23y = n11.y + (n11.inX ? n11.inX.y : (p03y - p33y) / 3);

  const p01x = n00.x + (n00.outY ? n00.outY.x : (p03x - p00x) / 3);
  const p01y = n00.y + (n00.outY ? n00.outY.y : (p03y - p00y) / 3);
  const p02x = n01.x + (n01.inY ? n01.inY.x : (p00x - p03x) / 3);
  const p02y = n01.y + (n01.inY ? n01.inY.y : (p00y - p03y) / 3);

  const p31x = n10.x + (n10.outY ? n10.outY.x : (p33x - p30x) / 3);
  const p31y = n10.y + (n10.outY ? n10.outY.y : (p33y - p30y) / 3);
  const p32x = n11.x + (n11.inY ? n11.inY.x : (p30x - p33x) / 3);
  const p32y = n11.y + (n11.inY ? n11.inY.y : (p30y - p33y) / 3);

  // Coons-Hermite interior points keep the patch affine-exact and C0 seamless
  const p11x = p10x + p01x - p00x;
  const p11y = p10y + p01y - p00y;
  const p21x = p20x + p31x - p30x;
  const p21y = p20y + p31y - p30y;
  const p12x = p13x + p02x - p03x;
  const p12y = p13y + p02y - p03y;
  const p22x = p23x + p32x - p33x;
  const p22y = p23y + p32y - p33y;

  // Row 0
  cp[0] = p00x; cp[1] = p00y;
  cp[2] = p10x; cp[3] = p10y;
  cp[4] = p20x; cp[5] = p20y;
  cp[6] = p30x; cp[7] = p30y;
  // Row 1
  cp[8] = p01x; cp[9] = p01y;
  cp[10] = p11x; cp[11] = p11y;
  cp[12] = p21x; cp[13] = p21y;
  cp[14] = p31x; cp[15] = p31y;
  // Row 2
  cp[16] = p02x; cp[17] = p02y;
  cp[18] = p12x; cp[19] = p12y;
  cp[20] = p22x; cp[21] = p22y;
  cp[22] = p32x; cp[23] = p32y;
  // Row 3
  cp[24] = p03x; cp[25] = p03y;
  cp[26] = p13x; cp[27] = p13y;
  cp[28] = p23x; cp[29] = p23y;
  cp[30] = p33x; cp[31] = p33y;

  return cp;
}

const SCRATCH_PATCH = new Float64Array(32);

export function evalWarpPatch(
  cp: Float64Array,
  s: number,
  t: number,
  out: ShapeVec2
): void {
  const is = 1 - s;
  const it = 1 - t;
  const bs0 = is * is * is;
  const bs1 = 3 * s * is * is;
  const bs2 = 3 * s * s * is;
  const bs3 = s * s * s;

  const bt0 = it * it * it;
  const bt1 = 3 * t * it * it;
  const bt2 = 3 * t * t * it;
  const bt3 = t * t * t;

  let x = 0;
  let y = 0;
  for (let r = 0; r < 4; r++) {
    const bt = r === 0 ? bt0 : r === 1 ? bt1 : r === 2 ? bt2 : bt3;
    const off = r * 8;
    x += bt * (bs0 * cp[off] + bs1 * cp[off + 2] + bs2 * cp[off + 4] + bs3 * cp[off + 6]);
    y += bt * (bs0 * cp[off + 1] + bs1 * cp[off + 3] + bs2 * cp[off + 5] + bs3 * cp[off + 7]);
  }
  out.x = x;
  out.y = y;
}

export interface WarpEvalJacobian {
  x: number;
  y: number;
  dxds: number;
  dyds: number;
  dxdt: number;
  dydt: number;
}

export function evalWarpPatchWithJacobian(
  cp: Float64Array,
  s: number,
  t: number,
  out: WarpEvalJacobian
): void {
  const is = 1 - s;
  const it = 1 - t;
  const bs0 = is * is * is;
  const bs1 = 3 * s * is * is;
  const bs2 = 3 * s * s * is;
  const bs3 = s * s * s;

  const dbs0 = -3 * is * is;
  const dbs1 = 3 * is * is - 6 * s * is;
  const dbs2 = 6 * s * is - 3 * s * s;
  const dbs3 = 3 * s * s;

  const bt0 = it * it * it;
  const bt1 = 3 * t * it * it;
  const bt2 = 3 * t * t * it;
  const bt3 = t * t * t;

  const dbt0 = -3 * it * it;
  const dbt1 = 3 * it * it - 6 * t * it;
  const dbt2 = 6 * t * it - 3 * t * t;
  const dbt3 = 3 * t * t;

  let x = 0;
  let y = 0;
  let dxds = 0;
  let dyds = 0;
  let dxdt = 0;
  let dydt = 0;

  for (let r = 0; r < 4; r++) {
    const bt = r === 0 ? bt0 : r === 1 ? bt1 : r === 2 ? bt2 : bt3;
    const dbt = r === 0 ? dbt0 : r === 1 ? dbt1 : r === 2 ? dbt2 : dbt3;
    const off = r * 8;
    const rx = bs0 * cp[off] + bs1 * cp[off + 2] + bs2 * cp[off + 4] + bs3 * cp[off + 6];
    const ry = bs0 * cp[off + 1] + bs1 * cp[off + 3] + bs2 * cp[off + 5] + bs3 * cp[off + 7];
    const drx = dbs0 * cp[off] + dbs1 * cp[off + 2] + dbs2 * cp[off + 4] + dbs3 * cp[off + 6];
    const dry = dbs0 * cp[off + 1] + dbs1 * cp[off + 3] + dbs2 * cp[off + 5] + dbs3 * cp[off + 7];

    x += bt * rx;
    y += bt * ry;
    dxds += bt * drx;
    dyds += bt * dry;
    dxdt += dbt * rx;
    dydt += dbt * ry;
  }

  out.x = x;
  out.y = y;
  out.dxds = dxds;
  out.dyds = dyds;
  out.dxdt = dxdt;
  out.dydt = dydt;
}

/**
 * Evaluates a `WarpMeshData` at global normalized coordinates `(u, v)`.
 * Clamps cell selection to `[0..cols-1] x [0..rows-1]` so small extrapolations stay smooth.
 */
export function evalWarpMesh(
  mesh: WarpMeshData,
  u: number,
  v: number,
  out: ShapeVec2 = { x: 0, y: 0 }
): ShapeVec2 {
  const gu = u * mesh.cols;
  const gv = v * mesh.rows;
  const ci = Math.max(0, Math.min(mesh.cols - 1, Math.floor(gu)));
  const ri = Math.max(0, Math.min(mesh.rows - 1, Math.floor(gv)));
  const s = gu - ci;
  const t = gv - ri;
  getWarpPatchControlPoints(mesh, ci, ri, SCRATCH_PATCH);
  evalWarpPatch(SCRATCH_PATCH, s, t, out);
  return out;
}

/**
 * Evaluates a `WarpMeshData` along with exact partial derivatives `(∂F/∂u, ∂F/∂v)`.
 */
export function evalWarpMeshWithJacobian(
  mesh: WarpMeshData,
  u: number,
  v: number,
  out: WarpEvalJacobian
): void {
  const gu = u * mesh.cols;
  const gv = v * mesh.rows;
  const ci = Math.max(0, Math.min(mesh.cols - 1, Math.floor(gu)));
  const ri = Math.max(0, Math.min(mesh.rows - 1, Math.floor(gv)));
  const s = gu - ci;
  const t = gv - ri;
  getWarpPatchControlPoints(mesh, ci, ri, SCRATCH_PATCH);
  evalWarpPatchWithJacobian(SCRATCH_PATCH, s, t, out);
  out.dxds *= mesh.cols;
  out.dyds *= mesh.cols;
  out.dxdt *= mesh.rows;
  out.dydt *= mesh.rows;
}

/**
 * Transforms every node and handle vector in a `WarpMeshData` using a point mapper
 * (for converting local `[0..1]` meshes into world space and back).
 */
export function transformWarpMeshPoints(
  mesh: WarpMeshData,
  mapPoint: (p: ShapeVec2) => ShapeVec2
): WarpMeshData {
  const nodes: WarpMeshNode[] = mesh.nodes.map((n) => {
    const p = mapPoint({ x: n.x, y: n.y });
    const out: WarpMeshNode = { x: p.x, y: p.y };
    if (n.inX) {
      const q = mapPoint({ x: n.x + n.inX.x, y: n.y + n.inX.y });
      out.inX = { x: q.x - p.x, y: q.y - p.y };
    }
    if (n.outX) {
      const q = mapPoint({ x: n.x + n.outX.x, y: n.y + n.outX.y });
      out.outX = { x: q.x - p.x, y: q.y - p.y };
    }
    if (n.inY) {
      const q = mapPoint({ x: n.x + n.inY.x, y: n.y + n.inY.y });
      out.inY = { x: q.x - p.x, y: q.y - p.y };
    }
    if (n.outY) {
      const q = mapPoint({ x: n.x + n.outY.x, y: n.y + n.outY.y });
      out.outY = { x: q.x - p.x, y: q.y - p.y };
    }
    if (n.smoothX !== undefined) out.smoothX = n.smoothX;
    if (n.smoothY !== undefined) out.smoothY = n.smoothY;
    return out;
  });
  return { cols: mesh.cols, rows: mesh.rows, nodes };
}

/**
 * Resamples an existing `WarpMeshData` onto a new `nextCols x nextRows` grid
 * while preserving the current surface shape and tangents.
 */
export function subdivideWarpMesh(
  mesh: WarpMeshData,
  nextCols: number,
  nextRows: number
): WarpMeshData {
  const cCount = Math.max(1, Math.min(8, Math.round(nextCols)));
  const rCount = Math.max(1, Math.min(8, Math.round(nextRows)));
  if (cCount === mesh.cols && rCount === mesh.rows) {
    return cloneWarpMesh(mesh)!;
  }

  const j: WarpEvalJacobian = { x: 0, y: 0, dxds: 0, dyds: 0, dxdt: 0, dydt: 0 };
  const scaleX = 1 / (3 * cCount);
  const scaleY = 1 / (3 * rCount);
  const nodes: WarpMeshNode[] = [];

  for (let r = 0; r <= rCount; r++) {
    const v = r / rCount;
    for (let c = 0; c <= cCount; c++) {
      const u = c / cCount;
      evalWarpMeshWithJacobian(mesh, u, v, j);
      const node: WarpMeshNode = {
        x: j.x,
        y: j.y,
        smoothX: true,
        smoothY: true,
      };
      if (c > 0) node.inX = { x: -j.dxds * scaleX, y: -j.dyds * scaleX };
      if (c < cCount) node.outX = { x: j.dxds * scaleX, y: j.dyds * scaleX };
      if (r > 0) node.inY = { x: -j.dxdt * scaleY, y: -j.dydt * scaleY };
      if (r < rCount) node.outY = { x: j.dxdt * scaleY, y: j.dydt * scaleY };
      nodes.push(node);
    }
  }
  return { cols: cCount, rows: rCount, nodes };
}

/**
 * Computes a tight conservative world bounding box of a warp mesh using the
 * Bezier convex hull property over all patch control points.
 */
export function computeWarpMeshBounds(
  mesh: WarpMeshData
): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const cp = new Float64Array(32);

  for (let ri = 0; ri < mesh.rows; ri++) {
    for (let ci = 0; ci < mesh.cols; ci++) {
      getWarpPatchControlPoints(mesh, ci, ri, cp);
      for (let i = 0; i < 32; i += 2) {
        const px = cp[i];
        const py = cp[i + 1];
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Refines an approximate `(u, v)` coordinate against target world point `(wx, wy)`
 * using 2D Newton-Raphson on the exact bicubic Bezier patch equations.
 */
export function refineWarpInverse(
  mesh: WarpMeshData,
  wx: number,
  wy: number,
  uInit: number,
  vInit: number,
  iterations = 4,
  out: ShapeVec2 = { x: 0, y: 0 },
  jacobianScratch?: WarpEvalJacobian
): boolean {
  const j =
    jacobianScratch ?? { x: 0, y: 0, dxds: 0, dyds: 0, dxdt: 0, dydt: 0 };
  let u = uInit;
  let v = vInit;

  for (let iter = 0; iter < iterations; iter++) {
    evalWarpMeshWithJacobian(mesh, u, v, j);
    const ex = wx - j.x;
    const ey = wy - j.y;
    if (ex * ex + ey * ey < 1e-6) {
      out.x = u;
      out.y = v;
      return u >= -1e-3 && u <= 1 + 1e-3 && v >= -1e-3 && v <= 1 + 1e-3;
    }
    const det = j.dxds * j.dydt - j.dxdt * j.dyds;
    if (Math.abs(det) < 1e-7) return false;
    const du = (j.dydt * ex - j.dxdt * ey) / det;
    const dv = (-j.dyds * ex + j.dxds * ey) / det;
    // Clamp step size to stay stable near high curvature
    const stepLen = Math.hypot(du, dv);
    if (stepLen > 0.35) {
      const s = 0.35 / stepLen;
      u += du * s;
      v += dv * s;
    } else {
      u += du;
      v += dv;
    }
    if (u < -0.25 || u > 1.25 || v < -0.25 || v > 1.25) return false;
  }

  evalWarpMeshWithJacobian(mesh, u, v, j);
  const ex = wx - j.x;
  const ey = wy - j.y;
  if (ex * ex + ey * ey > 0.64) return false;
  out.x = u;
  out.y = v;
  return u >= -1e-3 && u <= 1 + 1e-3 && v >= -1e-3 && v <= 1 + 1e-3;
}

/**
 * Computes the opposite tangent handle key along the same axis of a warp node.
 */
export function getOppositeWarpHandle(key: WarpHandleKey): WarpHandleKey {
  if (key === "inX") return "outX";
  if (key === "outX") return "inX";
  if (key === "inY") return "outY";
  return "inY";
}

/**
 * Returns the screen-aligned 45-degree snapped handle vector relative to a node.
 */
export function snapHandleVector45(vec: ShapeVec2): ShapeVec2 {
  const len = Math.hypot(vec.x, vec.y);
  if (len < 1e-6) return vec;
  const angle = Math.atan2(vec.y, vec.x);
  const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
  return { x: Math.cos(snapped) * len, y: Math.sin(snapped) * len };
}

/**
 * Applies a delta to a warp node handle, optionally rotating the opposite handle
 * on the same axis by the same angular delta while preserving its length and cusp angle.
 */
export function moveWarpNodeHandle(
  node: WarpMeshNode,
  key: WarpHandleKey,
  nextVec: ShapeVec2,
  breakLink: boolean
): void {
  const prev = node[key];
  const oppKey = getOppositeWarpHandle(key);
  const smoothFlag = key === "inX" || key === "outX" ? "smoothX" : "smoothY";

  if (breakLink) {
    node[smoothFlag] = false;
    node[key] = { x: nextVec.x, y: nextVec.y };
    return;
  }

  const opp = node[oppKey];
  if (node[smoothFlag] !== false && prev && opp) {
    const prevAng = Math.atan2(prev.y, prev.x);
    const nextAng = Math.atan2(nextVec.y, nextVec.x);
    if (Math.hypot(prev.x, prev.y) > 1e-5 && Math.hypot(nextVec.x, nextVec.y) > 1e-5) {
      const delta = nextAng - prevAng;
      const cos = Math.cos(delta);
      const sin = Math.sin(delta);
      node[oppKey] = {
        x: opp.x * cos - opp.y * sin,
        y: opp.x * sin + opp.y * cos,
      };
    }
  }
  node[key] = { x: nextVec.x, y: nextVec.y };
}

export interface WarpRasterField {
  minX: number;
  minY: number;
  width: number;
  height: number;
  /** Interleaved `(u, v)` coordinates per pixel, `-1` when uncovered. */
  uv: Float32Array;
  /** 1 if pixel `(wx, wy)` is covered by the mesh, 0 otherwise. */
  covered: Uint8Array;
}

/**
 * Scanline-rasterizes a world-space `WarpMeshData` into a dense UV coverage buffer.
 * Each pixel covered by the mesh gets an accurate `(u, v)` coordinate in O(area)
 * without searching; callers can optionally run `refineWarpInverse` on top.
 */
export function rasterizeWarpUvField(
  worldMesh: WarpMeshData,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  subdivisionsPerCell = 10
): WarpRasterField {
  const width = Math.max(0, maxX - minX + 1);
  const height = Math.max(0, maxY - minY + 1);
  const count = width * height;
  const uv = new Float32Array(count * 2);
  const covered = new Uint8Array(count);
  if (width <= 0 || height <= 0) {
    return { minX, minY, width, height, uv, covered };
  }

  const N = Math.max(2, Math.min(24, Math.round(subdivisionsPerCell)));
  const stride = N + 1;
  const gx = new Float64Array(stride * stride);
  const gy = new Float64Array(stride * stride);
  const gu = new Float64Array(stride * stride);
  const gv = new Float64Array(stride * stride);
  const cp = new Float64Array(32);
  const pt: ShapeVec2 = { x: 0, y: 0 };

  const rasterTri = (
    ax: number, ay: number, au: number, av: number,
    bx: number, by: number, bu: number, bv: number,
    cx: number, cy: number, cu: number, cv: number
  ): void => {
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-6) return;
    const invArea = 1 / area;

    const tx0 = Math.max(minX, Math.floor(Math.min(ax, bx, cx)));
    const tx1 = Math.min(maxX, Math.ceil(Math.max(ax, bx, cx)));
    const ty0 = Math.max(minY, Math.floor(Math.min(ay, by, cy)));
    const ty1 = Math.min(maxY, Math.ceil(Math.max(ay, by, cy)));
    if (tx1 < tx0 || ty1 < ty0) return;

    const sign = area > 0 ? 1 : -1;
    const e0dx = (bx - ax) * sign;
    const e0dy = (by - ay) * sign;
    const e1dx = (cx - bx) * sign;
    const e1dy = (cy - by) * sign;
    const e2dx = (ax - cx) * sign;
    const e2dy = (ay - cy) * sign;

    for (let wy = ty0; wy <= ty1; wy++) {
      const py = wy + 0.5;
      const rowOff = (wy - minY) * width;
      for (let wx = tx0; wx <= tx1; wx++) {
        const px = wx + 0.5;
        const w0 = e0dx * (py - ay) - e0dy * (px - ax);
        if (w0 < -1e-4) continue;
        const w1 = e1dx * (py - by) - e1dy * (px - bx);
        if (w1 < -1e-4) continue;
        const w2 = e2dx * (py - cy) - e2dy * (px - cx);
        if (w2 < -1e-4) continue;

        const b0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) * invArea;
        const b1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) * invArea;
        const b2 = 1 - b0 - b1;
        const idx = rowOff + (wx - minX);
        covered[idx] = 1;
        uv[idx * 2] = Math.max(0, Math.min(1, b0 * au + b1 * bu + b2 * cu));
        uv[idx * 2 + 1] = Math.max(0, Math.min(1, b0 * av + b1 * bv + b2 * cv));
      }
    }
  };

  for (let ri = 0; ri < worldMesh.rows; ri++) {
    for (let ci = 0; ci < worldMesh.cols; ci++) {
      getWarpPatchControlPoints(worldMesh, ci, ri, cp);
      for (let iy = 0; iy <= N; iy++) {
        const t = iy / N;
        const v = (ri + t) / worldMesh.rows;
        for (let ix = 0; ix <= N; ix++) {
          const s = ix / N;
          const u = (ci + s) / worldMesh.cols;
          evalWarpPatch(cp, s, t, pt);
          const k = iy * stride + ix;
          gx[k] = pt.x;
          gy[k] = pt.y;
          gu[k] = u;
          gv[k] = v;
        }
      }
      for (let iy = 0; iy < N; iy++) {
        for (let ix = 0; ix < N; ix++) {
          const i00 = iy * stride + ix;
          const i10 = i00 + 1;
          const i01 = i00 + stride;
          const i11 = i01 + 1;
          rasterTri(
            gx[i00], gy[i00], gu[i00], gv[i00],
            gx[i10], gy[i10], gu[i10], gv[i10],
            gx[i11], gy[i11], gu[i11], gv[i11]
          );
          rasterTri(
            gx[i00], gy[i00], gu[i00], gv[i00],
            gx[i11], gy[i11], gu[i11], gv[i11],
            gx[i01], gy[i01], gu[i01], gv[i01]
          );
        }
      }
    }
  }

  return { minX, minY, width, height, uv, covered };
}
