import type { SymmetryPreset, SymmetrySource } from "./types";

export type SymmetryPresetGroup = "mirror" | "rotate";

export interface SymmetryPresetDef {
  id: SymmetryPreset;
  group: SymmetryPresetGroup;
  label: string;
  shortLabel: string;
  multiplier: number;
}

export const SYMMETRY_PRESETS: readonly SymmetryPresetDef[] = [
  // Mirror (reflectional) symmetries — exact integer reflections
  { id: "vertical", group: "mirror", label: "Vertical (V)", shortLabel: "V", multiplier: 2 },
  { id: "horizontal", group: "mirror", label: "Horizontal (H)", shortLabel: "H", multiplier: 2 },
  { id: "diag-bs", group: "mirror", label: "Diagonal \\ (+45°)", shortLabel: "\\", multiplier: 2 },
  { id: "diag-fs", group: "mirror", label: "Diagonal / (-45°)", shortLabel: "/", multiplier: 2 },
  { id: "quad", group: "mirror", label: "Cross (+ / V+H)", shortLabel: "+", multiplier: 4 },
  { id: "cross-diag", group: "mirror", label: "Diagonal Cross (X)", shortLabel: "X", multiplier: 4 },
  { id: "octa", group: "mirror", label: "Octagonal (Mandala)", shortLabel: "Octa", multiplier: 8 },
  // Rotational symmetries (no mirror) — exact integer rotations
  { id: "inverted180", group: "rotate", label: "Rotate 180°", shortLabel: "180°", multiplier: 2 },
  { id: "pinwheel90", group: "rotate", label: "Rotate 90° (+)", shortLabel: "90° +", multiplier: 4 },
  { id: "pinwheel90-x", group: "rotate", label: "Rotate 90° (X)", shortLabel: "90° X", multiplier: 4 },
] as const;

export const VALID_SYMMETRY_PRESETS: ReadonlySet<string> = new Set(
  SYMMETRY_PRESETS.map((p) => p.id)
);

export interface IntPoint {
  x: number;
  y: number;
}

/**
 * Pure integer symmetry transform function relative to grid intersection (cx, cy).
 * The center lies strictly between pixels (cx - 1, cy - 1) and (cx, cy).
 */
export type SymmetryTransformFn = (
  x: number,
  y: number,
  cx: number,
  cy: number
) => IntPoint;

/**
 * Returns the exact integer symmetry group transforms for the given preset.
 * Index 0 is always the identity transform.
 */
export function getSymmetryTransforms(
  preset: SymmetryPreset
): readonly SymmetryTransformFn[] {
  const id: SymmetryTransformFn = (x, y) => ({ x, y });
  const v: SymmetryTransformFn = (x, y, cx) => ({ x: 2 * cx - 1 - x, y });
  const h: SymmetryTransformFn = (x, y, _cx, cy) => ({ x, y: 2 * cy - 1 - y });
  const r180: SymmetryTransformFn = (x, y, cx, cy) => ({
    x: 2 * cx - 1 - x,
    y: 2 * cy - 1 - y,
  });
  const dBs: SymmetryTransformFn = (x, y, cx, cy) => ({
    x: cx + (y - cy),
    y: cy + (x - cx),
  });
  const dFs: SymmetryTransformFn = (x, y, cx, cy) => ({
    x: cx - 1 - (y - cy),
    y: cy - 1 - (x - cx),
  });
  const r90: SymmetryTransformFn = (x, y, cx, cy) => ({
    x: cx - 1 - (y - cy),
    y: cy + (x - cx),
  });
  const r270: SymmetryTransformFn = (x, y, cx, cy) => ({
    x: cx + (y - cy),
    y: cy - 1 - (x - cx),
  });

  switch (preset) {
    case "vertical":
      return [id, v];
    case "horizontal":
      return [id, h];
    case "inverted180":
      return [id, r180];
    case "diag-bs":
      return [id, dBs];
    case "diag-fs":
      return [id, dFs];
    case "quad":
      return [id, v, h, r180];
    case "pinwheel90":
    case "pinwheel90-x":
      return [id, r90, r180, r270];
    case "cross-diag":
      return [id, dBs, dFs, r180];
    case "octa":
      return [id, v, h, r180, dBs, dFs, r90, r270];
  }
}

/**
 * Returns the inverse transform index in `getSymmetryTransforms(preset)`.
 * Every reflection is self-inverse; in pinwheel90/octa, r90 and r270 are inverses.
 */
export function getSymmetryInverseTransformIndex(
  preset: SymmetryPreset,
  transformIndex: number
): number {
  if (transformIndex === 0) return 0;
  if (preset === "pinwheel90" || preset === "pinwheel90-x") {
    if (transformIndex === 1) return 3;
    if (transformIndex === 3) return 1;
    return transformIndex;
  }
  if (preset === "octa") {
    if (transformIndex === 6) return 7;
    if (transformIndex === 7) return 6;
    return transformIndex;
  }
  return transformIndex;
}

/**
 * Returns all mirrored integer coordinates for pixel (x, y) under `source`.
 * Optionally deduplicates overlapping coordinates (e.g. pixels on a diagonal axis).
 */
export function mapSymmetryPoints(
  x: number,
  y: number,
  source: SymmetrySource,
  deduplicate = true
): IntPoint[] {
  const cx = Math.round(source.cx);
  const cy = Math.round(source.cy);
  const transforms = getSymmetryTransforms(source.preset);
  const result: IntPoint[] = [];

  if (!deduplicate) {
    for (let i = 0; i < transforms.length; i++) {
      result.push(transforms[i](x, y, cx, cy));
    }
    return result;
  }

  for (let i = 0; i < transforms.length; i++) {
    const pt = transforms[i](x, y, cx, cy);
    let exists = false;
    for (let j = 0; j < result.length; j++) {
      if (result[j].x === pt.x && result[j].y === pt.y) {
        exists = true;
        break;
      }
    }
    if (!exists) {
      result.push(pt);
    }
  }
  return result;
}

/**
 * Computes the primary sector index for integer pixel (x, y) relative to `source`.
 * Uses exact integer half-space tests with zero floating-point rounding.
 */
export function getSymmetrySectorIndex(
  x: number,
  y: number,
  source: SymmetrySource
): number {
  const cx = Math.round(source.cx);
  const cy = Math.round(source.cy);
  const dx = x - cx;
  const dy = y - cy;

  switch (source.preset) {
    case "vertical":
      return dx >= 0 ? 1 : 0;
    case "horizontal":
      return dy >= 0 ? 1 : 0;
    case "inverted180":
      // Diagonal half-plane split passing through (cx, cy) without overlap
      return dx + dy >= -1 ? 1 : 0;
    case "diag-bs":
      return dx >= dy ? 1 : 0;
    case "diag-fs":
      return dx + dy >= -1 ? 1 : 0;
    case "quad":
    case "pinwheel90":
      return (dx >= 0 ? 1 : 0) | (dy >= 0 ? 2 : 0);
    case "cross-diag":
    case "pinwheel90-x":
      return (dx >= dy ? 1 : 0) | (dx + dy >= -1 ? 2 : 0);
    case "octa": {
      const q = (dx >= 0 ? 1 : 0) | (dy >= 0 ? 2 : 0);
      const ax = dx >= 0 ? dx : -dx - 1;
      const ay = dy >= 0 ? dy : -dy - 1;
      return q * 2 + (ax >= ay ? 1 : 0);
    }
  }
}

/**
 * Checks whether integer pixel (x, y) belongs to `sectorIndex` under `source`.
 * For diagonal axes (`\` and `/`), pixels lying directly on the diagonal are included
 * in both adjacent sectors (`<=` / `>=`) so clipped strokes/fills never leave a 1px hole.
 */
export function isPointInSymmetrySector(
  x: number,
  y: number,
  sectorIndex: number,
  source: SymmetrySource
): boolean {
  const cx = Math.round(source.cx);
  const cy = Math.round(source.cy);
  const dx = x - cx;
  const dy = y - cy;

  switch (source.preset) {
    case "vertical":
      return sectorIndex === 1 ? dx >= 0 : dx < 0;
    case "horizontal":
      return sectorIndex === 1 ? dy >= 0 : dy < 0;
    case "inverted180":
      return sectorIndex === 1 ? dx + dy >= -1 : dx + dy <= -1;
    case "diag-bs":
      return sectorIndex === 1 ? dx >= dy : dx <= dy;
    case "diag-fs":
      return sectorIndex === 1 ? dx + dy >= -1 : dx + dy <= -1;
    case "quad":
    case "pinwheel90": {
      const wantRight = (sectorIndex & 1) !== 0;
      const wantBottom = (sectorIndex & 2) !== 0;
      return (wantRight ? dx >= 0 : dx < 0) && (wantBottom ? dy >= 0 : dy < 0);
    }
    case "cross-diag":
    case "pinwheel90-x": {
      const wantBs = (sectorIndex & 1) !== 0;
      const wantFs = (sectorIndex & 2) !== 0;
      return (
        (wantBs ? dx >= dy : dx <= dy) &&
        (wantFs ? dx + dy >= -1 : dx + dy <= -1)
      );
    }
    case "octa": {
      const q = sectorIndex >> 1;
      const wantXMajor = (sectorIndex & 1) !== 0;
      const wantRight = (q & 1) !== 0;
      const wantBottom = (q & 2) !== 0;
      if ((wantRight ? dx >= 0 : dx < 0) && (wantBottom ? dy >= 0 : dy < 0)) {
        const ax = dx >= 0 ? dx : -dx - 1;
        const ay = dy >= 0 ? dy : -dy - 1;
        return wantXMajor ? ax >= ay : ay >= ax;
      }
      return false;
    }
  }
}

export interface SymmetryAxesFlags {
  vertical: boolean;
  horizontal: boolean;
  diagBackslash: boolean;
  diagSlash: boolean;
}

/**
 * Returns which visual axis lines should be drawn through (cx, cy) for a preset.
 */
export function getSymmetryAxesFlags(preset: SymmetryPreset): SymmetryAxesFlags {
  switch (preset) {
    case "vertical":
      return { vertical: true, horizontal: false, diagBackslash: false, diagSlash: false };
    case "horizontal":
      return { vertical: false, horizontal: true, diagBackslash: false, diagSlash: false };
    case "inverted180":
      return { vertical: false, horizontal: false, diagBackslash: false, diagSlash: false };
    case "diag-bs":
      return { vertical: false, horizontal: false, diagBackslash: true, diagSlash: false };
    case "diag-fs":
      return { vertical: false, horizontal: false, diagBackslash: false, diagSlash: true };
    case "quad":
    case "pinwheel90":
      return { vertical: true, horizontal: true, diagBackslash: false, diagSlash: false };
    case "cross-diag":
    case "pinwheel90-x":
      return { vertical: false, horizontal: false, diagBackslash: true, diagSlash: true };
    case "octa":
      return { vertical: true, horizontal: true, diagBackslash: true, diagSlash: true };
  }
}

/**
 * Clamps a symmetry source center to strictly integer coordinates.
 */
export function normalizeSymmetryCoord(value: number): number {
  return Number.isFinite(value) ? Math.round(value) : 0;
}
