import { DEFAULT_GUIDE_COLOR } from "../../core";
import type {
  BlendMode,
  DocumentNode,
  DocumentState,
  FolderNode,
  HsbEffect,
  LayerNode,
  LevelsEffect,
  MaskMode,
  ReferenceItem,
  RulerSettings,
  SerializedHistoryData,
  TimelineData,
  TimelineLayerRole,
  TimelinePlayRange,
  ViewportCamera,
} from "../../core";

interface SerializedLayer {
  kind: "layer";
  id: string;
  name: string;
  visible: boolean;
  locked?: boolean;
  alphaLocked?: boolean;
  opacity: number;
  blendMode?: BlendMode;
  maskMode?: MaskMode;
  levels?: LevelsEffect;
  hsb?: HsbEffect;
  color?: string | null;
  isAnimated?: boolean;
  timelineRole?: TimelineLayerRole;
  parentId: string | null;
  pixelsBase64: string;
  overscan?: {
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
    pixelsBase64: string;
  };
}

interface SerializedFolder {
  kind: "folder";
  id: string;
  name: string;
  visible: boolean;
  locked?: boolean;
  alphaLocked?: boolean;
  opacity: number;
  blendMode?: BlendMode;
  maskMode?: MaskMode;
  levels?: LevelsEffect;
  hsb?: HsbEffect;
  color?: string | null;
  isAnimated?: boolean;
  timelineRole?: TimelineLayerRole;
  parentId: string | null;
  expanded: boolean;
  children: SerializedNode[];
}

type SerializedNode = SerializedLayer | SerializedFolder;

interface PrymaManifestV1 {
  prymaVersion: 1;
  id: string;
  name: string;
  width: number;
  height: number;
  activeNodeId: string | null;
  primaryColor: number;
  secondaryColor: number;
  nodes: SerializedNode[];
  tabColor?: string | null;
  camera?: ViewportCamera | null;
  rulers?: RulerSettings;
  timeline?: TimelineData;
  references?: ReferenceItem[];
  history?: SerializedHistoryData;
}

export async function serializePrymaDocument(
  state: DocumentState,
  savedHistory?: SerializedHistoryData
): Promise<Uint8Array> {
  const manifest: PrymaManifestV1 = {
    prymaVersion: 1,
    id: state.id,
    name: state.name,
    width: state.width,
    height: state.height,
    activeNodeId: state.activeNodeId,
    primaryColor: state.primaryColor,
    secondaryColor: state.secondaryColor,
    nodes: state.nodes.map(serializeNode),
    tabColor: state.tabColor ?? null,
    camera: state.camera ? { ...state.camera } : null,
    rulers: {
      rulersVisible: state.rulers.rulersVisible,
      guidesVisible: state.rulers.guidesVisible,
      pixelGridMode: state.rulers.pixelGridMode,
      snapStep: state.rulers.snapStep,
      guideColor: state.rulers.guideColor,
      guideStyle: state.rulers.guideStyle,
      guideOpacity: state.rulers.guideOpacity,
      guides: state.rulers.guides.map((g) => ({ ...g })),
    },
    timeline: state.timeline,
    references: state.references.map((r) => ({ ...r })),
    history: savedHistory,
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(manifest));
  return compressGzipIfSupported(jsonBytes);
}

export async function deserializePrymaDocument(
  bytes: Uint8Array
): Promise<DocumentState> {
  const raw = await decompressGzipIfNeeded(bytes);
  const text = new TextDecoder().decode(raw);
  const parsed = JSON.parse(text) as PrymaManifestV1;

  if (parsed.prymaVersion !== 1) {
    throw new Error(`Unsupported .pryma version: ${String(parsed.prymaVersion)}`);
  }

  const expectedLen = parsed.width * parsed.height;
  return {
    id: parsed.id || crypto.randomUUID(),
    name: parsed.name || "Untitled",
    width: parsed.width,
    height: parsed.height,
    nodes: parsed.nodes.map((n) => deserializeNode(n, expectedLen)),
    activeNodeId: parsed.activeNodeId ?? null,
    selectionMask: new Uint8Array(expectedLen),
    hasSelection: false,
    selectionBounds: null,
    primaryColor: parsed.primaryColor >>> 0,
    secondaryColor: parsed.secondaryColor >>> 0,
    tabColor: typeof parsed.tabColor === "string" ? parsed.tabColor : null,
    camera: normalizeCamera(parsed.camera),
    rulers: normalizeRulerSettings(parsed.rulers),
    timeline: normalizeTimelineData(parsed.timeline),
    references: normalizeReferences(parsed.references),
    savedHistory:
      parsed.history &&
      typeof parsed.history.index === "number" &&
      Array.isArray(parsed.history.steps)
        ? parsed.history
        : undefined,
  };
}

function normalizeReferences(raw?: ReferenceItem[]): ReferenceItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ReferenceItem[] = [];
  for (const r of raw) {
    if (!r || typeof r.dataUrl !== "string") continue;
    out.push({
      id: typeof r.id === "string" && r.id ? r.id : crypto.randomUUID(),
      name: typeof r.name === "string" && r.name ? r.name : "Reference",
      dataUrl: r.dataUrl,
      naturalWidth: Number.isFinite(r.naturalWidth) ? Math.max(1, r.naturalWidth) : 100,
      naturalHeight: Number.isFinite(r.naturalHeight) ? Math.max(1, r.naturalHeight) : 100,
      placed: Boolean(r.placed),
      visible: r.visible !== false,
      x: Number.isFinite(r.x) ? r.x : 0,
      y: Number.isFinite(r.y) ? r.y : 0,
      width: Number.isFinite(r.width) ? Math.max(1, r.width) : 64,
      height: Number.isFinite(r.height) ? Math.max(1, r.height) : 64,
      angleDeg: Number.isFinite(r.angleDeg) ? r.angleDeg : 0,
      skewXDeg: Number.isFinite(r.skewXDeg) ? r.skewXDeg : 0,
      skewYDeg: Number.isFinite(r.skewYDeg) ? r.skewYDeg : 0,
      flipX: Boolean(r.flipX),
      flipY: Boolean(r.flipY),
      opacity: Number.isFinite(r.opacity) ? Math.max(0, Math.min(100, r.opacity)) : 100,
    });
  }
  return out;
}

function normalizeTimelineData(raw?: Partial<TimelineData>): TimelineData {
  return {
    version: 1,
    fps:
      typeof raw?.fps === "number" && raw.fps >= 1
        ? Math.min(120, Math.round(raw.fps))
        : 12,
    currentFrame:
      typeof raw?.currentFrame === "number" && raw.currentFrame >= 0
        ? Math.round(raw.currentFrame)
        : 0,
    totalFrames:
      typeof raw?.totalFrames === "number" && raw.totalFrames >= 1
        ? Math.max(24, Math.round(raw.totalFrames))
        : 24,
    panelOpen: Boolean(raw?.panelOpen),
    tracks: Array.isArray(raw?.tracks)
      ? raw.tracks.map((t) => ({
          ...t,
          ...(t?.onionSkin ? { onionSkin: true } : {}),
        }))
      : [],
    playRanges: Array.isArray(raw?.playRanges)
      ? raw.playRanges.map((r) => {
          const range: TimelinePlayRange = {
            id: typeof r.id === "string" && r.id ? r.id : crypto.randomUUID(),
            name: typeof r.name === "string" && r.name ? r.name : "Range",
            startFrame: Math.max(0, Math.round(Number(r.startFrame) || 0)),
            endFrame: Math.max(0, Math.round(Number(r.endFrame) || 0)),
            color: typeof r.color === "string" && r.color ? r.color : "#4f8ff7",
          };
          if (typeof r.linkedNodeId === "string" && r.linkedNodeId) {
            range.linkedNodeId = r.linkedNodeId;
          }
          if (r.locked) {
            range.locked = true;
          }
          return range;
        })
      : [],
    activeRangeId: typeof raw?.activeRangeId === "string" ? raw.activeRangeId : null,
  };
}

function normalizeCamera(raw?: Partial<ViewportCamera> | null): ViewportCamera | null {
  if (
    !raw ||
    typeof raw.panX !== "number" ||
    typeof raw.panY !== "number" ||
    typeof raw.zoom !== "number" ||
    raw.zoom <= 0
  ) {
    return null;
  }
  return {
    panX: raw.panX,
    panY: raw.panY,
    zoom: raw.zoom,
  };
}

function normalizeRulerSettings(raw?: Partial<RulerSettings>): RulerSettings {
  const validStyle =
    raw?.guideStyle === "solid" ||
    raw?.guideStyle === "dotted" ||
    raw?.guideStyle === "dashed"
      ? raw.guideStyle
      : "solid";

  const validGridMode =
    raw?.pixelGridMode === "auto" ||
    raw?.pixelGridMode === "on" ||
    raw?.pixelGridMode === "off"
      ? raw.pixelGridMode
      : "off";

  return {
    rulersVisible: raw?.rulersVisible ?? true,
    guidesVisible: raw?.guidesVisible ?? true,
    pixelGridMode: validGridMode,
    snapStep:
      typeof raw?.snapStep === "number" && raw.snapStep >= 1
        ? Math.min(256, Math.round(raw.snapStep))
        : 5,
    guideColor:
      typeof raw?.guideColor === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.guideColor)
        ? raw.guideColor
        : DEFAULT_GUIDE_COLOR,
    guideStyle: validStyle,
    guideOpacity:
      typeof raw?.guideOpacity === "number"
        ? Math.max(10, Math.min(100, Math.round(raw.guideOpacity)))
        : 85,
    guides: Array.isArray(raw?.guides)
      ? raw.guides
          .filter(
            (g) =>
              g &&
              (g.axis === "x" || g.axis === "y") &&
              typeof g.pos === "number"
          )
          .map((g) => {
            const out: RulerSettings["guides"][number] = {
              id: typeof g.id === "string" ? g.id : crypto.randomUUID(),
              axis: g.axis,
              pos: g.pos,
            };
            if (typeof g.anchorY === "number") out.anchorY = g.anchorY;
            if (typeof g.angleDeg === "number") out.angleDeg = g.angleDeg;
            if (typeof g.color === "string" && /^#[0-9a-fA-F]{6}$/.test(g.color)) {
              out.color = g.color;
            }
            if (g.style === "solid" || g.style === "dotted" || g.style === "dashed") {
              out.style = g.style;
            }
            if (typeof g.opacity === "number") {
              out.opacity = Math.max(10, Math.min(100, Math.round(g.opacity)));
            }
            return out;
          })
      : [],
  };
}

function serializeNode(node: DocumentNode): SerializedNode {
  if (node.kind === "layer") {
    return {
      kind: "layer",
      id: node.id,
      name: node.name,
      visible: node.visible,
      ...(node.locked ? { locked: true } : {}),
      ...(node.alphaLocked ? { alphaLocked: true } : {}),
      opacity: node.opacity,
      blendMode: node.blendMode,
      maskMode: node.maskMode,
      ...(node.levels ? { levels: { ...node.levels } } : {}),
      ...(node.hsb ? { hsb: { ...node.hsb } } : {}),
      color: node.color ?? null,
      isAnimated: node.isAnimated ?? false,
      timelineRole: node.timelineRole,
      parentId: node.parentId,
      pixelsBase64: uint32ToBase64(node.pixels),
      ...(node.overscan
        ? {
            overscan: {
              offsetX: node.overscan.offsetX,
              offsetY: node.overscan.offsetY,
              width: node.overscan.width,
              height: node.overscan.height,
              pixelsBase64: uint32ToBase64(node.overscan.pixels),
            },
          }
        : {}),
    };
  }
  return {
    kind: "folder",
    id: node.id,
    name: node.name,
    visible: node.visible,
    ...(node.locked ? { locked: true } : {}),
    ...(node.alphaLocked ? { alphaLocked: true } : {}),
    opacity: node.opacity,
    blendMode: node.blendMode,
    maskMode: node.maskMode,
    ...(node.levels ? { levels: { ...node.levels } } : {}),
    ...(node.hsb ? { hsb: { ...node.hsb } } : {}),
    color: node.color ?? null,
    isAnimated: node.isAnimated ?? false,
    parentId: node.parentId,
    expanded: node.expanded,
    children: node.children.map(serializeNode),
  };
}

function deserializeNode(
  node: SerializedNode,
  expectedPixelLen: number
): DocumentNode {
  const color = typeof node.color === "string" ? node.color : null;
  const isAnimated = Boolean(node.isAnimated);
  const timelineRole: TimelineLayerRole | undefined =
    node.timelineRole === "track" ||
    node.timelineRole === "ignore" ||
    node.timelineRole === "cel"
      ? node.timelineRole
      : undefined;
  if (node.kind === "layer") {
    const pixels = base64ToUint32(node.pixelsBase64, expectedPixelLen);
    const layer: LayerNode = {
      kind: "layer",
      id: node.id,
      name: node.name,
      visible: node.visible,
      ...(node.locked ? { locked: true } : {}),
      ...(node.alphaLocked ? { alphaLocked: true } : {}),
      opacity: node.opacity,
      blendMode: node.blendMode ?? "normal",
      maskMode: node.maskMode ?? "normal",
      ...(node.levels ? { levels: { ...node.levels } } : {}),
      ...(node.hsb ? { hsb: { ...node.hsb } } : {}),
      color,
      isAnimated,
      timelineRole,
      parentId: node.parentId,
      pixels,
      ...(node.overscan &&
      typeof node.overscan.width === "number" &&
      typeof node.overscan.height === "number" &&
      node.overscan.width > 0 &&
      node.overscan.height > 0 &&
      typeof node.overscan.pixelsBase64 === "string"
        ? {
            overscan: {
              offsetX: Math.round(node.overscan.offsetX || 0),
              offsetY: Math.round(node.overscan.offsetY || 0),
              width: Math.round(node.overscan.width),
              height: Math.round(node.overscan.height),
              pixels: base64ToUint32(
                node.overscan.pixelsBase64,
                Math.round(node.overscan.width) * Math.round(node.overscan.height)
              ),
            },
          }
        : {}),
    };
    return layer;
  }

  const folder: FolderNode = {
    kind: "folder",
    id: node.id,
    name: node.name,
    visible: node.visible,
    ...(node.locked ? { locked: true } : {}),
    ...(node.alphaLocked ? { alphaLocked: true } : {}),
    opacity: node.opacity,
    blendMode: node.blendMode ?? "pass-through",
    maskMode: node.maskMode ?? "normal",
    ...(node.levels ? { levels: { ...node.levels } } : {}),
    ...(node.hsb ? { hsb: { ...node.hsb } } : {}),
    color,
    isAnimated,
    parentId: node.parentId,
    expanded: node.expanded,
    children: node.children.map((c) => deserializeNode(c, expectedPixelLen)),
  };
  return folder;
}

function uint32ToBase64(arr: Uint32Array): string {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint32(b64: string, expectedLen: number): Uint32Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new Uint32Array(
    bytes.buffer,
    bytes.byteOffset,
    Math.floor(bytes.byteLength / 4)
  );
  const out = new Uint32Array(expectedLen);
  out.set(view.subarray(0, expectedLen));
  return out;
}

async function compressGzipIfSupported(data: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === "undefined") {
    return data;
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream("gzip"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

async function decompressGzipIfNeeded(data: Uint8Array): Promise<Uint8Array> {
  const isGzip = data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b;
  if (!isGzip || typeof DecompressionStream === "undefined") {
    return data;
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}
