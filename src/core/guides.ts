import type { GuideLine } from "./types";

export const GUIDE_HIT_THRESHOLD = 5;
export const GUIDE_FLAG_FONT =
  "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
export const GUIDE_FLAG_HEIGHT = 16;
export const GUIDE_FLAG_PAD_X = 6;
// Clears symmetry endpoint badges (center 18px + ~9.5px radius from canvas edges)
export const GUIDE_FLAG_GAP = 36;
export const GUIDE_FLAG_RULER_MARGIN = 24;
export const GUIDE_FLAG_HIT_PAD = 2;

export interface GuideFlagLayout {
  label: string;
  cx: number;
  cy: number;
  width: number;
  height: number;
  angleRad: number;
}

export interface GuideHitResult {
  guide: GuideLine;
  onFlag: boolean;
}

export interface GuideViewportBounds {
  width: number;
  height: number;
  marginLeft?: number;
  marginTop?: number;
  marginRight?: number;
  marginBottom?: number;
}

export function isAngledGuide(guide: GuideLine): boolean {
  return (
    guide.angleDeg !== undefined &&
    guide.angleDeg !== 0 &&
    guide.angleDeg !== 90
  );
}

/**
 * Clips an infinite line P(t) = (sx + t*ux, sy + t*uy) to an axis-aligned
 * rectangle using the Liang-Barsky algorithm.
 */
export function clipInfiniteLineToRect(
  sx: number,
  sy: number,
  ux: number,
  uy: number,
  left: number,
  top: number,
  right: number,
  bottom: number
): { x0: number; y0: number; x1: number; y1: number; tMin: number; tMax: number } | null {
  let tMin = -Infinity;
  let tMax = Infinity;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-8) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > tMax) return false;
      if (t > tMin) tMin = t;
    } else {
      if (t < tMin) return false;
      if (t < tMax) tMax = t;
    }
    return true;
  };

  if (
    !clip(-ux, sx - left) ||
    !clip(ux, right - sx) ||
    !clip(-uy, sy - top) ||
    !clip(uy, bottom - sy) ||
    tMin > tMax
  ) {
    return null;
  }

  return {
    x0: sx + tMin * ux,
    y0: sy + tMin * uy,
    x1: sx + tMax * ux,
    y1: sy + tMax * uy,
    tMin,
    tMax,
  };
}

/**
 * Computes the screen-space layout of a guide's optional label flag so both
 * canvas rendering and pointer hit-testing share the exact same geometry.
 * When `viewport` is supplied, flags that would fall outside the screen at
 * high zoom are kept inside the visible viewport area.
 */
export function computeGuideFlagLayout(
  guide: GuideLine,
  drawX: number,
  drawY: number,
  drawW: number,
  drawH: number,
  zoom: number,
  measureText: (text: string) => number,
  viewport?: GuideViewportBounds
): GuideFlagLayout | null {
  const rawLabel = guide.label?.trim();
  if (!rawLabel) return null;

  const flagH = GUIDE_FLAG_HEIGHT;
  const flagW = Math.ceil(measureText(rawLabel)) + GUIDE_FLAG_PAD_X * 2;
  const gap = GUIDE_FLAG_GAP;
  const rulerMargin = viewport?.marginTop ?? GUIDE_FLAG_RULER_MARGIN;
  const viewLeft = viewport?.marginLeft ?? GUIDE_FLAG_RULER_MARGIN;
  const viewTop = viewport?.marginTop ?? GUIDE_FLAG_RULER_MARGIN;
  const viewRight = viewport
    ? viewport.width - (viewport.marginRight ?? 8)
    : Infinity;
  const viewBottom = viewport
    ? viewport.height - (viewport.marginBottom ?? 8)
    : Infinity;

  const docLeft = drawX;
  const docTop = drawY;
  const docRight = drawX + drawW;
  const docBottom = drawY + drawH;

  let cx = 0;
  let cy = 0;
  let angleRad = 0;

  if (isAngledGuide(guide)) {
    const rad = ((guide.angleDeg as number) * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const sx = drawX + guide.pos * zoom;
    const sy = drawY + (guide.anchorY ?? 0) * zoom;

    // Keep text upright along the guide line
    angleRad = rad;
    while (angleRad > Math.PI / 2) angleRad -= Math.PI;
    while (angleRad <= -Math.PI / 2) angleRad += Math.PI;

    const hitDoc = clipInfiniteLineToRect(
      sx,
      sy,
      ux,
      uy,
      docLeft,
      docTop,
      docRight,
      docBottom
    );

    if (hitDoc) {
      // Prefer top exit point, breaking ties by leftmost
      const useA =
        Math.abs(hitDoc.y0 - hitDoc.y1) > 0.5
          ? hitDoc.y0 < hitDoc.y1
          : hitDoc.x0 <= hitDoc.x1;
      const ex = useA ? hitDoc.x0 : hitDoc.x1;
      const ey = useA ? hitDoc.y0 : hitDoc.y1;
      const dir = useA ? -1 : 1;
      const dist = gap + flagW / 2;
      cx = ex + ux * dir * dist;
      cy = ey + uy * dir * dist;
    } else {
      // Line misses document rect; place flag at closest point to top-left corner
      const tClosest = (docLeft - sx) * ux + (docTop - sy) * uy;
      cx = sx + tClosest * ux;
      cy = sy + tClosest * uy;
    }

    // Offset perpendicular to the line so the flag sits flush against it without overlapping
    cx += Math.sin(angleRad) * (flagH / 2);
    cy -= Math.cos(angleRad) * (flagH / 2);

    // If the preferred position falls outside the viewport (e.g. high zoom),
    // place the flag just inside the visible entry point of the viewport.
    if (viewport) {
      const halfPad = Math.max(flagW, flagH) / 2;
      const offscreen =
        cx < viewLeft + halfPad * 0.25 ||
        cx > viewRight - halfPad * 0.25 ||
        cy < viewTop + halfPad * 0.25 ||
        cy > viewBottom - halfPad * 0.25;
      if (offscreen) {
        const hitView = clipInfiniteLineToRect(
          sx,
          sy,
          ux,
          uy,
          viewLeft,
          viewTop,
          viewRight,
          viewBottom
        );
        if (hitView) {
          const useA =
            Math.abs(hitView.y0 - hitView.y1) > 0.5
              ? hitView.y0 < hitView.y1
              : hitView.x0 <= hitView.x1;
          const ex = useA ? hitView.x0 : hitView.x1;
          const ey = useA ? hitView.y0 : hitView.y1;
          const dir = useA ? 1 : -1;
          const segLen = Math.hypot(
            hitView.x1 - hitView.x0,
            hitView.y1 - hitView.y0
          );
          const inset = Math.min(segLen / 2, flagW / 2 + 8);
          cx = ex + ux * dir * inset + Math.sin(angleRad) * (flagH / 2);
          cy = ey + uy * dir * inset - Math.cos(angleRad) * (flagH / 2);
        }
      }
    }
  } else if (guide.axis === "x" || guide.angleDeg === 90) {
    const gx = Math.round(drawX + guide.pos * zoom) + 0.5;
    angleRad = -Math.PI / 2;
    cx = gx - flagH / 2;
    // Prefer above document; fallback below if clipped by ruler; clamp inside viewport when zoomed in
    const topSpace = docTop - gap - flagW;
    if (topSpace >= rulerMargin) {
      cy = docTop - gap - flagW / 2;
    } else {
      const belowCy = docBottom + gap + flagW / 2;
      if (!viewport || belowCy + flagW / 2 <= viewBottom) {
        cy = belowCy;
      } else {
        cy = viewTop + flagW / 2 + 4;
      }
    }
    if (viewport && cy - flagW / 2 < viewTop) {
      cy = viewTop + flagW / 2 + 4;
    }
    if (viewport && cy + flagW / 2 > viewBottom) {
      cy = Math.max(viewTop + flagW / 2 + 4, viewBottom - flagW / 2 - 4);
    }
  } else {
    const gy = Math.round(drawY + guide.pos * zoom) + 0.5;
    angleRad = 0;
    cy = gy - flagH / 2;
    // Prefer left of document; fallback right if clipped by ruler; clamp inside viewport when zoomed in
    const leftSpace = docLeft - gap - flagW;
    if (leftSpace >= viewLeft) {
      cx = docLeft - gap - flagW / 2;
    } else {
      const rightCx = docRight + gap + flagW / 2;
      if (!viewport || rightCx + flagW / 2 <= viewRight) {
        cx = rightCx;
      } else {
        cx = viewLeft + flagW / 2 + 4;
      }
    }
    if (viewport && cx - flagW / 2 < viewLeft) {
      cx = viewLeft + flagW / 2 + 4;
    }
    if (viewport && cx + flagW / 2 > viewRight) {
      cx = Math.max(viewLeft + flagW / 2 + 4, viewRight - flagW / 2 - 4);
    }
  }

  return {
    label: rawLabel,
    cx,
    cy,
    width: flagW,
    height: flagH,
    angleRad,
  };
}

/**
 * Tests whether a viewport-local point falls inside a rotated guide flag box.
 */
export function hitTestGuideFlag(
  mx: number,
  my: number,
  layout: GuideFlagLayout,
  pad = GUIDE_FLAG_HIT_PAD
): boolean {
  const dx = mx - layout.cx;
  const dy = my - layout.cy;
  const cos = Math.cos(-layout.angleRad);
  const sin = Math.sin(-layout.angleRad);
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;
  return (
    Math.abs(lx) <= layout.width / 2 + pad &&
    Math.abs(ly) <= layout.height / 2 + pad
  );
}

/**
 * Finds the topmost guide hit by a viewport-local point, checking label flags
 * before lines so interactive flags always take priority.
 */
export function findGuideAtViewportPoint(
  guides: readonly GuideLine[],
  mx: number,
  my: number,
  drawX: number,
  drawY: number,
  drawW: number,
  drawH: number,
  zoom: number,
  measureText: (text: string) => number,
  threshold = GUIDE_HIT_THRESHOLD,
  viewport?: GuideViewportBounds
): GuideHitResult | null {
  for (let i = guides.length - 1; i >= 0; i--) {
    const guide = guides[i];
    if (!guide.label) continue;
    const layout = computeGuideFlagLayout(
      guide,
      drawX,
      drawY,
      drawW,
      drawH,
      zoom,
      measureText,
      viewport
    );
    if (layout && hitTestGuideFlag(mx, my, layout)) {
      return { guide, onFlag: true };
    }
  }

  for (let i = guides.length - 1; i >= 0; i--) {
    const guide = guides[i];
    if (isAngledGuide(guide)) {
      const rad = ((guide.angleDeg as number) * Math.PI) / 180;
      const ux = Math.cos(rad);
      const uy = Math.sin(rad);
      const sx = drawX + guide.pos * zoom;
      const sy = drawY + (guide.anchorY ?? 0) * zoom;
      const dist = Math.abs((mx - sx) * uy - (my - sy) * ux);
      if (dist <= threshold) {
        return { guide, onFlag: false };
      }
    } else if (guide.axis === "x") {
      if (Math.abs(mx - (drawX + guide.pos * zoom)) <= threshold) {
        return { guide, onFlag: false };
      }
    } else {
      if (Math.abs(my - (drawY + guide.pos * zoom)) <= threshold) {
        return { guide, onFlag: false };
      }
    }
  }

  return null;
}
