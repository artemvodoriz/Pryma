import {
  DEFAULT_GUIDE_COLOR,
  VALID_SYMMETRY_PRESETS,
  cloneExportCropZone,
  cloneExportZoneSettings,
  cloneFxList,
  cloneSmartObjectInstance,
  compressBytes,
  decodePixelBlob,
  decompressBytes,
  detectCompressionMethod,
  encodePixelBlob,
  hashUint32Array,
  migrateLegacyFx,
  normalizeColorHistory,
  normalizeExportCropZone,
  normalizeExportZoneSettings,
  normalizeGoldenGuideSettings,
  normalizeGridGuidelineDiag,
  normalizeGridGuidelineMode,
  normalizeGridGuidelineSteps,
  normalizeShapeLayerData,
  normalizeSmartObjectInstance,
  normalizeTextLayerData,
  normalizeTiledMode,
  normalizeTiledOpacity,
  rasterizeShapeLayerData,
  collectUsedSmartSourceIds,
  uint32ArraysEqual,
  type CompressedPixelBlob,
} from "../../core";
import type {
  BlendMode,
  DocumentNode,
  DocumentState,
  ExportCropZone,
  ExportZoneSettings,
  FolderNode,
  HsbEffect,
  LayerFxItem,
  LayerNode,
  LevelsEffect,
  MaskMode,
  ReferenceItem,
  RulerSettings,
  SerializedHistoryData,
  ShapeLayerData,
  SmartObjectFormat,
  SmartObjectInstance,
  SmartObjectPlayRangeMeta,
  SmartObjectSource,
  SmartObjectStatus,
  SymmetryPreset,
  SymmetrySource,
  SymmetryState,
  TextLayerData,
  TimelineData,
  TimelineLayerRole,
  TimelinePlayRange,
  ViewportCamera,
} from "../../core";

interface SerializedSmartSource {
  id: string;
  name: string;
  kind: "embedded" | "linked";
  format: SmartObjectFormat;
  naturalWidth: number;
  naturalHeight: number;
  frameCount: number;
  fps: number;
  playRanges: SmartObjectPlayRangeMeta[];
  updatedAt: number;
  prymaAssetId?: number;
  byteLength?: number;
  relativePath?: string;
  absolutePath?: string;
  lastModifiedMs?: number;
  fileSize?: number;
  status?: SmartObjectStatus;
  errorMessage?: string;
}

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
  fx?: LayerFxItem[];
  cropZone?: ExportCropZone;
  shape?: ShapeLayerData;
  text?: TextLayerData;
  smart?: SmartObjectInstance;
  color?: string | null;
  isAnimated?: boolean;
  timelineRole?: TimelineLayerRole;
  parentId: string | null;
  pixelsBase64?: string;
  pixelsBlobId?: number;
  overscan?: {
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
    pixelsBase64?: string;
    pixelsBlobId?: number;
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
  fx?: LayerFxItem[];
  cropZone?: ExportCropZone;
  shape?: ShapeLayerData;
  color?: string | null;
  isAnimated?: boolean;
  timelineRole?: TimelineLayerRole;
  parentId: string | null;
  expanded: boolean;
  children: SerializedNode[];
}

type SerializedNode = SerializedLayer | SerializedFolder;

interface PrymaManifestV1 {
  prymaVersion: 1 | 2;
  id: string;
  name: string;
  width: number;
  height: number;
  activeNodeId: string | null;
  primaryColor: number;
  secondaryColor: number;
  colorHistory?: number[];
  nodes: SerializedNode[];
  tabColor?: string | null;
  camera?: ViewportCamera | null;
  rulers?: RulerSettings;
  timeline?: TimelineData;
  references?: ReferenceItem[];
  symmetry?: SymmetryState;
  fullCanvasExport?: ExportZoneSettings;
  smartSources?: Record<string, SerializedSmartSource>;
  history?: SerializedHistoryData;
}

const PRYM_MAGIC_0 = 0x50; // 'P'
const PRYM_MAGIC_1 = 0x52; // 'R'
const PRYM_MAGIC_2 = 0x59; // 'Y'
const PRYM_MAGIC_3 = 0x4d; // 'M'
const PRYM_VERSION_2 = 2;
const PRYM_FLAG_SMART_SOURCES = 0x01;
const SMRT_MAGIC_0 = 0x53; // 'S'
const SMRT_MAGIC_1 = 0x4d; // 'M'
const SMRT_MAGIC_2 = 0x52; // 'R'
const SMRT_MAGIC_3 = 0x54; // 'T'

interface BlobEntry {
  pixels?: Uint32Array;
  precompressed?: CompressedPixelBlob;
  width: number;
  height: number;
  hash: number;
}

function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

class BlobPool {
  readonly entries: BlobEntry[] = [];
  private readonly buckets = new Map<number, number[]>();

  register(pixels: Uint32Array, width: number, height: number): number {
    const hash = hashUint32Array(pixels);
    const bucket = this.buckets.get(hash);
    if (bucket) {
      for (const idx of bucket) {
        const existing = this.entries[idx];
        if (
          existing.pixels &&
          existing.width === width &&
          existing.height === height &&
          uint32ArraysEqual(existing.pixels, pixels)
        ) {
          return idx;
        }
      }
    }
    const id = this.entries.length;
    this.entries.push({ pixels, width, height, hash });
    if (bucket) {
      bucket.push(id);
    } else {
      this.buckets.set(hash, [id]);
    }
    return id;
  }

  registerPrecompressed(blob: CompressedPixelBlob): number {
    const bucket = this.buckets.get(blob.hash);
    if (bucket) {
      for (const idx of bucket) {
        const existing = this.entries[idx];
        if (
          existing.precompressed &&
          existing.precompressed.origW === blob.origW &&
          existing.precompressed.origH === blob.origH &&
          existing.precompressed.trimX === blob.trimX &&
          existing.precompressed.trimY === blob.trimY &&
          existing.precompressed.trimW === blob.trimW &&
          existing.precompressed.trimH === blob.trimH &&
          existing.precompressed.filterType === blob.filterType &&
          existing.precompressed.compMethod === blob.compMethod &&
          uint8ArraysEqual(existing.precompressed.compressed, blob.compressed)
        ) {
          return idx;
        }
      }
    }
    const id = this.entries.length;
    this.entries.push({
      precompressed: blob,
      width: blob.origW,
      height: blob.origH,
      hash: blob.hash,
    });
    if (bucket) {
      bucket.push(id);
    } else {
      this.buckets.set(blob.hash, [id]);
    }
    return id;
  }
}

function resolvePixelsFromHistoryRef(
  pixels?: Uint32Array,
  b64?: string
): Uint32Array {
  if (pixels) return pixels;
  if (b64) return base64ToUint32(b64, Math.floor((b64.length * 3) / 4 / 4));
  return new Uint32Array(0);
}

function registerHistoryBuffer(
  pool: BlobPool,
  width: number,
  height: number,
  compressed?: CompressedPixelBlob,
  pixels?: Uint32Array,
  b64?: string
): number {
  if (compressed) {
    return pool.registerPrecompressed(compressed);
  }
  return pool.register(resolvePixelsFromHistoryRef(pixels, b64), width, height);
}

function externalizeHistory(
  history: SerializedHistoryData | undefined,
  pool: BlobPool
): SerializedHistoryData | undefined {
  if (!history) return undefined;
  return {
    index: history.index,
    steps: history.steps.map((step) => ({
      id: step.id,
      label: step.label,
      ...(step.timeline ? { timeline: step.timeline } : {}),
      ...(step.pixelDiffs
        ? {
            pixelDiffs: step.pixelDiffs.map((d) => ({
              layerId: d.layerId,
              rect: d.rect,
              beforeBlobId: registerHistoryBuffer(
                pool,
                d.rect.w,
                d.rect.h,
                d.beforeCompressed,
                d.beforePixels,
                d.beforeBase64
              ),
              afterBlobId: registerHistoryBuffer(
                pool,
                d.rect.w,
                d.rect.h,
                d.afterCompressed,
                d.afterPixels,
                d.afterBase64
              ),
            })),
          }
        : {}),
      ...(step.overscanDiffs
        ? {
            overscanDiffs: step.overscanDiffs.map((od) => ({
              layerId: od.layerId,
              before: od.before
                ? {
                    offsetX: od.before.offsetX,
                    offsetY: od.before.offsetY,
                    width: od.before.width,
                    height: od.before.height,
                    blobId: registerHistoryBuffer(
                      pool,
                      od.before.width,
                      od.before.height,
                      od.before.compressed,
                      od.before.pixels,
                      od.before.pixelsBase64
                    ),
                  }
                : null,
              after: od.after
                ? {
                    offsetX: od.after.offsetX,
                    offsetY: od.after.offsetY,
                    width: od.after.width,
                    height: od.after.height,
                    blobId: registerHistoryBuffer(
                      pool,
                      od.after.width,
                      od.after.height,
                      od.after.compressed,
                      od.after.pixels,
                      od.after.pixelsBase64
                    ),
                  }
                : null,
            })),
          }
        : {}),
      ...(step.structure
        ? {
            structure: {
              before: {
                width: step.structure.before.width,
                height: step.structure.before.height,
                activeNodeId: step.structure.before.activeNodeId,
                tree: step.structure.before.tree,
                layers: step.structure.before.layers.map((l) => ({
                  id: l.id,
                  blobId: registerHistoryBuffer(
                    pool,
                    step.structure!.before.width,
                    step.structure!.before.height,
                    l.compressed,
                    l.pixels,
                    l.pixelsBase64
                  ),
                  overscan: l.overscan
                    ? {
                        offsetX: l.overscan.offsetX,
                        offsetY: l.overscan.offsetY,
                        width: l.overscan.width,
                        height: l.overscan.height,
                        blobId: registerHistoryBuffer(
                          pool,
                          l.overscan.width,
                          l.overscan.height,
                          l.overscan.compressed,
                          l.overscan.pixels,
                          l.overscan.pixelsBase64
                        ),
                      }
                    : null,
                })),
              },
              after: {
                width: step.structure.after.width,
                height: step.structure.after.height,
                activeNodeId: step.structure.after.activeNodeId,
                tree: step.structure.after.tree,
                layers: step.structure.after.layers.map((l) => ({
                  id: l.id,
                  blobId: registerHistoryBuffer(
                    pool,
                    step.structure!.after.width,
                    step.structure!.after.height,
                    l.compressed,
                    l.pixels,
                    l.pixelsBase64
                  ),
                  overscan: l.overscan
                    ? {
                        offsetX: l.overscan.offsetX,
                        offsetY: l.overscan.offsetY,
                        width: l.overscan.width,
                        height: l.overscan.height,
                        blobId: registerHistoryBuffer(
                          pool,
                          l.overscan.width,
                          l.overscan.height,
                          l.overscan.compressed,
                          l.overscan.pixels,
                          l.overscan.pixelsBase64
                        ),
                      }
                    : null,
                })),
              },
            },
          }
        : {}),
    })),
  };
}

function restoreHistoryFromBlobs(
  history: SerializedHistoryData | undefined,
  blobs: Uint32Array[]
): SerializedHistoryData | undefined {
  if (!history) return undefined;
  const pickBlob = (id?: number, b64?: string): Uint32Array => {
    if (typeof id === "number" && blobs[id]) return blobs[id];
    if (b64) return base64ToUint32(b64, Math.floor((b64.length * 3) / 4 / 4));
    return new Uint32Array(0);
  };
  return {
    index: history.index,
    steps: history.steps.map((step) => ({
      id: step.id,
      label: step.label,
      ...(step.timeline ? { timeline: step.timeline } : {}),
      ...(step.pixelDiffs
        ? {
            pixelDiffs: step.pixelDiffs.map((d) => ({
              layerId: d.layerId,
              rect: d.rect,
              beforePixels: pickBlob(d.beforeBlobId, d.beforeBase64),
              afterPixels: pickBlob(d.afterBlobId, d.afterBase64),
            })),
          }
        : {}),
      ...(step.overscanDiffs
        ? {
            overscanDiffs: step.overscanDiffs.map((od) => ({
              layerId: od.layerId,
              before: od.before
                ? {
                    offsetX: od.before.offsetX,
                    offsetY: od.before.offsetY,
                    width: od.before.width,
                    height: od.before.height,
                    pixels: pickBlob(od.before.blobId, od.before.pixelsBase64),
                  }
                : null,
              after: od.after
                ? {
                    offsetX: od.after.offsetX,
                    offsetY: od.after.offsetY,
                    width: od.after.width,
                    height: od.after.height,
                    pixels: pickBlob(od.after.blobId, od.after.pixelsBase64),
                  }
                : null,
            })),
          }
        : {}),
      ...(step.structure
        ? {
            structure: {
              before: {
                ...step.structure.before,
                layers: step.structure.before.layers.map((l) => ({
                  id: l.id,
                  pixels: pickBlob(l.blobId, l.pixelsBase64),
                  overscan: l.overscan
                    ? {
                        offsetX: l.overscan.offsetX,
                        offsetY: l.overscan.offsetY,
                        width: l.overscan.width,
                        height: l.overscan.height,
                        pixels: pickBlob(l.overscan.blobId, l.overscan.pixelsBase64),
                      }
                    : null,
                })),
              },
              after: {
                ...step.structure.after,
                layers: step.structure.after.layers.map((l) => ({
                  id: l.id,
                  pixels: pickBlob(l.blobId, l.pixelsBase64),
                  overscan: l.overscan
                    ? {
                        offsetX: l.overscan.offsetX,
                        offsetY: l.overscan.offsetY,
                        width: l.overscan.width,
                        height: l.overscan.height,
                        pixels: pickBlob(l.overscan.blobId, l.overscan.pixelsBase64),
                      }
                    : null,
                })),
              },
            },
          }
        : {}),
    })),
  };
}

export async function serializePrymaDocument(
  state: DocumentState,
  savedHistory?: SerializedHistoryData
): Promise<Uint8Array> {
  const pool = new BlobPool();
  const smartAssets: Uint8Array[] = [];
  let serializedSmartSources: Record<string, SerializedSmartSource> | undefined;

  if (state.smartSources) {
    const usedIds = collectUsedSmartSourceIds(state.nodes);
    const outMap: Record<string, SerializedSmartSource> = {};
    for (const [id, src] of Object.entries(state.smartSources)) {
      if (!usedIds.has(id)) continue;
      let prymaAssetId: number | undefined;
      if (src.kind === "embedded" && src.prymaBytes && src.prymaBytes.byteLength > 0) {
        prymaAssetId = smartAssets.length;
        smartAssets.push(src.prymaBytes);
      }
      outMap[id] = {
        id: src.id,
        name: src.name,
        kind: src.kind,
        format: src.format,
        naturalWidth: src.naturalWidth,
        naturalHeight: src.naturalHeight,
        frameCount: src.frameCount,
        fps: src.fps,
        playRanges: src.playRanges.map((r) => ({ ...r })),
        updatedAt: src.updatedAt,
        ...(prymaAssetId !== undefined ? { prymaAssetId } : {}),
        ...(src.byteLength !== undefined ? { byteLength: src.byteLength } : {}),
        ...(src.relativePath ? { relativePath: src.relativePath } : {}),
        ...(src.absolutePath ? { absolutePath: src.absolutePath } : {}),
        ...(src.lastModifiedMs !== undefined ? { lastModifiedMs: src.lastModifiedMs } : {}),
        ...(src.fileSize !== undefined ? { fileSize: src.fileSize } : {}),
        status: src.status,
        ...(src.errorMessage ? { errorMessage: src.errorMessage } : {}),
      };
    }
    if (Object.keys(outMap).length > 0) {
      serializedSmartSources = outMap;
    }
  }

  const manifest: PrymaManifestV1 = {
    prymaVersion: PRYM_VERSION_2,
    id: state.id,
    name: state.name,
    width: state.width,
    height: state.height,
    activeNodeId: state.activeNodeId,
    primaryColor: state.primaryColor,
    secondaryColor: state.secondaryColor,
    colorHistory: normalizeColorHistory(state.colorHistory),
    nodes: state.nodes.map((n) => serializeNodeV2(n, state.width, state.height, pool)),
    tabColor: state.tabColor ?? null,
    camera: state.camera ? { ...state.camera } : null,
    rulers: {
      rulersVisible: state.rulers.rulersVisible,
      guidesVisible: state.rulers.guidesVisible,
      unit: state.rulers.unit === "percent" ? "percent" : "px",
      pixelGridMode: state.rulers.pixelGridMode,
      snapStep: state.rulers.snapStep,
      guideColor: state.rulers.guideColor,
      guideStyle: state.rulers.guideStyle,
      guideOpacity: state.rulers.guideOpacity,
      guides: state.rulers.guides.map((g) => ({ ...g })),
      gridGuideVisible: state.rulers.gridGuideVisible ?? true,
      gridGuideMode: normalizeGridGuidelineMode(state.rulers.gridGuideMode),
      gridGuideV: normalizeGridGuidelineSteps(state.rulers.gridGuideV),
      gridGuideH: normalizeGridGuidelineSteps(state.rulers.gridGuideH),
      gridGuideDiag: normalizeGridGuidelineDiag(
        state.rulers.gridGuideDiag,
        normalizeGridGuidelineMode(state.rulers.gridGuideMode)
      ),
      goldenGuide: normalizeGoldenGuideSettings(state.rulers.goldenGuide),
    },
    timeline: state.timeline,
    references: state.references.map((r) => ({ ...r })),
    symmetry: {
      enabled: Boolean(state.symmetry?.enabled),
      activeSourceId: state.symmetry?.activeSourceId ?? null,
      sources: (state.symmetry?.sources ?? []).map((s) => ({ ...s })),
    },
    ...(state.fullCanvasExport
      ? { fullCanvasExport: cloneExportZoneSettings(state.fullCanvasExport) }
      : {}),
    ...(serializedSmartSources ? { smartSources: serializedSmartSources } : {}),
    history: externalizeHistory(savedHistory, pool),
  };

  const compMethod = detectCompressionMethod();
  const manifestJson = new TextEncoder().encode(JSON.stringify(manifest));

  const [compressedManifest, encodedBlobs] = await Promise.all([
    compressBytes(manifestJson, compMethod),
    Promise.all(
      pool.entries.map((entry) => {
        if (entry.precompressed && entry.precompressed.compMethod === compMethod) {
          return Promise.resolve(entry.precompressed);
        }
        return encodePixelBlob(
          entry.pixels ?? new Uint32Array(0),
          entry.width,
          entry.height,
          compMethod
        );
      })
    ),
  ]);

  let totalSize = 16 + compressedManifest.byteLength;
  for (const b of encodedBlobs) {
    totalSize += 32 + b.compressed.byteLength;
  }
  if (smartAssets.length > 0) {
    totalSize += 8; // 'SMRT' + uint32 count
    for (const asset of smartAssets) {
      totalSize += 4 + asset.byteLength;
    }
  }

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  out[0] = PRYM_MAGIC_0;
  out[1] = PRYM_MAGIC_1;
  out[2] = PRYM_MAGIC_2;
  out[3] = PRYM_MAGIC_3;
  out[4] = PRYM_VERSION_2;
  out[5] = compMethod;
  out[6] = smartAssets.length > 0 ? PRYM_FLAG_SMART_SOURCES : 0;
  out[7] = 0;
  view.setUint32(8, compressedManifest.byteLength, true);
  out.set(compressedManifest, 12);

  let offset = 12 + compressedManifest.byteLength;
  view.setUint32(offset, encodedBlobs.length, true);
  offset += 4;

  for (const b of encodedBlobs) {
    view.setUint32(offset, b.origW, true);
    view.setUint32(offset + 4, b.origH, true);
    view.setUint32(offset + 8, b.trimX, true);
    view.setUint32(offset + 12, b.trimY, true);
    view.setUint32(offset + 16, b.trimW, true);
    view.setUint32(offset + 20, b.trimH, true);
    out[offset + 24] = b.filterType;
    out[offset + 25] = 0;
    out[offset + 26] = 0;
    out[offset + 27] = 0;
    view.setUint32(offset + 28, b.compressed.byteLength, true);
    offset += 32;
    if (b.compressed.byteLength > 0) {
      out.set(b.compressed, offset);
      offset += b.compressed.byteLength;
    }
  }

  if (smartAssets.length > 0) {
    out[offset] = SMRT_MAGIC_0;
    out[offset + 1] = SMRT_MAGIC_1;
    out[offset + 2] = SMRT_MAGIC_2;
    out[offset + 3] = SMRT_MAGIC_3;
    view.setUint32(offset + 4, smartAssets.length, true);
    offset += 8;
    for (const asset of smartAssets) {
      view.setUint32(offset, asset.byteLength, true);
      offset += 4;
      if (asset.byteLength > 0) {
        out.set(asset, offset);
        offset += asset.byteLength;
      }
    }
  }

  return offset === out.byteLength ? out : out.subarray(0, offset);
}

export async function deserializePrymaDocument(
  bytes: Uint8Array
): Promise<DocumentState> {
  if (
    bytes.byteLength >= 16 &&
    bytes[0] === PRYM_MAGIC_0 &&
    bytes[1] === PRYM_MAGIC_1 &&
    bytes[2] === PRYM_MAGIC_2 &&
    bytes[3] === PRYM_MAGIC_3 &&
    bytes[4] === PRYM_VERSION_2
  ) {
    return deserializePrymaV2(bytes);
  }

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
    nodes: parsed.nodes.map((n) =>
      deserializeNode(n, expectedLen, undefined, parsed.width, parsed.height)
    ),
    activeNodeId: parsed.activeNodeId ?? null,
    selectionMask: new Uint8Array(expectedLen),
    hasSelection: false,
    selectionBounds: null,
    primaryColor: parsed.primaryColor >>> 0,
    secondaryColor: parsed.secondaryColor >>> 0,
    colorHistory: normalizeColorHistory(parsed.colorHistory),
    tabColor: typeof parsed.tabColor === "string" ? parsed.tabColor : null,
    camera: normalizeCamera(parsed.camera),
    rulers: normalizeRulerSettings(parsed.rulers),
    timeline: normalizeTimelineData(parsed.timeline),
    references: normalizeReferences(parsed.references),
    symmetry: normalizeSymmetryState(parsed.symmetry),
    ...(parsed.fullCanvasExport
      ? { fullCanvasExport: normalizeExportZoneSettings(parsed.fullCanvasExport) }
      : {}),
    savedHistory:
      parsed.history &&
      typeof parsed.history.index === "number" &&
      Array.isArray(parsed.history.steps)
        ? parsed.history
        : undefined,
  };
}

async function deserializePrymaV2(bytes: Uint8Array): Promise<DocumentState> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const compMethod = bytes[5];
  const manifestLen = view.getUint32(8, true);
  let offset = 12;
  const manifestSlice = bytes.subarray(offset, offset + manifestLen);
  offset += manifestLen;
  const blobCount = view.getUint32(offset, true);
  offset += 4;

  const rawBlobs: {
    origW: number;
    origH: number;
    trimX: number;
    trimY: number;
    trimW: number;
    trimH: number;
    filterType: number;
    payload: Uint8Array;
  }[] = [];

  for (let i = 0; i < blobCount; i++) {
    const origW = view.getUint32(offset, true);
    const origH = view.getUint32(offset + 4, true);
    const trimX = view.getUint32(offset + 8, true);
    const trimY = view.getUint32(offset + 12, true);
    const trimW = view.getUint32(offset + 16, true);
    const trimH = view.getUint32(offset + 20, true);
    const filterType = bytes[offset + 24];
    const compLen = view.getUint32(offset + 28, true);
    offset += 32;
    const payload = bytes.subarray(offset, offset + compLen);
    offset += compLen;
    rawBlobs.push({
      origW,
      origH,
      trimX,
      trimY,
      trimW,
      trimH,
      filterType,
      payload,
    });
  }

  const smartAssets: Uint8Array[] = [];
  if (
    (bytes[6] & PRYM_FLAG_SMART_SOURCES) !== 0 &&
    offset + 8 <= bytes.byteLength &&
    bytes[offset] === SMRT_MAGIC_0 &&
    bytes[offset + 1] === SMRT_MAGIC_1 &&
    bytes[offset + 2] === SMRT_MAGIC_2 &&
    bytes[offset + 3] === SMRT_MAGIC_3
  ) {
    const assetCount = view.getUint32(offset + 4, true);
    offset += 8;
    for (let i = 0; i < assetCount; i++) {
      if (offset + 4 > bytes.byteLength) break;
      const len = view.getUint32(offset, true);
      offset += 4;
      if (offset + len > bytes.byteLength) break;
      // Copy slice so decoded source owns its own detached ArrayBuffer
      smartAssets.push(new Uint8Array(bytes.subarray(offset, offset + len)));
      offset += len;
    }
  }

  const [manifestBytes, decodedBlobs] = await Promise.all([
    decompressBytes(manifestSlice, compMethod),
    Promise.all(rawBlobs.map((b) => decodePixelBlob(b, compMethod))),
  ]);

  const parsed = JSON.parse(new TextDecoder().decode(manifestBytes)) as PrymaManifestV1;
  const expectedLen = parsed.width * parsed.height;

  let smartSources: Record<string, SmartObjectSource> | undefined;
  if (parsed.smartSources && typeof parsed.smartSources === "object") {
    smartSources = {};
    for (const [id, raw] of Object.entries(parsed.smartSources)) {
      if (!raw || typeof raw !== "object") continue;
      const asset =
        typeof raw.prymaAssetId === "number" && smartAssets[raw.prymaAssetId]
          ? smartAssets[raw.prymaAssetId]
          : undefined;
      smartSources[id] = {
        id: raw.id || id,
        name: raw.name || "Smart Object",
        kind: raw.kind === "linked" ? "linked" : "embedded",
        format: raw.format || "pryma",
        naturalWidth: Math.max(1, Math.round(raw.naturalWidth || 1)),
        naturalHeight: Math.max(1, Math.round(raw.naturalHeight || 1)),
        frameCount: Math.max(1, Math.round(raw.frameCount || 1)),
        fps: Math.max(1, Math.round(raw.fps || 12)),
        playRanges: Array.isArray(raw.playRanges)
          ? raw.playRanges.map((r) => ({
              id: r.id,
              name: r.name,
              startFrame: r.startFrame,
              endFrame: r.endFrame,
              color: r.color,
            }))
          : [],
        updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
        ...(asset ? { prymaBytes: asset, byteLength: asset.byteLength } : {}),
        ...(raw.byteLength !== undefined && !asset ? { byteLength: raw.byteLength } : {}),
        ...(raw.relativePath ? { relativePath: raw.relativePath } : {}),
        ...(raw.absolutePath ? { absolutePath: raw.absolutePath } : {}),
        ...(raw.lastModifiedMs !== undefined ? { lastModifiedMs: raw.lastModifiedMs } : {}),
        ...(raw.fileSize !== undefined ? { fileSize: raw.fileSize } : {}),
        status: raw.status ?? (raw.kind === "embedded" && !asset ? "missing" : "ok"),
        ...(raw.errorMessage ? { errorMessage: raw.errorMessage } : {}),
      };
    }
    if (Object.keys(smartSources).length === 0) {
      smartSources = undefined;
    }
  }

  return {
    id: parsed.id || crypto.randomUUID(),
    name: parsed.name || "Untitled",
    width: parsed.width,
    height: parsed.height,
    nodes: parsed.nodes.map((n) =>
      deserializeNode(n, expectedLen, decodedBlobs, parsed.width, parsed.height)
    ),
    activeNodeId: parsed.activeNodeId ?? null,
    selectionMask: new Uint8Array(expectedLen),
    hasSelection: false,
    selectionBounds: null,
    primaryColor: parsed.primaryColor >>> 0,
    secondaryColor: parsed.secondaryColor >>> 0,
    colorHistory: normalizeColorHistory(parsed.colorHistory),
    tabColor: typeof parsed.tabColor === "string" ? parsed.tabColor : null,
    camera: normalizeCamera(parsed.camera),
    rulers: normalizeRulerSettings(parsed.rulers),
    timeline: normalizeTimelineData(parsed.timeline),
    references: normalizeReferences(parsed.references),
    symmetry: normalizeSymmetryState(parsed.symmetry),
    ...(parsed.fullCanvasExport
      ? { fullCanvasExport: normalizeExportZoneSettings(parsed.fullCanvasExport) }
      : {}),
    ...(smartSources ? { smartSources } : {}),
    savedHistory:
      parsed.history &&
      typeof parsed.history.index === "number" &&
      Array.isArray(parsed.history.steps)
        ? restoreHistoryFromBlobs(parsed.history, decodedBlobs)
        : undefined,
  };
}

function normalizeSymmetryState(raw?: Partial<SymmetryState>): SymmetryState {
  if (!raw || !Array.isArray(raw.sources)) {
    return { enabled: false, activeSourceId: null, sources: [] };
  }
  const sources: SymmetrySource[] = [];
  for (const s of raw.sources) {
    if (!s || typeof s.id !== "string") continue;
    sources.push({
      id: s.id,
      name: typeof s.name === "string" && s.name.trim() ? s.name : "Symmetry",
      cx: Number.isFinite(s.cx) ? Math.round(s.cx) : 0,
      cy: Number.isFinite(s.cy) ? Math.round(s.cy) : 0,
      preset:
        typeof s.preset === "string" && VALID_SYMMETRY_PRESETS.has(s.preset)
          ? (s.preset as SymmetryPreset)
          : "vertical",
      clipMode: s.clipMode === "clipped" ? "clipped" : "cross",
      color: typeof s.color === "string" && s.color ? s.color : "#38bdf8",
      locked: Boolean(s.locked),
    });
  }
  const activeSourceId =
    typeof raw.activeSourceId === "string" &&
    sources.some((s) => s.id === raw.activeSourceId)
      ? raw.activeSourceId
      : sources[0]?.id ?? null;
  return {
    enabled: Boolean(raw.enabled) && activeSourceId !== null,
    activeSourceId,
    sources,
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
    unit: raw?.unit === "percent" ? "percent" : "px",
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
            if (typeof g.label === "string" && g.label.trim().length > 0) {
              out.label = g.label.trim();
            }
            return out;
          })
      : [],
    gridGuideVisible: raw?.gridGuideVisible ?? true,
    gridGuideMode: normalizeGridGuidelineMode(raw?.gridGuideMode),
    gridGuideV: normalizeGridGuidelineSteps(raw?.gridGuideV),
    gridGuideH: normalizeGridGuidelineSteps(raw?.gridGuideH),
    gridGuideDiag: normalizeGridGuidelineDiag(
      raw?.gridGuideDiag,
      normalizeGridGuidelineMode(raw?.gridGuideMode)
    ),
    tiledMode: normalizeTiledMode(raw?.tiledMode),
    tiledOpacity: normalizeTiledOpacity(raw?.tiledOpacity),
    tiledShowBorder: raw?.tiledShowBorder ?? true,
    goldenGuide: normalizeGoldenGuideSettings(raw?.goldenGuide),
  };
}

function serializeNodeV2(
  node: DocumentNode,
  docWidth: number,
  docHeight: number,
  pool: BlobPool
): SerializedNode {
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
      ...(node.fx && node.fx.length > 0 ? { fx: cloneFxList(node.fx) } : {}),
      ...(node.cropZone ? { cropZone: cloneExportCropZone(node.cropZone) } : {}),
      ...(node.shape ? { shape: node.shape } : {}),
      ...(node.text ? { text: node.text } : {}),
      ...(node.smart ? { smart: cloneSmartObjectInstance(node.smart) } : {}),
      color: node.color ?? null,
      isAnimated: node.isAnimated ?? false,
      timelineRole: node.timelineRole,
      parentId: node.parentId,
      ...(node.shape
        ? {}
        : { pixelsBlobId: pool.register(node.pixels, docWidth, docHeight) }),
      ...(node.overscan
        ? {
            overscan: {
              offsetX: node.overscan.offsetX,
              offsetY: node.overscan.offsetY,
              width: node.overscan.width,
              height: node.overscan.height,
              pixelsBlobId: pool.register(
                node.overscan.pixels,
                node.overscan.width,
                node.overscan.height
              ),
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
    ...(node.fx && node.fx.length > 0 ? { fx: cloneFxList(node.fx) } : {}),
    ...(node.cropZone ? { cropZone: cloneExportCropZone(node.cropZone) } : {}),
    color: node.color ?? null,
    isAnimated: node.isAnimated ?? false,
    parentId: node.parentId,
    expanded: node.expanded,
    children: node.children.map((c) => serializeNodeV2(c, docWidth, docHeight, pool)),
  };
}

function deserializeNode(
  node: SerializedNode,
  expectedPixelLen: number,
  blobs?: Uint32Array[],
  docWidth = 0,
  docHeight = 0
): DocumentNode {
  const color = typeof node.color === "string" ? node.color : null;
  const isAnimated = Boolean(node.isAnimated);
  const timelineRole: TimelineLayerRole | undefined =
    node.timelineRole === "track" ||
    node.timelineRole === "ignore" ||
    node.timelineRole === "cel"
      ? node.timelineRole
      : undefined;
  const cropZone = normalizeExportCropZone(node.cropZone);
  if (node.kind === "layer") {
    const normalizedShape = node.shape
      ? normalizeShapeLayerData(node.shape)
      : undefined;
    const normalizedText = node.text
      ? normalizeTextLayerData(node.text)
      : undefined;
    const normalizedSmart =
      node.smart && typeof node.smart.sourceId === "string"
        ? normalizeSmartObjectInstance(node.smart)
        : undefined;

    let pixels: Uint32Array;
    if (normalizedShape && docWidth > 0 && docHeight > 0) {
      pixels = rasterizeShapeLayerData(normalizedShape, docWidth, docHeight);
    } else if (typeof node.pixelsBlobId === "number" && blobs && blobs[node.pixelsBlobId]) {
      const src = blobs[node.pixelsBlobId];
      if (src.length === expectedPixelLen) {
        pixels = new Uint32Array(src);
      } else {
        pixels = new Uint32Array(expectedPixelLen);
        pixels.set(src.subarray(0, expectedPixelLen));
      }
    } else if (typeof node.pixelsBase64 === "string") {
      pixels = base64ToUint32(node.pixelsBase64, expectedPixelLen);
    } else {
      pixels = new Uint32Array(expectedPixelLen);
    }

    let overscan: LayerNode["overscan"];
    if (
      node.overscan &&
      typeof node.overscan.width === "number" &&
      typeof node.overscan.height === "number" &&
      node.overscan.width > 0 &&
      node.overscan.height > 0
    ) {
      const ovW = Math.round(node.overscan.width);
      const ovH = Math.round(node.overscan.height);
      const ovLen = ovW * ovH;
      let ovPixels: Uint32Array | null = null;
      if (
        typeof node.overscan.pixelsBlobId === "number" &&
        blobs &&
        blobs[node.overscan.pixelsBlobId]
      ) {
        const src = blobs[node.overscan.pixelsBlobId];
        ovPixels = new Uint32Array(ovLen);
        ovPixels.set(src.subarray(0, ovLen));
      } else if (typeof node.overscan.pixelsBase64 === "string") {
        ovPixels = base64ToUint32(node.overscan.pixelsBase64, ovLen);
      }
      if (ovPixels) {
        overscan = {
          offsetX: Math.round(node.overscan.offsetX || 0),
          offsetY: Math.round(node.overscan.offsetY || 0),
          width: ovW,
          height: ovH,
          pixels: ovPixels,
        };
      }
    }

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
      ...(() => {
        const fx = migrateLegacyFx(node.fx, node.levels, node.hsb);
        return fx ? { fx } : {};
      })(),
      ...(cropZone ? { cropZone } : {}),
      ...(normalizedShape ? { shape: normalizedShape } : {}),
      ...(normalizedText ? { text: normalizedText } : {}),
      ...(normalizedSmart ? { smart: normalizedSmart } : {}),
      color,
      isAnimated,
      timelineRole,
      parentId: node.parentId,
      pixels,
      ...(overscan ? { overscan } : {}),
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
    ...(() => {
      const fx = migrateLegacyFx(node.fx, node.levels, node.hsb);
      return fx ? { fx } : {};
    })(),
    ...(cropZone ? { cropZone } : {}),
    color,
    isAnimated,
    parentId: node.parentId,
    expanded: node.expanded,
    children: node.children.map((c) =>
      deserializeNode(c, expectedPixelLen, blobs, docWidth, docHeight)
    ),
  };
  return folder;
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
