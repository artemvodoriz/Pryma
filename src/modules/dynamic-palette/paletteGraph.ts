import {
  clamp,
  interpolateOklch,
  oklabDistance,
  oklchToRgb,
  packedToHex,
  packRgba,
  rgbToOklab,
  rgbToOklch,
  shortestHueDelta,
  unpackRgba,
  type DocumentNode,
  type DocumentState,
  type LayerNode,
  type OklabColor,
  type OklchColor,
  type PackedColor,
} from "../../core";

export type PaletteScanScope = "composite" | "layer";

export interface VirtualPaletteColor {
  color: PackedColor;
  /** Manual edge connections preserved while the virtual bridge exists. */
  links: PackedColor[];
}

export interface PaletteNode {
  color: PackedColor;
  hex: string;
  rgb: [number, number, number];
  lab: OklabColor;
  lch: OklchColor;
  count: number;
  share: number;
  radius: number;
  kind: "used" | "virtual";
  /** Relative node center coordinates within the floating cluster space. */
  x: number;
  y: number;
  pinned: boolean;
}

export interface PaletteEdge {
  id: string;
  from: PackedColor; // Darker node (or lower order)
  to: PackedColor; // Lighter node (or higher order)
  kind: "auto" | "manual";
  /** Color of the midpoint preview dot shown on hover. */
  midColor: PackedColor;
}

export interface PaletteGraph {
  nodes: PaletteNode[];
  edges: PaletteEdge[];
  totalPixels: number;
  totalUniqueColors: number;
  clustered: boolean;
  /** Virtual colors that were just found on canvas and promoted to real nodes. */
  promotedColors: PackedColor[];
  /** Local bounding box enclosing all nodes with padding. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number; w: number; h: number };
}

export interface ColorScanResult {
  counts: Map<PackedColor, number>;
  totalPixels: number;
  totalUniqueColors: number;
  clustered: boolean;
}

const ALPHA_THRESHOLD = 16;
const MAX_EXACT_COLORS = 64;
const MAX_CLUSTERED_NODES = 36;
const MIN_NODE_RADIUS = 8;
const MAX_NODE_RADIUS = 20;
const VIRTUAL_NODE_RADIUS = 8.5;
const NEUTRAL_CHROMA_LIMIT = 0.032;

const MAX_CANVAS_W = 240;
const MAX_CANVAS_H = 220;
const EDGE_GAP = 10;

function makeOpaque(px: PackedColor): PackedColor {
  return (px | 0xff000000) >>> 0;
}

function findLayerById(nodes: DocumentNode[], id: string | null): LayerNode | null {
  if (!id) return null;
  for (const node of nodes) {
    if (node.id === id) {
      return node.kind === "layer" ? node : null;
    }
    if (node.kind === "folder") {
      const found = findLayerById(node.children, id);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Walks the document node tree and counts opaque pixels across all visible layers
 * regardless of the active timeline frame (so every animation frame contributes).
 */
function countPixelsAcrossAllLayers(
  nodes: DocumentNode[],
  rawCounts: Map<PackedColor, number>
): number {
  let total = 0;
  for (const node of nodes) {
    if (!node.visible) continue;
    if (node.kind === "folder") {
      total += countPixelsAcrossAllLayers(node.children, rawCounts);
    } else if (node.kind === "layer") {
      const pixels = node.pixels;
      for (let i = 0; i < pixels.length; i++) {
        const px = pixels[i];
        if ((px >>> 24) < ALPHA_THRESHOLD) continue;
        const opaque = makeOpaque(px);
        total++;
        rawCounts.set(opaque, (rawCounts.get(opaque) ?? 0) + 1);
      }
    }
  }
  return total;
}

/**
 * Counts opaque pixel frequencies from either the active layer or all visible
 * layers across all timeline frames.
 * When unique colors exceed MAX_EXACT_COLORS, merges perceptually close colors
 * in OKLab so airbrush strokes and photos remain readable and fast.
 */
export function extractColorFrequencies(
  state: DocumentState,
  scope: PaletteScanScope,
  _scratch?: Uint32Array
): ColorScanResult {
  const rawCounts = new Map<PackedColor, number>();
  let totalPixels = 0;

  if (scope === "layer") {
    const activeLayer = findLayerById(state.nodes, state.activeNodeId);
    if (!activeLayer || !activeLayer.visible) {
      return { counts: new Map(), totalPixels: 0, totalUniqueColors: 0, clustered: false };
    }
    const pixels = activeLayer.pixels;
    for (let i = 0; i < pixels.length; i++) {
      const px = pixels[i];
      if ((px >>> 24) < ALPHA_THRESHOLD) continue;
      const opaque = makeOpaque(px);
      totalPixels++;
      rawCounts.set(opaque, (rawCounts.get(opaque) ?? 0) + 1);
    }
  } else {
    // Ignore timeline visibility so every color from every frame stays in the palette.
    totalPixels = countPixelsAcrossAllLayers(state.nodes, rawCounts);
  }

  const totalUniqueColors = rawCounts.size;
  if (totalUniqueColors <= MAX_EXACT_COLORS) {
    return { counts: rawCounts, totalPixels, totalUniqueColors, clustered: false };
  }

  // Deterministic OKLab greedy clustering starting from dominant colors.
  const sorted = Array.from(rawCounts.entries()).sort((a, b) => b[1] - a[1]);
  interface Cluster {
    color: PackedColor;
    lab: OklabColor;
    count: number;
  }

  const clusters: Cluster[] = [];
  let radius = 0.04;

  for (let attempt = 0; attempt < 5; attempt++) {
    clusters.length = 0;
    for (let i = 0; i < sorted.length; i++) {
      const [color, count] = sorted[i];
      const [r, g, b] = unpackRgba(color);
      const lab = rgbToOklab(r, g, b);

      let bestIdx = -1;
      let bestDist = radius;
      for (let c = 0; c < clusters.length; c++) {
        const d = oklabDistance(lab, clusters[c].lab);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = c;
        }
      }

      if (bestIdx !== -1) {
        clusters[bestIdx].count += count;
      } else if (clusters.length < MAX_CLUSTERED_NODES) {
        clusters.push({ color, lab, count });
      } else {
        let nearestIdx = 0;
        let nearestDist = Infinity;
        for (let c = 0; c < clusters.length; c++) {
          const d = oklabDistance(lab, clusters[c].lab);
          if (d < nearestDist) {
            nearestDist = d;
            nearestIdx = c;
          }
        }
        clusters[nearestIdx].count += count;
      }
    }
    if (clusters.length <= MAX_CLUSTERED_NODES) break;
    radius *= 1.35;
  }

  const clusteredCounts = new Map<PackedColor, number>();
  for (const cl of clusters) {
    clusteredCounts.set(cl.color, cl.count);
  }
  return {
    counts: clusteredCounts,
    totalPixels,
    totalUniqueColors,
    clustered: true,
  };
}

/**
 * Computes a perceptually balanced midpoint color between two colors in OKLCH.
 */
export function computeBridgeColor(a: PackedColor, b: PackedColor): PackedColor {
  const [ar, ag, ab] = unpackRgba(a);
  const [br, bg, bb] = unpackRgba(b);
  const lchA = rgbToOklch(ar, ag, ab);
  const lchB = rgbToOklch(br, bg, bb);
  const mid = interpolateOklch(lchA, lchB, 0.5);
  const rgb = oklchToRgb(mid.l, mid.c, mid.h);
  return packRgba(rgb.r, rgb.g, rgb.b, 255);
}

/**
 * Builds the organic fractal color graph with automatic OKLCH ramp linking,
 * manual virtual bridges, proportional flat discs, and non-overlapping layout.
 */
export function buildFractalPaletteGraph(
  scan: ColorScanResult,
  virtualColors: Map<PackedColor, VirtualPaletteColor>,
  pinnedPositions: Map<PackedColor, { x: number; y: number }>,
  previousPositions: Map<PackedColor, { x: number; y: number }>
): PaletteGraph {
  const nodes: PaletteNode[] = [];
  const nodeByColor = new Map<PackedColor, PaletteNode>();
  const promotedColors: PackedColor[] = [];

  for (const [color, count] of scan.counts) {
    if (virtualColors.has(color)) {
      promotedColors.push(color);
    }
    const [r, g, b] = unpackRgba(color);
    const lab = rgbToOklab(r, g, b);
    const lch = rgbToOklch(r, g, b);
    const share = scan.totalPixels > 0 ? count / scan.totalPixels : 0;
    const radius = clamp(
      MIN_NODE_RADIUS + (MAX_NODE_RADIUS - MIN_NODE_RADIUS) * Math.pow(share, 0.34),
      MIN_NODE_RADIUS,
      MAX_NODE_RADIUS
    );
    const pinned = pinnedPositions.get(color);
    const prev = previousPositions.get(color);
    const node: PaletteNode = {
      color,
      hex: packedToHex(color).toUpperCase(),
      rgb: [r, g, b],
      lab,
      lch,
      count,
      share,
      radius,
      kind: "used",
      x: pinned?.x ?? prev?.x ?? 0,
      y: pinned?.y ?? prev?.y ?? 0,
      pinned: Boolean(pinned),
    };
    nodes.push(node);
    nodeByColor.set(color, node);
  }

  for (const [color] of virtualColors) {
    if (nodeByColor.has(color)) continue;
    const [r, g, b] = unpackRgba(color);
    const lab = rgbToOklab(r, g, b);
    const lch = rgbToOklch(r, g, b);
    const pinned = pinnedPositions.get(color);
    const prev = previousPositions.get(color);
    const node: PaletteNode = {
      color,
      hex: packedToHex(color).toUpperCase(),
      rgb: [r, g, b],
      lab,
      lch,
      count: 0,
      share: 0,
      radius: VIRTUAL_NODE_RADIUS,
      kind: "virtual",
      x: pinned?.x ?? prev?.x ?? 0,
      y: pinned?.y ?? prev?.y ?? 0,
      pinned: Boolean(pinned),
    };
    nodes.push(node);
    nodeByColor.set(color, node);
  }

  if (nodes.length === 0) {
    return {
      nodes: [],
      edges: [],
      totalPixels: 0,
      totalUniqueColors: scan.totalUniqueColors,
      clustered: scan.clustered,
      promotedColors,
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, w: 0, h: 0 },
    };
  }

  // Sort dark -> light for consistent bottom -> top vertical ramp flow.
  nodes.sort((a, b) => a.lch.l - b.lch.l || a.lch.h - b.lch.h);

  const edgeMap = new Map<string, PaletteEdge>();
  const addEdge = (a: PaletteNode, b: PaletteNode, kind: "auto" | "manual") => {
    if (a.color === b.color) return;
    const [from, to] =
      a.lch.l < b.lch.l || (a.lch.l === b.lch.l && a.color < b.color)
        ? [a, b]
        : [b, a];
    const id = `${from.color}:${to.color}`;
    const existing = edgeMap.get(id);
    if (existing) {
      if (kind === "manual") existing.kind = "manual";
      return;
    }
    edgeMap.set(id, {
      id,
      from: from.color,
      to: to.color,
      kind,
      midColor: computeBridgeColor(from.color, to.color),
    });
  };

  // Track pairs explicitly split by a virtual bridge so auto-link skips them.
  const splitPairs = new Set<string>();
  for (const [, v] of virtualColors) {
    if (v.links.length >= 2) {
      for (let i = 0; i < v.links.length; i++) {
        for (let j = i + 1; j < v.links.length; j++) {
          const a = v.links[i];
          const b = v.links[j];
          splitPairs.add(a < b ? `${a}:${b}` : `${b}:${a}`);
        }
      }
    }
  }

  for (const [color, v] of virtualColors) {
    const vNode = nodeByColor.get(color);
    if (!vNode) continue;
    for (const targetColor of v.links) {
      const targetNode = nodeByColor.get(targetColor);
      if (targetNode) {
        addEdge(vNode, targetNode, "manual");
      }
    }
  }

  // Auto ramp linking: connect each node to its best brighter perceptual parent.
  if (nodes.length >= 2) {
    const hasParent = new Set<PackedColor>();
    const hasChild = new Set<PackedColor>();
    for (const edge of edgeMap.values()) {
      hasParent.add(edge.from);
      hasChild.add(edge.to);
    }

    const rampCost = (low: PaletteNode, high: PaletteNode): number => {
      const dL = (high.lch.l - low.lch.l) / 100;
      const lowNeutral = low.lch.c < NEUTRAL_CHROMA_LIMIT;
      const highNeutral = high.lch.c < NEUTRAL_CHROMA_LIMIT;
      const dLab = oklabDistance(low.lab, high.lab);

      let cost = dL * 1.15 + dLab * 1.4;

      if (lowNeutral && highNeutral) {
        cost *= 0.62;
      } else if (!lowNeutral && !highNeutral) {
        const dH = Math.abs(shortestHueDelta(low.lch.h, high.lch.h));
        const huePenalty = dH <= 55 ? (dH / 180) * 0.45 : (dH / 180) * 1.85;
        cost += huePenalty;
        cost += Math.abs(high.lch.c - low.lch.c) * 1.3;
      } else {
        const isPole =
          (lowNeutral && low.lch.l < 26) || (highNeutral && high.lch.l > 82);
        cost += isPole ? 0.14 : 0.42;
      }
      return cost;
    };

    for (let i = 0; i < nodes.length - 1; i++) {
      const low = nodes[i];
      if (hasParent.has(low.color)) continue;

      let best: PaletteNode | null = null;
      let bestCost = Infinity;

      for (let j = i + 1; j < nodes.length; j++) {
        const high = nodes[j];
        const pairKey =
          low.color < high.color
            ? `${low.color}:${high.color}`
            : `${high.color}:${low.color}`;
        if (splitPairs.has(pairKey)) continue;
        if (high.lch.l - low.lch.l < 1.2 && nodes.length > 2) continue;

        const c = rampCost(low, high);
        if (c < bestCost) {
          bestCost = c;
          best = high;
        }
      }

      if (best) {
        addEdge(low, best, "auto");
        hasParent.add(low.color);
        hasChild.add(best.color);
      }
    }

    // Bridge disconnected components via closest perceptual pair so the graph
    // forms one cohesive fractal cluster.
    const parentOf = new Map<PackedColor, PackedColor>();
    const find = (c: PackedColor): PackedColor => {
      let cur = c;
      while (parentOf.has(cur) && parentOf.get(cur) !== cur) {
        cur = parentOf.get(cur)!;
      }
      return cur;
    };
    const union = (a: PackedColor, b: PackedColor) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parentOf.set(ra, rb);
    };
    for (const n of nodes) parentOf.set(n.color, n.color);
    for (const e of edgeMap.values()) union(e.from, e.to);

    let guard = 0;
    while (guard++ < nodes.length) {
      const roots = new Set(nodes.map((n) => find(n.color)));
      if (roots.size <= 1) break;

      let bestA: PaletteNode | null = null;
      let bestB: PaletteNode | null = null;
      let bestDist = Infinity;

      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i];
          const b = nodes[j];
          if (find(a.color) === find(b.color)) continue;
          const pairKey =
            a.color < b.color ? `${a.color}:${b.color}` : `${b.color}:${a.color}`;
          if (splitPairs.has(pairKey)) continue;
          const d = oklabDistance(a.lab, b.lab);
          if (d < bestDist) {
            bestDist = d;
            bestA = a;
            bestB = b;
          }
        }
      }

      if (!bestA || !bestB || bestDist > 0.65) break;
      addEdge(bestA, bestB, "auto");
      union(bestA.color, bestB.color);
    }

    for (const n of nodes) {
      if (nodes.length >= 2 && !hasParent.has(n.color) && !hasChild.has(n.color)) {
        let closest: PaletteNode | null = null;
        let closestD = Infinity;
        for (const other of nodes) {
          if (other.color === n.color) continue;
          const d = oklabDistance(n.lab, other.lab);
          if (d < closestD) {
            closestD = d;
            closest = other;
          }
        }
        if (closest) addEdge(n, closest, "auto");
      }
    }
  }

  const edges = Array.from(edgeMap.values());
  layoutFractalGraph(nodes, edges, nodeByColor);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x - n.radius);
    minY = Math.min(minY, n.y - n.radius);
    maxX = Math.max(maxX, n.x + n.radius);
    maxY = Math.max(maxY, n.y + n.radius);
  }

  const hasPinned = nodes.some((n) => n.pinned);
  if (!hasPinned) {
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    for (const n of nodes) {
      n.x -= cx;
      n.y -= cy;
    }
    minX -= cx;
    maxX -= cx;
    minY -= cy;
    maxY -= cy;
  }

  const pad = 14;
  return {
    nodes,
    edges,
    totalPixels: scan.totalPixels,
    totalUniqueColors: scan.totalUniqueColors,
    clustered: scan.clustered,
    promotedColors,
    bounds: {
      minX: minX - pad,
      minY: minY - pad,
      maxX: maxX + pad,
      maxY: maxY + pad,
      w: Math.max(40, maxX - minX + pad * 2),
      h: Math.max(40, maxY - minY + pad * 2),
    },
  };
}

function layoutFractalGraph(
  nodes: PaletteNode[],
  edges: PaletteEdge[],
  nodeByColor: Map<PackedColor, PaletteNode>
): void {
  if (nodes.length === 1) {
    if (!nodes[0].pinned) {
      nodes[0].x = 0;
      nodes[0].y = 0;
    }
    return;
  }

  const spreadFactor = clamp(Math.sqrt(nodes.length) / 5.5, 0.34, 1);
  const spanX = MAX_CANVAS_W * spreadFactor;
  const spanY = MAX_CANVAS_H * clamp(spreadFactor * 1.05, 0.38, 1);

  const chromaNodes = nodes.filter((n) => n.lch.c >= NEUTRAL_CHROMA_LIMIT);
  let meanCos = 0;
  let meanSin = 0;
  for (const n of chromaNodes) {
    const rad = (n.lch.h * Math.PI) / 180;
    meanCos += Math.cos(rad);
    meanSin += Math.sin(rad);
  }
  const centerHueDeg =
    chromaNodes.length > 0
      ? (Math.atan2(meanSin, meanCos) * (180 / Math.PI) + 360) % 360
      : 0;

  let minRawX = Infinity;
  let maxRawX = -Infinity;
  let minRawL = Infinity;
  let maxRawL = -Infinity;

  const rawX = new Map<PackedColor, number>();
  for (const n of nodes) {
    let rx: number;
    if (n.lch.c < NEUTRAL_CHROMA_LIMIT) {
      rx = 0;
    } else {
      const relDeg = shortestHueDelta(centerHueDeg, n.lch.h);
      rx = relDeg * clamp(n.lch.c / 0.14, 0.35, 1.45);
    }
    rawX.set(n.color, rx);
    minRawX = Math.min(minRawX, rx);
    maxRawX = Math.max(maxRawX, rx);
    minRawL = Math.min(minRawL, n.lch.l);
    maxRawL = Math.max(maxRawL, n.lch.l);
  }

  const xRange = Math.max(20, maxRawX - minRawX);
  const lRange = Math.max(12, maxRawL - minRawL);
  const xMid = (minRawX + maxRawX) * 0.5;
  const lMid = (minRawL + maxRawL) * 0.5;

  const targetX = new Map<PackedColor, number>();
  const targetY = new Map<PackedColor, number>();

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const tx = (((rawX.get(n.color) ?? 0) - xMid) / xRange) * spanX;
    const ty = -(((n.lch.l - lMid) / lRange) * spanY);
    targetX.set(n.color, tx);
    targetY.set(n.color, ty);

    if (!n.pinned) {
      if (n.x === 0 && n.y === 0) {
        n.x = tx + (i % 2 === 0 ? -0.5 : 0.5);
        n.y = ty;
      } else {
        n.x = n.x * 0.35 + tx * 0.65;
        n.y = n.y * 0.35 + ty * 0.65;
      }
    }
  }

  const indexByColor = new Map<PackedColor, number>();
  nodes.forEach((n, i) => indexByColor.set(n.color, i));

  // Deterministic damped relaxation: anti-overlap + spring edges + gentle anchor.
  const ITERATIONS = 56;
  for (let iter = 0; iter < ITERATIONS; iter++) {
    const fx = new Float32Array(nodes.length);
    const fy = new Float32Array(nodes.length);
    const cooling = 1 - iter / (ITERATIONS * 1.15);

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.pinned) continue;
      fx[i] += ((targetX.get(n.color) ?? 0) - n.x) * 0.09;
      fy[i] += ((targetY.get(n.color) ?? 0) - n.y) * 0.16;
    }

    for (const edge of edges) {
      const a = nodeByColor.get(edge.from);
      const b = nodeByColor.get(edge.to);
      if (!a || !b) continue;
      const ia = indexByColor.get(a.color) ?? -1;
      const ib = indexByColor.get(b.color) ?? -1;
      if (ia < 0 || ib < 0) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 0.001;
      const ideal = a.radius + b.radius + EDGE_GAP + 8;
      const force = (dist - ideal) * 0.14;
      const ux = (dx / dist) * force;
      const uy = (dy / dist) * force;
      if (!a.pinned) {
        fx[ia] += ux;
        fy[ia] += uy;
      }
      if (!b.pinned) {
        fx[ib] -= ux;
        fy[ib] -= uy;
      }
    }

    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        if (dist < 0.01) {
          dx = (j - i) * 0.5;
          dy = 0.5;
          dist = Math.hypot(dx, dy);
        }
        const minDist = a.radius + b.radius + EDGE_GAP;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.52;
          const ux = (dx / dist) * push;
          const uy = (dy / dist) * push;
          if (!a.pinned) {
            fx[i] -= ux;
            fy[i] -= uy;
          }
          if (!b.pinned) {
            fx[j] += ux;
            fy[j] += uy;
          }
        }
      }
    }

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.pinned) continue;
      n.x += clamp(fx[i] * cooling, -18, 18);
      n.y += clamp(fy[i] * cooling, -18, 18);
    }
  }
}
