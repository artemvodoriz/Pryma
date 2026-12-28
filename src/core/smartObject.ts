import {
  buildCrispStructure,
  type CrispStructure,
} from "./crispResample";
import {
  buildRotSpriteBuffer,
  resampleSmartBuffer,
  type RotSpriteBuffer,
} from "./resample";
import {
  cloneSmartCornerQuad,
  cloneWarpMesh,
  normalizeSmartCornerQuad,
  normalizeWarpMeshData,
} from "./transformDeform";
import type {
  DocumentNode,
  LayerNode,
  LayerOverscan,
  SmartCornerQuad,
  SmartObjectInstance,
  SmartObjectPlayRangeMeta,
  SmartObjectSampler,
  SmartObjectSource,
  TimelineCel,
  WarpMeshData,
} from "./types";

export const MAX_SMART_OBJECT_DEPTH = 8;

export const VALID_SMART_SAMPLERS: readonly SmartObjectSampler[] = [
  "crisp",
  "rotsprite",
  "nearest",
  "bilinear",
  "bicubic",
] as const;

export const SMART_SAMPLER_LABELS: Record<SmartObjectSampler, string> = {
  crisp: "Crisp",
  rotsprite: "RotSprite",
  nearest: "Nearest",
  bilinear: "Bilinear",
  bicubic: "Bicubic",
};

export function isSmartObjectLayer(
  node: DocumentNode | null | undefined
): node is LayerNode & { smart: SmartObjectInstance } {
  return Boolean(node && node.kind === "layer" && node.smart);
}

export function cloneSmartObjectPlayRangeMeta(
  range: SmartObjectPlayRangeMeta
): SmartObjectPlayRangeMeta {
  return {
    id: range.id,
    name: range.name,
    startFrame: range.startFrame,
    endFrame: range.endFrame,
    color: range.color,
  };
}

export function cloneSmartObjectSource(src: SmartObjectSource): SmartObjectSource {
  return {
    ...src,
    playRanges: src.playRanges.map(cloneSmartObjectPlayRangeMeta),
    prymaBytes: src.prymaBytes ? new Uint8Array(src.prymaBytes) : undefined,
  };
}

export function cloneSmartObjectInstance(
  inst: SmartObjectInstance
): SmartObjectInstance {
  const out: SmartObjectInstance = {
    sourceId: inst.sourceId,
    x: inst.x,
    y: inst.y,
    scaleX: inst.scaleX,
    scaleY: inst.scaleY,
    angleDeg: inst.angleDeg,
    skewXDeg: inst.skewXDeg,
    skewYDeg: inst.skewYDeg,
    flipX: inst.flipX,
    flipY: inst.flipY,
    anchorX: inst.anchorX,
    anchorY: inst.anchorY,
    sampler: inst.sampler,
    mode: inst.mode,
    freezeFrame: inst.freezeFrame,
    sourceRangeId: inst.sourceRangeId,
    fpsMode: inst.fpsMode,
  };
  if (inst.quad) out.quad = cloneSmartCornerQuad(inst.quad);
  if (inst.warp) out.warp = cloneWarpMesh(inst.warp);
  return out;
}

export function normalizeSmartObjectSampler(
  sampler: unknown
): SmartObjectSampler {
  if (
    sampler === "crisp" ||
    sampler === "nearest" ||
    sampler === "rotsprite" ||
    sampler === "bilinear" ||
    sampler === "bicubic"
  ) {
    return sampler;
  }
  return "crisp";
}

export function createDefaultSmartObjectInstance(
  source: Pick<
    SmartObjectSource,
    "id" | "naturalWidth" | "naturalHeight" | "frameCount"
  >,
  canvasW: number,
  canvasH: number,
  sampler: SmartObjectSampler = "crisp"
): SmartObjectInstance {
  return {
    sourceId: source.id,
    x: Math.round(canvasW / 2),
    y: Math.round(canvasH / 2),
    scaleX: 1,
    scaleY: 1,
    angleDeg: 0,
    skewXDeg: 0,
    skewYDeg: 0,
    flipX: false,
    flipY: false,
    anchorX: 0.5,
    anchorY: 0.5,
    sampler,
    mode: source.frameCount > 1 ? "animated" : "freeze",
    freezeFrame: 0,
    sourceRangeId: null,
    fpsMode: "match-frames",
  };
}

export function normalizeSmartObjectInstance(
  raw: Partial<SmartObjectInstance> & { sourceId: string }
): SmartObjectInstance {
  const out: SmartObjectInstance = {
    sourceId: raw.sourceId,
    x: typeof raw.x === "number" && Number.isFinite(raw.x) ? raw.x : 0,
    y: typeof raw.y === "number" && Number.isFinite(raw.y) ? raw.y : 0,
    scaleX:
      typeof raw.scaleX === "number" && Number.isFinite(raw.scaleX) && raw.scaleX > 0
        ? raw.scaleX
        : 1,
    scaleY:
      typeof raw.scaleY === "number" && Number.isFinite(raw.scaleY) && raw.scaleY > 0
        ? raw.scaleY
        : 1,
    angleDeg:
      typeof raw.angleDeg === "number" && Number.isFinite(raw.angleDeg)
        ? raw.angleDeg
        : 0,
    skewXDeg:
      typeof raw.skewXDeg === "number" && Number.isFinite(raw.skewXDeg)
        ? raw.skewXDeg
        : 0,
    skewYDeg:
      typeof raw.skewYDeg === "number" && Number.isFinite(raw.skewYDeg)
        ? raw.skewYDeg
        : 0,
    flipX: Boolean(raw.flipX),
    flipY: Boolean(raw.flipY),
    anchorX:
      typeof raw.anchorX === "number" && Number.isFinite(raw.anchorX)
        ? Math.max(0, Math.min(1, raw.anchorX))
        : 0.5,
    anchorY:
      typeof raw.anchorY === "number" && Number.isFinite(raw.anchorY)
        ? Math.max(0, Math.min(1, raw.anchorY))
        : 0.5,
    sampler: normalizeSmartObjectSampler(raw.sampler),
    mode: raw.mode === "animated" ? "animated" : "freeze",
    freezeFrame:
      typeof raw.freezeFrame === "number" && Number.isFinite(raw.freezeFrame)
        ? Math.max(0, Math.floor(raw.freezeFrame))
        : 0,
    sourceRangeId: typeof raw.sourceRangeId === "string" ? raw.sourceRangeId : null,
    fpsMode: raw.fpsMode === "sync-fps" ? "sync-fps" : "match-frames",
  };
  const quad = normalizeSmartCornerQuad(raw.quad);
  const warp = normalizeWarpMeshData(raw.warp);
  if (warp) out.warp = warp;
  else if (quad) out.quad = quad;
  return out;
}

export interface SmartObjectFrameBounds {
  /** Inclusive 0-based start frame inside the source document. */
  startFrame: number;
  /** Inclusive 0-based end frame inside the source document. */
  endFrame: number;
  /** Number of source frames in the active range (`endFrame - startFrame + 1`). */
  sourceLength: number;
  /** Maximum clip duration in parent timeline frames (respects `fpsMode`). */
  maxParentDuration: number;
  /** True when the configured `sourceRangeId` no longer exists in the source. */
  missingRange: boolean;
}

/**
 * Resolves the active source frame window (All Frames or selected Play Range)
 * and the maximum allowed duration of an animated Smart Object clip on the
 * parent timeline.
 */
export function resolveSmartObjectFrameBounds(
  source: Pick<SmartObjectSource, "frameCount" | "fps" | "playRanges">,
  inst: Pick<SmartObjectInstance, "sourceRangeId" | "fpsMode">,
  parentFps: number
): SmartObjectFrameBounds {
  const total = Math.max(1, Math.floor(source.frameCount || 1));
  let startFrame = 0;
  let endFrame = total - 1;
  let missingRange = false;

  if (inst.sourceRangeId) {
    const range = source.playRanges.find((r) => r.id === inst.sourceRangeId);
    if (range) {
      startFrame = Math.max(0, Math.min(total - 1, Math.floor(range.startFrame)));
      endFrame = Math.max(startFrame, Math.min(total - 1, Math.floor(range.endFrame)));
    } else {
      missingRange = true;
    }
  }

  const sourceLength = Math.max(1, endFrame - startFrame + 1);
  let maxParentDuration = sourceLength;
  if (inst.fpsMode === "sync-fps") {
    const srcFps = Math.max(1, source.fps || 12);
    const dstFps = Math.max(1, parentFps || 12);
    maxParentDuration = Math.max(1, Math.round((sourceLength * dstFps) / srcFps));
  }

  return {
    startFrame,
    endFrame,
    sourceLength,
    maxParentDuration,
    missingRange,
  };
}

/**
 * Resolves the exact 0-based source frame index to display for a Smart Object
 * instance at `parentFrame`, honoring `freeze`, `sourceRangeId`,
 * `sourceStartFrame` (left-trim), and `fpsMode`.
 */
export function resolveSmartObjectSourceFrame(
  source: Pick<SmartObjectSource, "frameCount" | "fps" | "playRanges">,
  inst: Pick<SmartObjectInstance, "mode" | "freezeFrame" | "sourceRangeId" | "fpsMode">,
  cel: Pick<TimelineCel, "startFrame" | "duration" | "sourceStartFrame"> | null,
  parentFrame: number,
  parentFps: number
): number {
  const total = Math.max(1, Math.floor(source.frameCount || 1));
  if (inst.mode === "freeze" || total <= 1) {
    return Math.max(0, Math.min(total - 1, Math.floor(inst.freezeFrame || 0)));
  }

  const bounds = resolveSmartObjectFrameBounds(source, inst, parentFps);
  if (!cel) {
    return bounds.startFrame;
  }

  const localParentOffset = Math.max(0, Math.floor(parentFrame - cel.startFrame));
  const inOffset = Math.max(0, Math.floor(cel.sourceStartFrame ?? 0));
  const combinedParentOffset = inOffset + localParentOffset;

  let sourceOffset = combinedParentOffset;
  if (inst.fpsMode === "sync-fps") {
    const srcFps = Math.max(1, source.fps || 12);
    const dstFps = Math.max(1, parentFps || 12);
    sourceOffset = Math.floor((combinedParentOffset * srcFps) / dstFps);
  }

  const clampedOffset = Math.max(0, Math.min(bounds.sourceLength - 1, sourceOffset));
  return bounds.startFrame + clampedOffset;
}

/**
 * Collects all layer node IDs inside `nodes` that reference `sourceId`.
 */
export function collectSmartSourceInstanceIds(
  nodes: DocumentNode[],
  sourceId: string,
  out: string[] = []
): string[] {
  for (const node of nodes) {
    if (node.kind === "folder") {
      collectSmartSourceInstanceIds(node.children, sourceId, out);
    } else if (node.smart?.sourceId === sourceId) {
      out.push(node.id);
    }
  }
  return out;
}

export function countSmartSourceInstances(
  nodes: DocumentNode[],
  sourceId: string
): number {
  return collectSmartSourceInstanceIds(nodes, sourceId).length;
}

export function isSmartSourceShared(
  nodes: DocumentNode[],
  sourceId: string
): boolean {
  return countSmartSourceInstances(nodes, sourceId) > 1;
}

/**
 * Returns all `sourceId` values still referenced by at least one layer node.
 */
export function collectUsedSmartSourceIds(
  nodes: DocumentNode[],
  out: Set<string> = new Set()
): Set<string> {
  for (const node of nodes) {
    if (node.kind === "folder") {
      collectUsedSmartSourceIds(node.children, out);
    } else if (node.smart?.sourceId) {
      out.add(node.smart.sourceId);
    }
  }
  return out;
}

/**
 * Formats byte sizes compactly for the Smart Object inspector.
 */
export function formatSmartByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface SmartObjectTransformOverride {
  scaleX?: number;
  scaleY?: number;
  angleDeg?: number;
  skewXDeg?: number;
  skewYDeg?: number;
  quad?: SmartCornerQuad;
  warp?: WarpMeshData;
}

function serializeQuadKey(q?: SmartCornerQuad): string {
  if (!q) return "";
  return `${q.nw.x.toFixed(4)},${q.nw.y.toFixed(4)},${q.ne.x.toFixed(4)},${q.ne.y.toFixed(4)},${q.se.x.toFixed(4)},${q.se.y.toFixed(4)},${q.sw.x.toFixed(4)},${q.sw.y.toFixed(4)}`;
}

function serializeWarpKey(w?: WarpMeshData): string {
  if (!w) return "";
  const parts: string[] = [`${w.cols}x${w.rows}`];
  for (const n of w.nodes) {
    parts.push(
      `${n.x.toFixed(4)},${n.y.toFixed(4)}` +
        (n.inX ? `,iX${n.inX.x.toFixed(3)}:${n.inX.y.toFixed(3)}` : "") +
        (n.outX ? `,oX${n.outX.x.toFixed(3)}:${n.outX.y.toFixed(3)}` : "") +
        (n.inY ? `,iY${n.inY.x.toFixed(3)}:${n.inY.y.toFixed(3)}` : "") +
        (n.outY ? `,oY${n.outY.x.toFixed(3)}:${n.outY.y.toFixed(3)}` : "")
    );
  }
  return parts.join(";");
}

export function buildSmartTransformCacheKey(
  inst: SmartObjectInstance,
  frameIndex: number,
  sourceUpdatedAt: number,
  canvasW: number,
  canvasH: number,
  dx = 0,
  dy = 0,
  override?: SmartObjectTransformOverride,
  srcW = 0,
  srcH = 0
): string {
  const sx = override?.scaleX ?? inst.scaleX;
  const sy = override?.scaleY ?? inst.scaleY;
  const ang = override?.angleDeg ?? inst.angleDeg;
  const skx = override?.skewXDeg ?? inst.skewXDeg;
  const sky = override?.skewYDeg ?? inst.skewYDeg;
  const quad = override?.quad ?? inst.quad;
  const warp = override?.warp ?? inst.warp;
  return [
    inst.sourceId,
    sourceUpdatedAt,
    frameIndex,
    srcW,
    srcH,
    canvasW,
    canvasH,
    (inst.x + dx).toFixed(2),
    (inst.y + dy).toFixed(2),
    sx.toFixed(4),
    sy.toFixed(4),
    ang.toFixed(2),
    skx.toFixed(2),
    sky.toFixed(2),
    inst.flipX ? 1 : 0,
    inst.flipY ? 1 : 0,
    inst.anchorX.toFixed(3),
    inst.anchorY.toFixed(3),
    inst.sampler,
    warp ? `W:${serializeWarpKey(warp)}` : quad ? `Q:${serializeQuadKey(quad)}` : "",
  ].join("|");
}

export interface CachedSourceFrame {
  pixels: Uint32Array;
  width: number;
  height: number;
  rotSprite?: RotSpriteBuffer;
  crisp?: CrispStructure;
}

/**
 * Bounded LRU cache for decoded Smart Object source frames and their optional
 * RotSprite / Crisp precomputed buffers.
 */
export class SmartObjectFrameCache {
  private readonly map = new Map<string, CachedSourceFrame>();

  constructor(private readonly maxEntries = 64) {}

  private key(sourceId: string, updatedAt: number, frameIndex: number): string {
    return `${sourceId}|${updatedAt}|${frameIndex}`;
  }

  get(
    sourceId: string,
    updatedAt: number,
    frameIndex: number
  ): CachedSourceFrame | undefined {
    const k = this.key(sourceId, updatedAt, frameIndex);
    const hit = this.map.get(k);
    if (!hit) return undefined;
    this.map.delete(k);
    this.map.set(k, hit);
    return hit;
  }

  set(
    sourceId: string,
    updatedAt: number,
    frameIndex: number,
    frame: CachedSourceFrame
  ): void {
    const k = this.key(sourceId, updatedAt, frameIndex);
    if (this.map.has(k)) this.map.delete(k);
    this.map.set(k, frame);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  ensureRotSprite(frame: CachedSourceFrame): RotSpriteBuffer {
    if (!frame.rotSprite) {
      frame.rotSprite = buildRotSpriteBuffer(frame.pixels, frame.width, frame.height);
    }
    return frame.rotSprite;
  }

  ensureCrisp(frame: CachedSourceFrame): CrispStructure {
    if (!frame.crisp) {
      frame.crisp = buildCrispStructure(frame.pixels, frame.width, frame.height);
    }
    return frame.crisp;
  }

  invalidateSource(sourceId: string): void {
    const prefix = `${sourceId}|`;
    for (const key of Array.from(this.map.keys())) {
      if (key.startsWith(prefix)) this.map.delete(key);
    }
  }

  clear(): void {
    this.map.clear();
  }
}

export interface CachedSmartRender {
  pixels: Uint32Array;
  overscan?: LayerOverscan;
}

/**
 * Bounded LRU cache for resampled Smart Object layer outputs so playback and
 * timeline scrubbing stay responsive across repeated frames.
 */
export class SmartObjectRenderCache {
  private readonly map = new Map<string, CachedSmartRender>();

  constructor(private readonly maxEntries = 96) {}

  get(key: string): CachedSmartRender | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  set(key: string, value: CachedSmartRender): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  render(
    frame: CachedSourceFrame,
    frameCache: SmartObjectFrameCache,
    source: SmartObjectSource,
    inst: SmartObjectInstance,
    frameIndex: number,
    canvasW: number,
    canvasH: number,
    override?: SmartObjectTransformOverride
  ): CachedSmartRender {
    const key = buildSmartTransformCacheKey(
      inst,
      frameIndex,
      source.updatedAt,
      canvasW,
      canvasH,
      0,
      0,
      override,
      frame.width,
      frame.height
    );
    const hit = this.get(key);
    if (hit) return hit;

    const rotBuf =
      inst.sampler === "rotsprite" ? frameCache.ensureRotSprite(frame) : undefined;
    const crispBuf =
      inst.sampler === "crisp" ? frameCache.ensureCrisp(frame) : undefined;

    const rendered = resampleSmartBuffer(
      frame.pixels,
      frame.width,
      frame.height,
      canvasW,
      canvasH,
      {
        x: inst.x,
        y: inst.y,
        scaleX: override?.scaleX ?? inst.scaleX,
        scaleY: override?.scaleY ?? inst.scaleY,
        angleDeg: override?.angleDeg ?? inst.angleDeg,
        skewXDeg: override?.skewXDeg ?? inst.skewXDeg,
        skewYDeg: override?.skewYDeg ?? inst.skewYDeg,
        flipX: inst.flipX,
        flipY: inst.flipY,
        anchorX: inst.anchorX,
        anchorY: inst.anchorY,
        sampler: inst.sampler,
        quad: override?.quad ?? inst.quad,
        warp: override?.warp ?? inst.warp,
      },
      rotBuf,
      crispBuf
    );
    this.set(key, rendered);
    return rendered;
  }

  invalidateSource(sourceId: string): void {
    const prefix = `${sourceId}|`;
    for (const key of Array.from(this.map.keys())) {
      if (key.startsWith(prefix)) this.map.delete(key);
    }
  }

  clear(): void {
    this.map.clear();
  }
}

/**
 * Computes a relative path from `fromFilePath`'s directory to `targetFilePath`.
 * Returns `undefined` when paths are on different roots/drives.
 */
export function computeRelativePath(
  fromFilePath: string,
  targetFilePath: string
): string | undefined {
  const norm = (p: string): string => p.replace(/\\/g, "/");
  const fromParts = norm(fromFilePath).split("/");
  fromParts.pop(); // drop filename
  const targetParts = norm(targetFilePath).split("/");

  // Require matching root (empty leading element on POSIX, or matching drive letter on Windows)
  if (fromParts.length === 0 || targetParts.length === 0) return undefined;
  if (fromParts[0].toLowerCase() !== targetParts[0].toLowerCase()) {
    return undefined;
  }

  let common = 0;
  while (
    common < fromParts.length &&
    common < targetParts.length &&
    fromParts[common] === targetParts[common]
  ) {
    common++;
  }

  const ups = new Array(Math.max(0, fromParts.length - common)).fill("..");
  const rest = targetParts.slice(common);
  const rel = [...ups, ...rest].join("/");
  return rel || undefined;
}

/**
 * Resolves a relative path against `baseFilePath`'s directory.
 */
export function resolveRelativePath(
  baseFilePath: string,
  relativePath: string
): string {
  const norm = (p: string): string => p.replace(/\\/g, "/");
  const baseParts = norm(baseFilePath).split("/");
  baseParts.pop();
  const relParts = norm(relativePath).split("/");

  for (const part of relParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (baseParts.length > 1 || (baseParts.length === 1 && baseParts[0] !== "")) {
        baseParts.pop();
      }
    } else {
      baseParts.push(part);
    }
  }
  return baseParts.join("/");
}
