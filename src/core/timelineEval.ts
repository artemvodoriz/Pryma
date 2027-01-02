import type {
  DocumentNode,
  HsbEffect,
  LevelsEffect,
  TimelineData,
  TimelineEaseSide,
  TimelineHsbKey,
  TimelineLevelsKey,
  TimelineOpacityKey,
  TimelinePlayRange,
  TimelineSmartTransformKey,
  TimelineTrack,
  TimelineTransformKey,
} from "./types";

export interface TimelineNodeOverride {
  dx: number;
  dy: number;
  /** When defined (0..1), replaces `node.opacity / 100` directly without multiplying twice */
  opacityOverride?: number;
  levelsOverride?: LevelsEffect;
  hsbOverride?: HsbEffect;
  transformOverride?: {
    scaleX: number;
    scaleY: number;
    angleDeg: number;
    skewXDeg: number;
    skewYDeg: number;
  };
  hiddenByTimeline?: boolean;
}

export function createDefaultEaseSide(
  type: TimelineEaseSide["type"] = "linear"
): TimelineEaseSide {
  if (type === "bezier") {
    return { type: "bezier", x: 0.4, y: 0 };
  }
  if (type === "hold") {
    return { type: "hold", x: 0, y: 0 };
  }
  return { type: "linear", x: 0.33, y: 0.33 };
}

/**
 * Evaluates a cubic Bezier easing curve at normalized time `t` in [0, 1].
 * `outEase` defines P1 = (outEase.x, outEase.y) leaving the left keyframe.
 * `inEase` defines P2 = (1 - inEase.x, 1 - inEase.y) arriving at the right keyframe,
 * so symmetric ease-in/out uses identical handle coordinates on both sides.
 * Note: `hold` is outgoing-only; a legacy `inEase.type === "hold"` falls back to linear.
 */
export function sampleCubicBezierEase(
  t: number,
  outEase: TimelineEaseSide,
  inEase: TimelineEaseSide
): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  if (outEase.type === "hold") return 0;

  const effectiveInType = inEase.type === "hold" ? "linear" : inEase.type;
  if (outEase.type === "linear" && effectiveInType === "linear") return t;

  const p1x =
    outEase.type === "linear" ? 0.3333 : Math.max(0.01, Math.min(0.99, outEase.x));
  const p1y = outEase.type === "linear" ? 0.3333 : outEase.y;

  const p2x =
    effectiveInType === "linear"
      ? 0.6667
      : Math.max(0.01, Math.min(0.99, 1 - inEase.x));
  const p2y = effectiveInType === "linear" ? 0.6667 : 1 - inEase.y;

  // Solve X(u) = t using Newton-Raphson with bisection fallback
  let lo = 0;
  let hi = 1;
  let u = t;

  for (let i = 0; i < 8; i++) {
    const x = evalCubic1D(u, p1x, p2x);
    const err = x - t;
    if (Math.abs(err) < 1e-5) break;
    if (err < 0) lo = u;
    else hi = u;

    const dx = evalCubicDerivative1D(u, p1x, p2x);
    if (Math.abs(dx) > 1e-5) {
      const next = u - err / dx;
      u = next > lo && next < hi ? next : (lo + hi) * 0.5;
    } else {
      u = (lo + hi) * 0.5;
    }
  }

  return evalCubic1D(u, p1y, p2y);
}

function evalCubic1D(u: number, p1: number, p2: number): number {
  const inv = 1 - u;
  return (
    3 * inv * inv * u * p1 +
    3 * inv * u * u * p2 +
    u * u * u
  );
}

function evalCubicDerivative1D(u: number, p1: number, p2: number): number {
  const inv = 1 - u;
  return (
    3 * inv * inv * p1 +
    6 * inv * u * (p2 - p1) +
    3 * u * u * (1 - p2)
  );
}

/**
 * Evaluates transform offset (dx, dy) for a track at `frame`.
 */
export function evaluateTransformAtFrame(
  keyframes: TimelineTransformKey[],
  frame: number
): { dx: number; dy: number } {
  if (keyframes.length === 0) return { dx: 0, dy: 0 };
  const sorted =
    keyframes.length > 1
      ? [...keyframes].sort((a, b) => a.frame - b.frame)
      : keyframes;

  if (frame <= sorted[0].frame) {
    return { dx: sorted[0].x, dy: sorted[0].y };
  }
  const last = sorted[sorted.length - 1];
  if (frame >= last.frame) {
    return { dx: last.x, dy: last.y };
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (frame >= k0.frame && frame <= k1.frame) {
      const span = k1.frame - k0.frame;
      if (span <= 0) return { dx: k1.x, dy: k1.y };
      const t = (frame - k0.frame) / span;
      const eased = sampleCubicBezierEase(t, k0.outEase, k1.inEase);
      return {
        dx: k0.x + (k1.x - k0.x) * eased,
        dy: k0.y + (k1.y - k0.y) * eased,
      };
    }
  }

  return { dx: 0, dy: 0 };
}

/**
 * Evaluates opacity (0..100) for a track at `frame`.
 * Returns `null` if no opacity keyframes exist on the track.
 */
export function evaluateOpacityAtFrame(
  keyframes: TimelineOpacityKey[],
  frame: number
): number | null {
  if (keyframes.length === 0) return null;
  const sorted =
    keyframes.length > 1
      ? [...keyframes].sort((a, b) => a.frame - b.frame)
      : keyframes;

  if (frame <= sorted[0].frame) {
    return clampOpacity(sorted[0].opacity);
  }
  const last = sorted[sorted.length - 1];
  if (frame >= last.frame) {
    return clampOpacity(last.opacity);
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (frame >= k0.frame && frame <= k1.frame) {
      const span = k1.frame - k0.frame;
      if (span <= 0) return clampOpacity(k1.opacity);
      const t = (frame - k0.frame) / span;
      const eased = sampleCubicBezierEase(t, k0.outEase, k1.inEase);
      return clampOpacity(k0.opacity + (k1.opacity - k0.opacity) * eased);
    }
  }

  return null;
}

function clampOpacity(val: number): number {
  return Math.max(0, Math.min(100, val));
}

export function evaluateLevelsAtFrame(
  keyframes: TimelineLevelsKey[] | undefined,
  frame: number
): LevelsEffect | null {
  if (!keyframes || keyframes.length === 0) return null;
  const sorted =
    keyframes.length > 1
      ? [...keyframes].sort((a, b) => a.frame - b.frame)
      : keyframes;

  if (frame <= sorted[0].frame) {
    return { ...sorted[0].levels };
  }
  const last = sorted[sorted.length - 1];
  if (frame >= last.frame) {
    return { ...last.levels };
  }

  let prev = sorted[0];
  let next = last;
  for (let i = 0; i < sorted.length - 1; i++) {
    if (frame >= sorted[i].frame && frame <= sorted[i + 1].frame) {
      prev = sorted[i];
      next = sorted[i + 1];
      break;
    }
  }

  const span = next.frame - prev.frame;
  if (span <= 0) return { ...prev.levels };
  const rawT = (frame - prev.frame) / span;
  const t = sampleCubicBezierEase(rawT, prev.outEase, next.inEase);
  const lerp = (a: number, b: number) => a + (b - a) * t;
  return {
    inBlack: Math.round(lerp(prev.levels.inBlack, next.levels.inBlack)),
    gamma: Math.round(lerp(prev.levels.gamma, next.levels.gamma) * 100) / 100,
    inWhite: Math.round(lerp(prev.levels.inWhite, next.levels.inWhite)),
    outBlack: Math.round(lerp(prev.levels.outBlack, next.levels.outBlack)),
    outWhite: Math.round(lerp(prev.levels.outWhite, next.levels.outWhite)),
  };
}

export function evaluateHsbAtFrame(
  keyframes: TimelineHsbKey[] | undefined,
  frame: number
): HsbEffect | null {
  if (!keyframes || keyframes.length === 0) return null;
  const sorted =
    keyframes.length > 1
      ? [...keyframes].sort((a, b) => a.frame - b.frame)
      : keyframes;

  if (frame <= sorted[0].frame) {
    return { ...sorted[0].hsb };
  }
  const last = sorted[sorted.length - 1];
  if (frame >= last.frame) {
    return { ...last.hsb };
  }

  let prev = sorted[0];
  let next = last;
  for (let i = 0; i < sorted.length - 1; i++) {
    if (frame >= sorted[i].frame && frame <= sorted[i + 1].frame) {
      prev = sorted[i];
      next = sorted[i + 1];
      break;
    }
  }

  const span = next.frame - prev.frame;
  if (span <= 0) return { ...prev.hsb };
  const rawT = (frame - prev.frame) / span;
  const t = sampleCubicBezierEase(rawT, prev.outEase, next.inEase);
  const lerp = (a: number, b: number) => Math.round(a + (b - a) * t);
  return {
    hue: lerp(prev.hsb.hue, next.hsb.hue),
    saturation: lerp(prev.hsb.saturation, next.hsb.saturation),
    brightness: lerp(prev.hsb.brightness, next.hsb.brightness),
  };
}

export function evaluateSmartTransformAtFrame(
  keyframes: TimelineSmartTransformKey[] | undefined,
  frame: number
): TimelineNodeOverride["transformOverride"] | null {
  if (!keyframes || keyframes.length === 0) return null;
  const sorted =
    keyframes.length > 1
      ? [...keyframes].sort((a, b) => a.frame - b.frame)
      : keyframes;

  if (frame <= sorted[0].frame) {
    const k = sorted[0];
    return {
      scaleX: k.scaleX,
      scaleY: k.scaleY,
      angleDeg: k.angleDeg,
      skewXDeg: k.skewXDeg,
      skewYDeg: k.skewYDeg,
    };
  }
  const last = sorted[sorted.length - 1];
  if (frame >= last.frame) {
    return {
      scaleX: last.scaleX,
      scaleY: last.scaleY,
      angleDeg: last.angleDeg,
      skewXDeg: last.skewXDeg,
      skewYDeg: last.skewYDeg,
    };
  }

  let prev = sorted[0];
  let next = last;
  for (let i = 0; i < sorted.length - 1; i++) {
    if (frame >= sorted[i].frame && frame <= sorted[i + 1].frame) {
      prev = sorted[i];
      next = sorted[i + 1];
      break;
    }
  }

  const span = next.frame - prev.frame;
  if (span <= 0) {
    return {
      scaleX: prev.scaleX,
      scaleY: prev.scaleY,
      angleDeg: prev.angleDeg,
      skewXDeg: prev.skewXDeg,
      skewYDeg: prev.skewYDeg,
    };
  }
  const rawT = (frame - prev.frame) / span;
  const t = sampleCubicBezierEase(rawT, prev.outEase, next.inEase);
  const lerp = (a: number, b: number) => a + (b - a) * t;
  return {
    scaleX: lerp(prev.scaleX, next.scaleX),
    scaleY: lerp(prev.scaleY, next.scaleY),
    angleDeg: lerp(prev.angleDeg, next.angleDeg),
    skewXDeg: lerp(prev.skewXDeg, next.skewXDeg),
    skewYDeg: lerp(prev.skewYDeg, next.skewYDeg),
  };
}

/**
 * Computes per-node non-destructive transform and opacity overrides at `timeline.currentFrame`.
 */
export function evaluateTimelineOverrides(
  timeline: TimelineData
): Map<string, TimelineNodeOverride> {
  const map = new Map<string, TimelineNodeOverride>();
  const frame = timeline.currentFrame;

  // Aggregate animated cel visibility across all animated tracks so a clone cel
  // active in another track keeps its source layer visible at this frame.
  const allAnimatedLayerIds = new Set<string>();
  const visibleAnimatedLayerIds = new Set<string>();
  for (const track of timeline.tracks) {
    if (track.cels.length === 0) continue;
    for (const cel of track.cels) {
      allAnimatedLayerIds.add(cel.layerId);
      if (
        frame >= cel.startFrame &&
        frame < cel.startFrame + Math.max(1, cel.duration)
      ) {
        visibleAnimatedLayerIds.add(cel.layerId);
      }
    }
  }
  for (const layerId of allAnimatedLayerIds) {
    if (!visibleAnimatedLayerIds.has(layerId)) {
      map.set(layerId, {
        dx: 0,
        dy: 0,
        hiddenByTimeline: true,
      });
    }
  }

  for (const track of timeline.tracks) {
    const hasT = track.keyframes.length > 0;
    const hasO = track.opacityKeyframes.length > 0;
    const hasL = Boolean(track.levelsKeyframes && track.levelsKeyframes.length > 0);
    const hasH = Boolean(track.hsbKeyframes && track.hsbKeyframes.length > 0);
    const hasST = Boolean(track.transformKeyframes && track.transformKeyframes.length > 0);
    if (!hasT && !hasO && !hasL && !hasH && !hasST) continue;

    const { dx, dy } = hasT
      ? evaluateTransformAtFrame(track.keyframes, frame)
      : { dx: 0, dy: 0 };
    const op = hasO ? evaluateOpacityAtFrame(track.opacityKeyframes, frame) : null;
    const levelsOverride = hasL
      ? evaluateLevelsAtFrame(track.levelsKeyframes, frame) ?? undefined
      : undefined;
    const hsbOverride = hasH
      ? evaluateHsbAtFrame(track.hsbKeyframes, frame) ?? undefined
      : undefined;
    const transformOverride = hasST
      ? evaluateSmartTransformAtFrame(track.transformKeyframes, frame) ?? undefined
      : undefined;

    const rdx = Math.round(dx);
    const rdy = Math.round(dy);
    const opacityOverride = op !== null ? Math.max(0, Math.min(1, op / 100)) : undefined;

    if (
      rdx !== 0 ||
      rdy !== 0 ||
      opacityOverride !== undefined ||
      levelsOverride !== undefined ||
      hsbOverride !== undefined ||
      transformOverride !== undefined
    ) {
      const prev = map.get(track.nodeId);
      map.set(track.nodeId, {
        dx: rdx,
        dy: rdy,
        opacityOverride,
        levelsOverride,
        hsbOverride,
        transformOverride,
        hiddenByTimeline: prev?.hiddenByTimeline,
      });
    }
  }

  return map;
}

export const MIN_TIMELINE_FRAMES = 24;
export const DEFAULT_PLAY_RANGE_COLOR = "#71717a";
export const CUSTOM_PLAY_RANGE_ID = "__custom__";

/**
 * Resolves the built-in resizable "Custom" play range.
 * Falls back to the full playback span (at least 2 frames) until resized.
 */
export function resolveCustomPlayRange(data: TimelineData): TimelinePlayRange {
  if (data.customRange) {
    const start = Math.max(0, Math.round(data.customRange.startFrame));
    const end = Math.max(start + 1, Math.round(data.customRange.endFrame));
    return {
      id: CUSTOM_PLAY_RANGE_ID,
      name: "Custom",
      startFrame: start,
      endFrame: end,
      color: DEFAULT_PLAY_RANGE_COLOR,
    };
  }
  const maxEnd = Math.max(1, computePlaybackEndFrame(data) - 1);
  return {
    id: CUSTOM_PLAY_RANGE_ID,
    name: "Custom",
    startFrame: 0,
    endFrame: maxEnd,
    color: DEFAULT_PLAY_RANGE_COLOR,
  };
}

/**
 * Resolves the currently active play range (built-in "Custom" or user range).
 * Returns null when "None" is active or when activeRangeId points to a missing range.
 */
export function resolveActivePlayRange(
  data: TimelineData
): TimelinePlayRange | null {
  if (!data.activeRangeId) return null;
  if (data.activeRangeId === CUSTOM_PLAY_RANGE_ID) {
    return resolveCustomPlayRange(data);
  }
  return data.playRanges?.find((r) => r.id === data.activeRangeId) ?? null;
}

/**
 * Computes the last active frame (exclusive) across all timeline tracks, cels,
 * and keyframes, falling back to `MIN_TIMELINE_FRAMES` when empty.
 */
export function computePlaybackEndFrame(data: TimelineData): number {
  let maxEnd = 0;
  for (const track of data.tracks) {
    for (const cel of track.cels) {
      const end = cel.startFrame + Math.max(1, cel.duration);
      if (end > maxEnd) maxEnd = end;
    }
    for (const key of track.keyframes) {
      if (key.frame + 1 > maxEnd) maxEnd = key.frame + 1;
    }
    for (const key of track.opacityKeyframes) {
      if (key.frame + 1 > maxEnd) maxEnd = key.frame + 1;
    }
    for (const key of track.levelsKeyframes ?? []) {
      if (key.frame + 1 > maxEnd) maxEnd = key.frame + 1;
    }
    for (const key of track.hsbKeyframes ?? []) {
      if (key.frame + 1 > maxEnd) maxEnd = key.frame + 1;
    }
  }
  return maxEnd > 0 ? maxEnd : MIN_TIMELINE_FRAMES;
}

/**
 * Returns true when the timeline contains at least one multi-frame animation span,
 * cel after frame 0, or keyframe.
 */
export function hasTimelineAnimation(data: TimelineData): boolean {
  for (const track of data.tracks) {
    if (
      track.keyframes.length > 0 ||
      track.opacityKeyframes.length > 0 ||
      (track.levelsKeyframes?.length ?? 0) > 0 ||
      (track.hsbKeyframes?.length ?? 0) > 0
    ) {
      return true;
    }
    for (const cel of track.cels) {
      if (cel.startFrame > 0 || cel.duration > 1) {
        return true;
      }
    }
    if (track.cels.length > 1) {
      return true;
    }
  }
  return false;
}

export function findTrackAtNode(
  timeline: TimelineData,
  nodeId: string
): TimelineTrack | undefined {
  return timeline.tracks.find((t) => t.nodeId === nodeId);
}

function findNodeInTree(
  nodes: DocumentNode[],
  id: string
): DocumentNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.kind === "folder") {
      const found = findNodeInTree(n.children, id);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Computes the cumulative integer timeline transform offset (dx, dy) for a node,
 * summing the node's own override and all ancestor folder overrides.
 */
export function getNodeTimelineOffset(
  nodes: DocumentNode[],
  node: DocumentNode,
  overrides?: Map<string, TimelineNodeOverride>
): { dx: number; dy: number } {
  if (!overrides || overrides.size === 0) return { dx: 0, dy: 0 };
  let dx = 0;
  let dy = 0;
  let current: DocumentNode | null = node;
  while (current) {
    const ov = overrides.get(current.id);
    if (ov) {
      dx += ov.dx;
      dy += ov.dy;
    }
    current = current.parentId ? findNodeInTree(nodes, current.parentId) : null;
  }
  return { dx, dy };
}

/**
 * Deep-clones TimelineData including all keyframe channels and play ranges.
 */
export function cloneTimelineData(data: TimelineData): TimelineData {
  return {
    version: data.version,
    fps: data.fps,
    currentFrame: data.currentFrame,
    totalFrames: data.totalFrames,
    panelOpen: Boolean(data.panelOpen),
    tracks: data.tracks.map((t) => ({
      ...t,
      cels: t.cels.map((c) => ({ ...c })),
      keyframes: t.keyframes.map((k) => ({
        ...k,
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
      opacityKeyframes: t.opacityKeyframes.map((k) => ({
        ...k,
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
      levelsKeyframes: (t.levelsKeyframes ?? []).map((k) => ({
        ...k,
        levels: { ...k.levels },
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
      hsbKeyframes: (t.hsbKeyframes ?? []).map((k) => ({
        ...k,
        hsb: { ...k.hsb },
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
      transformKeyframes: (t.transformKeyframes ?? []).map((k) => ({
        ...k,
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
    })),
    playRanges: Array.isArray(data.playRanges)
      ? data.playRanges.map((r) => ({ ...r }))
      : [],
    activeRangeId: data.activeRangeId ?? null,
    ...(data.customRange ? { customRange: { ...data.customRange } } : {}),
  };
}

function locateNodeInTree(
  nodes: DocumentNode[],
  targetId: string,
  parentId: string | null
): { parentId: string | null; index: number } | null {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.id === targetId) return { parentId, index: i };
    if (node.kind === "folder") {
      const found = locateNodeInTree(node.children, targetId, node.id);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Computes the canonical `(parentId, index)` insertion placement for a new layer or folder.
 *
 * Rules:
 * - No active node: insert at the top of the root list.
 * - Active regular folder: insert at the top inside the folder.
 * - Active animated folder: insert outside right above it so timeline cels are never shifted.
 *   (Adding frames inside an animated folder is handled explicitly via its `+` cel action.)
 * - Active cel layer inside an animated folder:
 *   - New layer: insert right after it (below in Layers / later in Timeline).
 *   - New folder: insert outside above the topmost animated ancestor folder.
 * - Active regular layer (or track layer outside animated folders): insert right above it.
 */
export function resolveNodeInsertPlacement(
  nodes: DocumentNode[],
  activeNode: DocumentNode | null,
  kind: "layer" | "folder"
): { parentId: string | null; index: number } {
  if (!activeNode) {
    return { parentId: null, index: nodes.length };
  }

  const loc = locateNodeInTree(nodes, activeNode.id, null);
  if (!loc) {
    return { parentId: null, index: nodes.length };
  }

  if (activeNode.kind === "folder") {
    if (activeNode.isAnimated) {
      return { parentId: loc.parentId, index: loc.index + 1 };
    }
    return { parentId: activeNode.id, index: activeNode.children.length };
  }

  const parent = loc.parentId ? findNodeInTree(nodes, loc.parentId) : null;
  if (parent && parent.kind === "folder" && parent.isAnimated) {
    if (kind === "layer") {
      if ((activeNode.timelineRole ?? "cel") === "cel") {
        return { parentId: parent.id, index: loc.index };
      }
      return { parentId: parent.id, index: loc.index + 1 };
    }

    // Place new folders outside the animated hierarchy to avoid implicitly animating them.
    let topAnimated: DocumentNode = parent;
    let cursorId = parent.parentId;
    while (cursorId) {
      const ancestor = findNodeInTree(nodes, cursorId);
      if (!ancestor || ancestor.kind !== "folder") break;
      if (ancestor.isAnimated) {
        topAnimated = ancestor;
      }
      cursorId = ancestor.parentId;
    }
    const topLoc = locateNodeInTree(nodes, topAnimated.id, null);
    if (topLoc) {
      return { parentId: topLoc.parentId, index: topLoc.index + 1 };
    }
  }

  return { parentId: loc.parentId, index: loc.index + 1 };
}

/**
 * Returns true if the node or any of its ancestor folders is hidden on the
 * current timeline frame.
 */
export function isNodeHiddenByTimeline(
  nodes: DocumentNode[],
  node: DocumentNode,
  overrides?: Map<string, TimelineNodeOverride>
): boolean {
  if (!overrides || overrides.size === 0) return false;
  let current: DocumentNode | null = node;
  while (current) {
    if (overrides.get(current.id)?.hiddenByTimeline) return true;
    current = current.parentId ? findNodeInTree(nodes, current.parentId) : null;
  }
  return false;
}
