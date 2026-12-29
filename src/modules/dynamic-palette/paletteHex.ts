import {
  oklabDistance,
  packedToHex,
  rgbToOklab,
  rgbToOklch,
  shortestHueDelta,
  unpackRgba,
  type OklabColor,
  type OklchColor,
  type PackedColor,
} from "../../core";
import type { ColorScanResult } from "./paletteGraph";

export interface HexTile {
  color: PackedColor;
  hex: string;
  lab: OklabColor;
  lch: OklchColor;
  count: number;
  share: number;
  /** Cluster index for the current scene (full ramp index, or -1 for loose accents). */
  groupId: number;
  /** Axial pointy-top hex coordinates local to its island. */
  q: number;
  r: number;
  /** Local pixel center relative to the full palette origin. */
  x: number;
  y: number;
}

export interface HexScene {
  tiles: HexTile[];
  hexRadius: number;
  halfHeight: number;
  halfWidth: number;
}

/** Draw radius scaled 1.5x (11 -> 16.5); grid step preserves a crisp ~3.5px gap (sqrt(3) * 2). */
export const HEX_DRAW_RADIUS = 16.5;
export const HEX_RADIUS = 18.5;
const SQRT3 = Math.sqrt(3);

/** Threshold below which a color is treated as near-neutral (shadow/gray/highlight). */
const NEUTRAL_CHROMA = 0.026;
/** Minimum ramp size required to promote out of the loose accents group into its own column group. */
const RAMP_PROMOTE_SIZE = 3;
/** Chroma compatibility limits so vivid accents do not merge into muted stone/skin ramps. */
const MAX_CHROMA_DIFF = 0.065;
const MAX_CHROMA_RATIO = 1.85;
/** Maximum OKLab distance for a near-neutral shadow/highlight to attach to a muted ramp. */
const NEUTRAL_ATTACH_DIST = 0.2;
/** Maximum chroma allowed on a ramp endpoint that absorbs a near-neutral tone. */
const NEUTRAL_ATTACH_MAX_CHROMA = 0.095;

// Exact pointy-top neighbor directions matched 1:1 with vertex edge indices 0..5.
const HEX_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],   // edge 0: right
  [0, 1],   // edge 1: bottom-right
  [-1, 1],  // edge 2: bottom-left
  [-1, 0],  // edge 3: left
  [0, -1],  // edge 4: top-left
  [1, -1],  // edge 5: top-right
];

export function axialToPixel(q: number, r: number, radius = HEX_RADIUS): { x: number; y: number } {
  return {
    x: radius * SQRT3 * (q + r * 0.5),
    y: radius * 1.5 * r,
  };
}

/**
 * Returns the 6 vertices of a pointy-top hexagon centered at (0, 0).
 */
export function getHexVertices(radius = HEX_RADIUS): Array<{ x: number; y: number }> {
  const verts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    verts.push({ x: Math.cos(a) * radius, y: Math.sin(a) * radius });
  }
  return verts;
}

export function getHexPolygonPoints(radius = HEX_DRAW_RADIUS): string {
  return getHexVertices(radius)
    .map((v) => `${v.x.toFixed(1)},${v.y.toFixed(1)}`)
    .join(" ");
}

/**
 * Deterministic 7-family OKLCH bucket retained for coarse sorting of ramps and accents.
 */
export function getStableColorGroup(lch: OklchColor): number {
  if (lch.c < NEUTRAL_CHROMA) return 0;
  const h = ((lch.h % 360) + 360) % 360;
  if (h < 42 || h >= 342) return 1;
  if (h < 82) return 2;
  if (h < 126) return 3;
  if (h < 185) return 4;
  if (h < 278) return 5;
  return 6;
}

interface RawHexItem {
  color: PackedColor;
  hex: string;
  lab: OklabColor;
  lch: OklchColor;
  count: number;
  share: number;
  groupId: number;
}

interface RampColumnGroup {
  groupId: number;
  items: RawHexItem[];
  cols: number;
}

function keyQR(q: number, r: number): string {
  return `${q}:${r}`;
}

/**
 * Returns true when two chromatic colors belong in the same perceptual hue/chroma ramp.
 * Hue tolerance widens moderately when lightness shifts (supporting pixel-art hue shifting)
 * while chroma guards keep vivid accents separate from desaturated stone/gray ramps.
 */
function areChromaticCompatible(a: RawHexItem, b: RawHexItem): boolean {
  const cLo = Math.min(a.lch.c, b.lch.c);
  const cHi = Math.max(a.lch.c, b.lch.c);
  const cDiff = cHi - cLo;
  const cRatio = cHi / Math.max(0.01, cLo);
  if (cDiff > MAX_CHROMA_DIFF && cRatio > MAX_CHROMA_RATIO) return false;
  if (cDiff > 0.11) return false;

  const dL = Math.abs(a.lch.l - b.lch.l);
  const dH = Math.abs(shortestHueDelta(a.lch.h, b.lch.h));
  const maxHue = 18 + Math.min(18, dL * 65);
  return dH <= maxHue;
}

/**
 * Groups scanned canvas colors into perceptual hue+chroma ramps using Union-Find.
 * Low-chroma shadows/highlights attach to their nearest compatible muted ramp so
 * cohesive sprites (e.g. dark stone outline -> mid gray-green -> mint highlight)
 * stay together as a single island instead of being split into separate buckets.
 */
function buildPerceptualRamps(items: RawHexItem[]): RawHexItem[][] {
  const chromatic: RawHexItem[] = [];
  const neutrals: RawHexItem[] = [];
  for (const it of items) {
    if (it.lch.c >= NEUTRAL_CHROMA) chromatic.push(it);
    else neutrals.push(it);
  }

  // Build chromatic connected components
  const parent = chromatic.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < chromatic.length; i++) {
    for (let j = i + 1; j < chromatic.length; j++) {
      if (areChromaticCompatible(chromatic[i], chromatic[j])) {
        union(i, j);
      }
    }
  }

  const rampMap = new Map<number, RawHexItem[]>();
  for (let i = 0; i < chromatic.length; i++) {
    const root = find(i);
    let list = rampMap.get(root);
    if (!list) {
      list = [];
      rampMap.set(root, list);
    }
    list.push(chromatic[i]);
  }
  const ramps = Array.from(rampMap.values());

  // Attach near-neutral tones to the closest compatible muted ramp (e.g. stone shadows),
  // leaving unattached neutrals to form their own neutral ramp.
  const leftoverNeutrals: RawHexItem[] = [];
  neutrals.sort((a, b) => b.lch.c - a.lch.c || b.lch.l - a.lch.l);

  for (const n of neutrals) {
    let bestRamp: RawHexItem[] | null = null;
    let bestDist = Infinity;

    for (const ramp of ramps) {
      for (const m of ramp) {
        // Avoid pulling black/white outlines into vivid neon ramps
        if (m.lch.c > NEUTRAL_ATTACH_MAX_CHROMA) continue;
        const d = oklabDistance(n.lab, m.lab);
        const allow =
          d <= NEUTRAL_ATTACH_DIST &&
          (Math.abs(n.lch.c - m.lch.c) <= 0.045 || n.lch.l <= 0.28 || n.lch.l >= 0.85);
        if (allow && d < bestDist) {
          bestDist = d;
          bestRamp = ramp;
        }
      }
    }

    if (bestRamp) {
      bestRamp.push(n);
    } else {
      leftoverNeutrals.push(n);
    }
  }

  if (leftoverNeutrals.length > 0) {
    ramps.push(leftoverNeutrals);
  }

  return ramps;
}

/**
 * Computes a representative sort key so islands stay ordered consistently (neutrals first, then hue).
 */
function getRampSortKey(ramp: RawHexItem[]): number {
  let maxChroma = 0;
  let hueSumSin = 0;
  let hueSumCos = 0;
  let weightSum = 0;
  for (const it of ramp) {
    if (it.lch.c > maxChroma) maxChroma = it.lch.c;
    if (it.lch.c >= NEUTRAL_CHROMA) {
      const rad = (it.lch.h * Math.PI) / 180;
      const w = it.lch.c;
      hueSumSin += Math.sin(rad) * w;
      hueSumCos += Math.cos(rad) * w;
      weightSum += w;
    }
  }
  if (weightSum === 0 || maxChroma < NEUTRAL_CHROMA) return -1;
  return ((Math.atan2(hueSumSin, hueSumCos) * 180) / Math.PI + 360) % 360;
}

/**
 * Generates the compact clustered hexagon palette scene on one continuous honeycomb grid:
 * - Cohesive hue+chroma ramps with 3+ tones occupy dedicated 2-wide interlocking columns.
 * - Singles (1 tone) and pairs (2 tones) collect into a compact accents column group on the
 *   right until a third tone promotes the pair into its own ramp column group.
 */
export function buildHexScene(scan: ColorScanResult): HexScene {
  const items: RawHexItem[] = [];
  for (const [color, count] of scan.counts) {
    const [r, g, b] = unpackRgba(color);
    const lab = rgbToOklab(r, g, b);
    const lch = rgbToOklch(r, g, b);
    items.push({
      color,
      hex: packedToHex(color),
      lab,
      lch,
      count,
      share: scan.totalPixels > 0 ? count / scan.totalPixels : 0,
      groupId: getStableColorGroup(lch),
    });
  }

  if (items.length === 0) {
    return { tiles: [], hexRadius: HEX_DRAW_RADIUS, halfHeight: 24, halfWidth: 24 };
  }

  const ramps = buildPerceptualRamps(items);
  const fullRamps: RawHexItem[][] = [];
  const pairs: RawHexItem[][] = [];
  const singles: RawHexItem[] = [];

  for (const ramp of ramps) {
    if (ramp.length >= RAMP_PROMOTE_SIZE) {
      fullRamps.push(ramp);
    } else if (ramp.length === 2) {
      pairs.push(ramp);
    } else if (ramp.length === 1) {
      singles.push(ramp[0]);
    }
  }

  fullRamps.sort((a, b) => getRampSortKey(a) - getRampSortKey(b));
  pairs.sort((a, b) => getRampSortKey(a) - getRampSortKey(b));
  singles.sort((a, b) => {
    const ka = a.lch.c < NEUTRAL_CHROMA ? -1 : a.lch.h;
    const kb = b.lch.c < NEUTRAL_CHROMA ? -1 : b.lch.h;
    return ka - kb || b.lch.l - a.lch.l;
  });

  const groups: RampColumnGroup[] = [];
  for (let i = 0; i < fullRamps.length; i++) {
    const sorted = [...fullRamps[i]].sort(
      (a, b) => b.lch.l - a.lch.l || a.lch.h - b.lch.h
    );
    const cols = sorted.length >= 13 ? 3 : 2;
    groups.push({ groupId: i, items: sorted, cols });
  }

  // Group pairs (keeping each pair adjacent, light -> dark) and singles on the right side
  const accentItems: RawHexItem[] = [];
  for (const pair of pairs) {
    const sortedPair = [...pair].sort((a, b) => b.lch.l - a.lch.l);
    accentItems.push(...sortedPair);
  }
  accentItems.push(...singles);

  if (accentItems.length > 0) {
    const accentCols =
      accentItems.length <= 2 ? 1 : accentItems.length <= 8 ? 2 : 3;
    groups.push({ groupId: -1, items: accentItems, cols: accentCols });
  }

  // Place every group directly onto one unified axial honeycomb lattice (no inter-group gap)
  const occupied = new Set<string>();
  const tiles: HexTile[] = [];
  let colOffset = 0;
  let globalMinX = Infinity;
  let globalMaxX = -Infinity;
  let globalMinY = Infinity;
  let globalMaxY = -Infinity;

  for (const group of groups) {
    const rows = Math.ceil(group.items.length / group.cols);
    const startR = -Math.floor(rows * 0.5);

    for (let i = 0; i < group.items.length; i++) {
      const subCol = i % group.cols;
      const row = Math.floor(i / group.cols);
      const r = startR + row;
      const q = colOffset + subCol - Math.floor(r / 2);
      let pq = q;
      let pr = r;
      if (occupied.has(keyQR(q, r))) {
        for (const [dq, dr] of HEX_DIRS) {
          if (!occupied.has(keyQR(q + dq, r + dr))) {
            pq = q + dq;
            pr = r + dr;
            break;
          }
        }
      }
      occupied.add(keyQR(pq, pr));
      const pos = axialToPixel(pq, pr, HEX_RADIUS);
      globalMinX = Math.min(globalMinX, pos.x - HEX_DRAW_RADIUS);
      globalMaxX = Math.max(globalMaxX, pos.x + HEX_DRAW_RADIUS);
      globalMinY = Math.min(globalMinY, pos.y - HEX_DRAW_RADIUS);
      globalMaxY = Math.max(globalMaxY, pos.y + HEX_DRAW_RADIUS);

      tiles.push({
        color: group.items[i].color,
        hex: group.items[i].hex,
        lab: group.items[i].lab,
        lch: group.items[i].lch,
        count: group.items[i].count,
        share: group.items[i].share,
        groupId: group.groupId,
        q: pq,
        r: pr,
        x: pos.x,
        y: pos.y,
      });
    }

    colOffset += group.cols;
  }

  // Center the unified honeycomb cleanly around (0, 0)
  const cx = (globalMinX + globalMaxX) * 0.5;
  const cy = (globalMinY + globalMaxY) * 0.5;
  for (const t of tiles) {
    t.x -= cx;
    t.y -= cy;
  }

  return {
    tiles,
    hexRadius: HEX_DRAW_RADIUS,
    halfHeight: (globalMaxY - globalMinY) * 0.5 + 8,
    halfWidth: (globalMaxX - globalMinX) * 0.5 + 8,
  };
}
