import type {
  GoldenGuideMode,
  GoldenGuideOrientation,
  GoldenGuideRect,
  GoldenGuideSettings,
} from "./types";

/** Golden ratio constant phi = (1 + sqrt(5)) / 2 */
export const PHI = (1 + Math.sqrt(5)) / 2;

/** Reciprocal of the golden ratio (1 / phi = phi - 1) */
export const INV_PHI = 1 / PHI;

/** Exact normalized eye position along the long/short axis of a canonical golden rectangle */
const SPIRAL_EYE_K = (2 + PHI) / 5;

export const GOLDEN_GUIDE_MIN_DEPTH = 4;
export const GOLDEN_GUIDE_MAX_DEPTH = 9;
export const GOLDEN_GUIDE_DEFAULT_DEPTH = 7;
export const GOLDEN_GUIDE_DEFAULT_OPACITY = 85;
export const GOLDEN_GUIDE_MIN_SIZE = 4;
export const GOLDEN_GUIDE_HANDLE_RADIUS = 5;
export const GOLDEN_GUIDE_HANDLE_HIT_RADIUS = 9;

export const GOLDEN_GUIDE_COLOR_BASE = "#E2B950";
export const GOLDEN_GUIDE_COLOR_GLINT = "#FFF7D6";

export type GoldenGuideHandle =
  | "nw"
  | "ne"
  | "se"
  | "sw"
  | "n"
  | "s"
  | "e"
  | "w"
  | "move";

export type GoldenMoveAxisLock = "h" | "v" | "nwse" | "nesw" | null;

export interface GoldenSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface GoldenArc {
  cx: number;
  cy: number;
  radius: number;
  startAngle: number;
  endAngle: number;
  anticlockwise: boolean;
}

export interface GoldenPoint {
  x: number;
  y: number;
}

export interface GoldenGuideGeometry {
  rect: GoldenGuideRect;
  /** Primary inner structural lines (box subdivisions, phi grid, thirds, triangles) */
  lines: GoldenSegment[];
  /** Circular quarter-arcs forming the golden spiral (in document coordinates) */
  arcs: GoldenArc[];
  /** Convergence / intersection focal points */
  focusPoints: GoldenPoint[];
}

export function createDefaultGoldenGuideSettings(): GoldenGuideSettings {
  return {
    enabled: false,
    mode: "spiral",
    fitMode: "auto",
    orientation: "auto",
    flipH: false,
    flipV: false,
    rect: null,
    showBoxes: true,
    showFocus: true,
    depth: GOLDEN_GUIDE_DEFAULT_DEPTH,
    opacity: GOLDEN_GUIDE_DEFAULT_OPACITY,
    shimmer: true,
  };
}

export function normalizeGoldenGuideMode(raw: unknown): GoldenGuideMode {
  if (
    raw === "spiral" ||
    raw === "subdivisions" ||
    raw === "phi-grid" ||
    raw === "triangles" ||
    raw === "thirds"
  ) {
    return raw;
  }
  return "spiral";
}

export function normalizeGoldenGuideOrientation(
  raw: unknown
): GoldenGuideOrientation {
  if (raw === "landscape" || raw === "portrait" || raw === "auto") {
    return raw;
  }
  return "auto";
}

export function normalizeGoldenGuideRect(
  raw: unknown
): GoldenGuideRect | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<GoldenGuideRect>;
  if (
    typeof r.x !== "number" ||
    !Number.isFinite(r.x) ||
    typeof r.y !== "number" ||
    !Number.isFinite(r.y) ||
    typeof r.w !== "number" ||
    !Number.isFinite(r.w) ||
    typeof r.h !== "number" ||
    !Number.isFinite(r.h)
  ) {
    return null;
  }
  if (r.w < GOLDEN_GUIDE_MIN_SIZE || r.h < GOLDEN_GUIDE_MIN_SIZE) {
    return null;
  }
  return { x: r.x, y: r.y, w: r.w, h: r.h };
}

export function normalizeGoldenGuideSettings(
  raw: unknown
): GoldenGuideSettings {
  const def = createDefaultGoldenGuideSettings();
  if (!raw || typeof raw !== "object") return def;
  const src = raw as Partial<GoldenGuideSettings>;
  const depthRaw =
    typeof src.depth === "number" && Number.isFinite(src.depth)
      ? Math.round(src.depth)
      : def.depth;
  const opacityRaw =
    typeof src.opacity === "number" && Number.isFinite(src.opacity)
      ? Math.round(src.opacity)
      : def.opacity;
  const rect = normalizeGoldenGuideRect(src.rect);
  const fitMode =
    src.fitMode === "manual" && rect !== null ? "manual" : "auto";

  return {
    enabled: Boolean(src.enabled),
    mode: normalizeGoldenGuideMode(src.mode),
    fitMode,
    orientation: normalizeGoldenGuideOrientation(src.orientation),
    flipH: Boolean(src.flipH),
    flipV: Boolean(src.flipV),
    rect,
    showBoxes: src.showBoxes ?? def.showBoxes,
    showFocus: src.showFocus ?? def.showFocus,
    depth: Math.max(
      GOLDEN_GUIDE_MIN_DEPTH,
      Math.min(GOLDEN_GUIDE_MAX_DEPTH, depthRaw)
    ),
    opacity: Math.max(10, Math.min(100, opacityRaw)),
    shimmer: src.shimmer ?? def.shimmer,
  };
}

/**
 * Returns true for modes whose outer bounding box must preserve the exact 1:phi ratio
 * so recursive squares stay 1:1 and spiral arcs stay true quarter-circles.
 */
export function isStrictGoldenAspect(mode: GoldenGuideMode): boolean {
  return mode === "spiral" || mode === "subdivisions";
}

/**
 * Resolves the effective orientation ("landscape" or "portrait") for golden rectangles.
 */
export function resolveGoldenOrientation(
  settings: GoldenGuideSettings,
  docW: number,
  docH: number
): "landscape" | "portrait" {
  if (settings.orientation === "landscape") return "landscape";
  if (settings.orientation === "portrait") return "portrait";
  if (settings.fitMode === "manual" && settings.rect) {
    return settings.rect.w >= settings.rect.h ? "landscape" : "portrait";
  }
  return docW >= docH ? "landscape" : "portrait";
}

/**
 * Enforces an exact 1:phi (or phi:1) aspect ratio on a rectangle while keeping its center fixed.
 */
export function enforceGoldenRectAspect(
  rect: GoldenGuideRect,
  orientation: "landscape" | "portrait"
): GoldenGuideRect {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const targetAspect = orientation === "landscape" ? PHI : INV_PHI;

  let w = rect.w;
  let h = rect.h;
  if (w / h >= targetAspect) {
    w = h * targetAspect;
  } else {
    h = w / targetAspect;
  }

  const minLong = GOLDEN_GUIDE_MIN_SIZE * PHI;
  if (orientation === "landscape" && h < GOLDEN_GUIDE_MIN_SIZE) {
    h = GOLDEN_GUIDE_MIN_SIZE;
    w = minLong;
  } else if (orientation === "portrait" && w < GOLDEN_GUIDE_MIN_SIZE) {
    w = GOLDEN_GUIDE_MIN_SIZE;
    h = minLong;
  }

  return {
    x: cx - w / 2,
    y: cy - h / 2,
    w,
    h,
  };
}

/**
 * Computes the largest exact composition rectangle centered inside the canvas bounds.
 */
export function computeAutoFitGoldenRect(
  docW: number,
  docH: number,
  settings: GoldenGuideSettings
): GoldenGuideRect {
  const safeW = Math.max(1, docW);
  const safeH = Math.max(1, docH);

  if (!isStrictGoldenAspect(settings.mode)) {
    return { x: 0, y: 0, w: safeW, h: safeH };
  }

  const eff = resolveGoldenOrientation(
    { ...settings, fitMode: "auto" },
    safeW,
    safeH
  );
  const targetAspect = eff === "landscape" ? PHI : INV_PHI;

  let w: number;
  let h: number;
  if (safeW / safeH >= targetAspect) {
    h = safeH;
    w = h * targetAspect;
  } else {
    w = safeW;
    h = w / targetAspect;
  }

  return {
    x: (safeW - w) / 2,
    y: (safeH - h) / 2,
    w,
    h,
  };
}

/**
 * Returns the active bounding rectangle for the golden guide in document coordinates.
 */
export function resolveGoldenGuideRect(
  settings: GoldenGuideSettings,
  docW: number,
  docH: number
): GoldenGuideRect {
  if (settings.fitMode === "manual" && settings.rect) {
    if (isStrictGoldenAspect(settings.mode)) {
      const eff = resolveGoldenOrientation(settings, docW, docH);
      return enforceGoldenRectAspect(settings.rect, eff);
    }
    return { ...settings.rect };
  }
  return computeAutoFitGoldenRect(docW, docH, settings);
}

/**
 * Rotates a golden guide orientation by 90 degrees clockwise while preserving spiral curl continuity.
 */
export function rotateGoldenGuide90(
  settings: GoldenGuideSettings,
  docW: number,
  docH: number
): Pick<GoldenGuideSettings, "orientation" | "flipH" | "flipV" | "rect"> {
  const eff = resolveGoldenOrientation(settings, docW, docH);
  const nextOrientation: "landscape" | "portrait" =
    eff === "landscape" ? "portrait" : "landscape";

  // Toggle horizontal flip when entering portrait so successive 90° clicks walk cleanly around all 4 corners
  const nextFlipH = eff === "landscape" ? !settings.flipH : settings.flipH;
  const nextFlipV = eff === "portrait" ? !settings.flipV : settings.flipV;

  let nextRect: GoldenGuideRect | null = settings.rect;
  if (settings.fitMode === "manual" && settings.rect) {
    const cx = settings.rect.x + settings.rect.w / 2;
    const cy = settings.rect.y + settings.rect.h / 2;
    const swappedW = settings.rect.h;
    const swappedH = settings.rect.w;
    nextRect = {
      x: cx - swappedW / 2,
      y: cy - swappedH / 2,
      w: swappedW,
      h: swappedH,
    };
  }

  return {
    orientation: nextOrientation,
    flipH: nextFlipH,
    flipV: nextFlipV,
    rect: nextRect,
  };
}

/**
 * Builds the exact document-space geometry (lines, circular arcs, focus points) for any mode.
 */
export function buildGoldenGuideGeometry(
  settings: GoldenGuideSettings,
  docW: number,
  docH: number
): GoldenGuideGeometry {
  const rect = resolveGoldenGuideRect(settings, docW, docH);
  const { x, y, w, h } = rect;
  const lines: GoldenSegment[] = [];
  const arcs: GoldenArc[] = [];
  const focusPoints: GoldenPoint[] = [];

  const mapPoint = (lx: number, ly: number): GoldenPoint => ({
    x: x + (settings.flipH ? w - lx : lx),
    y: y + (settings.flipV ? h - ly : ly),
  });

  const addLocalLine = (lx0: number, ly0: number, lx1: number, ly1: number) => {
    const p0 = mapPoint(lx0, ly0);
    const p1 = mapPoint(lx1, ly1);
    lines.push({ x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y });
  };

  const addLocalArc = (
    lcx: number,
    lcy: number,
    radius: number,
    startAngle: number,
    endAngle: number
  ) => {
    let cx = lcx;
    let cy = lcy;
    let a0 = startAngle;
    let a1 = endAngle;
    let ccw = false;

    if (settings.flipH) {
      cx = w - cx;
      a0 = Math.PI - a0;
      a1 = Math.PI - a1;
      ccw = !ccw;
    }
    if (settings.flipV) {
      cy = h - cy;
      a0 = -a0;
      a1 = -a1;
      ccw = !ccw;
    }

    arcs.push({
      cx: x + cx,
      cy: y + cy,
      radius,
      startAngle: a0,
      endAngle: a1,
      anticlockwise: ccw,
    });
  };

  if (settings.mode === "spiral" || settings.mode === "subdivisions") {
    const isLandscape = w >= h;
    const includeBoxes = settings.mode === "subdivisions" || settings.showBoxes;
    const includeArcs = settings.mode === "spiral";
    const depth = Math.max(
      GOLDEN_GUIDE_MIN_DEPTH,
      Math.min(GOLDEN_GUIDE_MAX_DEPTH, Math.round(settings.depth))
    );

    let cx = 0;
    let cy = 0;
    let cw = w;
    let ch = h;
    let side = isLandscape ? 0 : 1; // 0: left, 1: top, 2: right, 3: bottom

    for (let i = 0; i < depth; i++) {
      if (side === 0) {
        const s = ch;
        if (includeBoxes) {
          addLocalLine(cx + s, cy, cx + s, cy + s);
        }
        if (includeArcs) {
          addLocalArc(cx + s, cy + s, s, Math.PI, Math.PI * 1.5);
        }
        cx += s;
        cw -= s;
      } else if (side === 1) {
        const s = cw;
        if (includeBoxes) {
          addLocalLine(cx, cy + s, cx + s, cy + s);
        }
        if (includeArcs) {
          addLocalArc(cx, cy + s, s, Math.PI * 1.5, Math.PI * 2);
        }
        cy += s;
        ch -= s;
      } else if (side === 2) {
        const s = ch;
        if (includeBoxes) {
          addLocalLine(cx + cw - s, cy, cx + cw - s, cy + s);
        }
        if (includeArcs) {
          addLocalArc(cx + cw - s, cy, s, 0, Math.PI * 0.5);
        }
        cw -= s;
      } else {
        const s = cw;
        if (includeBoxes) {
          addLocalLine(cx, cy + ch - s, cx + s, cy + ch - s);
        }
        if (includeArcs) {
          addLocalArc(cx + s, cy + ch - s, s, Math.PI * 0.5, Math.PI);
        }
        ch -= s;
      }
      side = (side + 1) % 4;
    }

    if (settings.showFocus) {
      const fx = isLandscape ? w * SPIRAL_EYE_K : w * (1 - SPIRAL_EYE_K);
      const fy = h * SPIRAL_EYE_K;
      focusPoints.push(mapPoint(fx, fy));
    }
  } else if (settings.mode === "phi-grid") {
    const x1 = w * (1 - INV_PHI);
    const x2 = w * INV_PHI;
    const y1 = h * (1 - INV_PHI);
    const y2 = h * INV_PHI;
    addLocalLine(x1, 0, x1, h);
    addLocalLine(x2, 0, x2, h);
    addLocalLine(0, y1, w, y1);
    addLocalLine(0, y2, w, y2);
    if (settings.showFocus) {
      focusPoints.push(
        mapPoint(x1, y1),
        mapPoint(x2, y1),
        mapPoint(x1, y2),
        mapPoint(x2, y2)
      );
    }
  } else if (settings.mode === "thirds") {
    const x1 = w / 3;
    const x2 = (w * 2) / 3;
    const y1 = h / 3;
    const y2 = (h * 2) / 3;
    addLocalLine(x1, 0, x1, h);
    addLocalLine(x2, 0, x2, h);
    addLocalLine(0, y1, w, y1);
    addLocalLine(0, y2, w, y2);
    if (settings.showFocus) {
      focusPoints.push(
        mapPoint(x1, y1),
        mapPoint(x2, y1),
        mapPoint(x1, y2),
        mapPoint(x2, y2)
      );
    }
  } else if (settings.mode === "triangles") {
    // True golden triangles: main diagonal + perpendiculars from the other two corners
    const diagLenSq = w * w + h * h;
    if (diagLenSq > 0) {
      addLocalLine(0, 0, w, h);
      const t1 = (w * w) / diagLenSq;
      const f1x = t1 * w;
      const f1y = t1 * h;
      const t2 = (h * h) / diagLenSq;
      const f2x = t2 * w;
      const f2y = t2 * h;
      addLocalLine(w, 0, f1x, f1y);
      addLocalLine(0, h, f2x, f2y);
      if (settings.showFocus) {
        focusPoints.push(mapPoint(f1x, f1y));
        if (Math.hypot(f2x - f1x, f2y - f1y) > 0.01) {
          focusPoints.push(mapPoint(f2x, f2y));
        }
      }
    }
  }

  return { rect, lines, arcs, focusPoints };
}

/**
 * Returns viewport-space handle coordinates for interactive editing.
 */
export function getGoldenGuideHandles(
  rect: GoldenGuideRect,
  drawX: number,
  drawY: number,
  zoom: number,
  strictAspect: boolean
): Array<{ id: Exclude<GoldenGuideHandle, "move">; x: number; y: number }> {
  const x0 = drawX + rect.x * zoom;
  const y0 = drawY + rect.y * zoom;
  const x1 = drawX + (rect.x + rect.w) * zoom;
  const y1 = drawY + (rect.y + rect.h) * zoom;
  const xm = (x0 + x1) / 2;
  const ym = (y0 + y1) / 2;

  const corners: Array<{
    id: Exclude<GoldenGuideHandle, "move">;
    x: number;
    y: number;
  }> = [
    { id: "nw", x: x0, y: y0 },
    { id: "ne", x: x1, y: y0 },
    { id: "se", x: x1, y: y1 },
    { id: "sw", x: x0, y: y1 },
  ];

  if (strictAspect) {
    return corners;
  }

  return [
    ...corners,
    { id: "n", x: xm, y: y0 },
    { id: "s", x: xm, y: y1 },
    { id: "w", x: x0, y: ym },
    { id: "e", x: x1, y: ym },
  ];
}

/**
 * Tests a viewport-space pointer against golden guide resize handles and interior/edges.
 */
export function hitTestGoldenGuide(
  mx: number,
  my: number,
  rect: GoldenGuideRect,
  drawX: number,
  drawY: number,
  zoom: number,
  strictAspect: boolean
): GoldenGuideHandle | null {
  const handles = getGoldenGuideHandles(rect, drawX, drawY, zoom, strictAspect);
  for (const h of handles) {
    if (
      Math.hypot(mx - h.x, my - h.y) <= GOLDEN_GUIDE_HANDLE_HIT_RADIUS
    ) {
      return h.id;
    }
  }

  const x0 = drawX + rect.x * zoom;
  const y0 = drawY + rect.y * zoom;
  const x1 = drawX + (rect.x + rect.w) * zoom;
  const y1 = drawY + (rect.y + rect.h) * zoom;
  if (mx >= x0 && mx <= x1 && my >= y0 && my <= y1) {
    return "move";
  }
  return null;
}

/**
 * Applies a drag delta in document coordinates to a golden guide rectangle,
 * strictly enforcing the 1:phi ratio when required (anchored to the opposite corner)
 * and optional axis locking during moves (matching Move tool Shift / Cmd+Shift behavior).
 */
export function resizeGoldenGuideRect(
  startRect: GoldenGuideRect,
  handle: GoldenGuideHandle,
  dx: number,
  dy: number,
  strictAspect: boolean,
  orientation: "landscape" | "portrait",
  preserveFreeAspect: boolean,
  axisLock: GoldenMoveAxisLock = null
): GoldenGuideRect {
  if (handle === "move") {
    let mdx = dx;
    let mdy = dy;
    if (axisLock === "h") {
      mdy = 0;
    } else if (axisLock === "v") {
      mdx = 0;
    } else if (axisLock === "nwse") {
      const t = (dx + dy) / 2;
      mdx = t;
      mdy = t;
    } else if (axisLock === "nesw") {
      const t = (dx - dy) / 2;
      mdx = t;
      mdy = -t;
    }
    return {
      x: Math.round(startRect.x + mdx),
      y: Math.round(startRect.y + mdy),
      w: startRect.w,
      h: startRect.h,
    };
  }

  if (strictAspect || (preserveFreeAspect && handle.length === 2)) {
    const targetAspect = strictAspect
      ? orientation === "landscape"
        ? PHI
        : INV_PHI
      : startRect.w / Math.max(1e-6, startRect.h);

    const anchorX = handle.includes("w")
      ? startRect.x + startRect.w
      : startRect.x;
    const anchorY = handle.includes("n")
      ? startRect.y + startRect.h
      : startRect.y;

    const movingX = handle.includes("w")
      ? startRect.x + dx
      : startRect.x + startRect.w + dx;
    const movingY = handle.includes("n")
      ? startRect.y + dy
      : startRect.y + startRect.h + dy;

    const rawW = Math.max(
      GOLDEN_GUIDE_MIN_SIZE,
      Math.abs(movingX - anchorX)
    );
    const rawH = Math.max(
      GOLDEN_GUIDE_MIN_SIZE,
      Math.abs(movingY - anchorY)
    );

    let w: number;
    let h: number;
    if (rawW / rawH >= targetAspect) {
      w = rawW;
      h = w / targetAspect;
    } else {
      h = rawH;
      w = h * targetAspect;
    }

    if (w < GOLDEN_GUIDE_MIN_SIZE) {
      w = GOLDEN_GUIDE_MIN_SIZE;
      h = w / targetAspect;
    }
    if (h < GOLDEN_GUIDE_MIN_SIZE) {
      h = GOLDEN_GUIDE_MIN_SIZE;
      w = h * targetAspect;
    }

    return {
      x: handle.includes("w") ? anchorX - w : anchorX,
      y: handle.includes("n") ? anchorY - h : anchorY,
      w,
      h,
    };
  }

  let left = startRect.x;
  let right = startRect.x + startRect.w;
  let top = startRect.y;
  let bottom = startRect.y + startRect.h;

  if (handle.includes("w")) {
    left = Math.min(right - GOLDEN_GUIDE_MIN_SIZE, Math.round(left + dx));
  }
  if (handle.includes("e")) {
    right = Math.max(left + GOLDEN_GUIDE_MIN_SIZE, Math.round(right + dx));
  }
  if (handle.includes("n")) {
    top = Math.min(bottom - GOLDEN_GUIDE_MIN_SIZE, Math.round(top + dy));
  }
  if (handle.includes("s")) {
    bottom = Math.max(top + GOLDEN_GUIDE_MIN_SIZE, Math.round(bottom + dy));
  }

  return {
    x: left,
    y: top,
    w: right - left,
    h: bottom - top,
  };
}

/**
 * Shallow structural equality check used to deduplicate local Edit-mode history snapshots.
 */
export function areGoldenSettingsEqual(
  a: GoldenGuideSettings,
  b: GoldenGuideSettings
): boolean {
  if (
    a.enabled !== b.enabled ||
    a.mode !== b.mode ||
    a.fitMode !== b.fitMode ||
    a.orientation !== b.orientation ||
    a.flipH !== b.flipH ||
    a.flipV !== b.flipV ||
    a.showBoxes !== b.showBoxes ||
    a.showFocus !== b.showFocus ||
    a.depth !== b.depth ||
    a.opacity !== b.opacity ||
    a.shimmer !== b.shimmer
  ) {
    return false;
  }
  if (a.rect === null && b.rect === null) return true;
  if (a.rect === null || b.rect === null) return false;
  return (
    Math.abs(a.rect.x - b.rect.x) < 1e-4 &&
    Math.abs(a.rect.y - b.rect.y) < 1e-4 &&
    Math.abs(a.rect.w - b.rect.w) < 1e-4 &&
    Math.abs(a.rect.h - b.rect.h) < 1e-4
  );
}
