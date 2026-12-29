import type {
  BlendMode,
  GradientMapEffect,
  GradientMapStop,
  HsbEffect,
  LayerOverscan,
  LevelsEffect,
  PackedColor,
  PosterizeFilter,
  ShapeLayerData,
} from "../../core";

export type PsdLayerMaskMode = "reveal-mask" | "bake" | "skip";
export type PsdBlendFallbackMode = "approximate" | "normal";
export type PsdAdjustmentMode = "wrap" | "skip";
export type PsdImportDestination = "new" | "current";

export type PsdIssueSeverity = "info" | "warning" | "error";

export interface PsdImportIssue {
  id: string;
  severity: PsdIssueSeverity;
  category:
    | "color-mode"
    | "bit-depth"
    | "video"
    | "blend-mode"
    | "adjustment"
    | "style"
    | "smart-object"
    | "timeline"
    | "mask"
    | "vector"
    | "text"
    | "clipping"
    | "general";
  nodeId?: string;
  nodeName?: string;
  message: string;
}

export interface PsdRationalTime {
  numerator: number;
  denominator: number;
}

export interface PsdTimelineInfo {
  enabled: boolean;
  frameRate: number;
  frameStep: PsdRationalTime | null;
  durationFrames: number;
  workInFrame: number | null;
  workOutFrame: number | null;
  hasMotion: boolean;
  onionSkin?: {
    enabled: boolean;
    numBefore: number;
    numAfter: number;
  };
}

export type PsdInterpStyle = "linear" | "hold";

export interface PsdPositionKey {
  /** Frame relative to document start (0-based, may be negative in raw PSD). */
  frame: number;
  /** Raw PSD time ratio in seconds. */
  timeSec: number;
  x: number;
  y: number;
  interp: PsdInterpStyle;
}

export interface PsdOpacityKey {
  frame: number;
  timeSec: number;
  opacity: number;
  interp: PsdInterpStyle;
}

export interface PsdTransformKey {
  frame: number;
  timeSec: number;
  scaleX: number;
  scaleY: number;
  skewXDeg: number;
  skewYDeg: number;
  rotationDeg: number;
  translateX: number;
  translateY: number;
  interp: PsdInterpStyle;
}

export interface PsdLayerTimeline {
  startFrame: number;
  durationFrames: number;
  inFrame: number;
  outFrame: number;
  startSec: number;
  durationSec: number;
  inSec: number;
  outSec: number;
  positionKeys: PsdPositionKey[];
  opacityKeys: PsdOpacityKey[];
  transformKeys: PsdTransformKey[];
  hasNegativeKeyTimes: boolean;
}

export interface PsdSmartLinkMeta {
  uniqueId: string;
  fileName: string;
  fileType: string;
  fileCreator: string;
  dataOffset: number;
  dataLength: number;
  /** True when stored externally (lnkE) rather than embedded in lnk2. */
  isExternal: boolean;
}

export interface PsdSmartObjectMeta {
  placedId: string;
  type: "raster" | "vector" | "unknown";
  width: number;
  height: number;
  frameStep?: PsdRationalTime | null;
  durationSec?: number;
  frameCount?: number;
  hasNonAffineTransform: boolean;
  hasWarp: boolean;
  transform?: number[];
  nonAffineTransform?: number[];
}

export type PsdRawStyleEntry =
  | {
      kind: "solid-overlay";
      enabled: boolean;
      color: PackedColor;
      opacity: number;
      blendMode: BlendMode;
      blendModeRaw: string;
      approximatedBlend: boolean;
    }
  | {
      kind: "gradient-overlay";
      enabled: boolean;
      stops: GradientMapStop[];
      angleDeg: number;
      opacity: number;
      blendMode: BlendMode;
      blendModeRaw: string;
      approximatedBlend: boolean;
    }
  | {
      kind: "outline";
      enabled: boolean;
      color: PackedColor;
      size: number;
      position: "outside" | "center" | "inside";
      opacity: number;
    }
  | {
      kind: "shadow-glow";
      enabled: boolean;
      mode: "outer" | "inner";
      isGlow: boolean;
      color: PackedColor;
      offsetX: number;
      offsetY: number;
      blur: number;
      spread: number;
      opacity: number;
      blendMode: BlendMode;
      blendModeRaw: string;
      approximatedBlend: boolean;
    }
  | {
      kind: "unsupported";
      enabled: boolean;
      rawKey: string;
      label: string;
    };

export type PsdRawFilterEntry =
  | {
      kind: "levels";
      enabled: boolean;
      params: LevelsEffect;
    }
  | {
      kind: "hsb";
      enabled: boolean;
      params: HsbEffect;
    }
  | {
      kind: "gradient-map";
      enabled: boolean;
      params: GradientMapEffect;
    }
  | {
      kind: "gaussian-blur";
      enabled: boolean;
      radius: number;
    }
  | {
      kind: "motion-blur";
      enabled: boolean;
      angleDeg: number;
      distance: number;
    }
  | {
      kind: "add-noise";
      enabled: boolean;
      amount: number;
      monochrome: boolean;
      seed: number;
    }
  | {
      kind: "posterize";
      enabled: boolean;
      levels: number;
    }
  | {
      kind: "mosaic";
      enabled: boolean;
      blockSize: number;
    }
  | {
      kind: "unsupported";
      enabled: boolean;
      rawKey: string;
      label: string;
    };

export interface PsdRawLayerMeta {
  /** 0-based index in the PSD bottom-to-top layer record table. */
  recordIndex: number;
  /** Photoshop unique layer ID (`lyid`), when present. */
  lyid?: number;
  name: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  blendRaw: string;
  opacity: number;
  clipping: boolean;
  alphaLocked: boolean;
  locked: boolean;
  colorId: number;
  isFolderOpen: boolean;
  isFolderClosed: boolean;
  isFolderEnd: boolean;
  isVideo: boolean;
  videoFileName?: string;
  isText: boolean;
  isShape: boolean;
  hasSmartObject: boolean;
  smartMeta?: PsdSmartObjectMeta;
  adjustmentKey?: string;
  levels?: LevelsEffect;
  hsb?: HsbEffect;
  gradientMap?: GradientMapEffect;
  posterize?: PosterizeFilter;
  hasLayerEffects: boolean;
  styles: PsdRawStyleEntry[];
  smartFilters: PsdRawFilterEntry[];
  timeline?: PsdLayerTimeline;
  /** Byte offset of `8BIMPxSc` marker if present so ag-psd can skip buggy vdPS parsing. */
  pxScKeyOffsets: number[];
}

export interface PsdLayerMaskData {
  left: number;
  top: number;
  width: number;
  height: number;
  defaultColor: number;
  disabled: boolean;
  /** Luminance values (0..255) for each pixel in the mask bounds. */
  alphaBytes: Uint8Array;
}

export interface ParsedPsdNode {
  /** Stable ID assigned during parsing (matches `lyid` when available). */
  id: string;
  recordIndex: number;
  lyid?: number;
  kind: "layer" | "folder";
  name: string;
  visible: boolean;
  opacity: number;
  blendRaw: string;
  blendMode: BlendMode;
  blendApproximated: boolean;
  isClipped: boolean;
  alphaLocked: boolean;
  locked: boolean;
  /** Pryma UI palette reference (`palette:<idx>`) or null. */
  color: string | null;
  left: number;
  top: number;
  right: number;
  bottom: number;
  hasOverscan: boolean;
  isVideo: boolean;
  videoFileName?: string;
  isText: boolean;
  isShape: boolean;
  shapeData?: ShapeLayerData;
  isAdjustment: boolean;
  adjustmentKey?: string;
  levels?: LevelsEffect;
  hsb?: HsbEffect;
  gradientMap?: GradientMapEffect;
  posterize?: PosterizeFilter;
  isSmartObject: boolean;
  smartMeta?: PsdSmartObjectMeta;
  smartLink?: PsdSmartLinkMeta;
  hasDisabledFx: boolean;
  styles: PsdRawStyleEntry[];
  smartFilters: PsdRawFilterEntry[];
  timeline?: PsdLayerTimeline;
  /** True when the layer record carries a real non-trivial pixel mask. */
  hasPixelMask: boolean;
  /** Lazy pixel decoder backed by ag-psd `rawData` (returns full doc-sized buffers). */
  decodePixels?: () => {
    pixels: Uint32Array;
    overscan?: LayerOverscan;
  };
  /** Lazy mask decoder backed by ag-psd `rawData`. */
  decodeMask?: () => PsdLayerMaskData | null;
  /** Raw `ag-psd` layer node retained for lazy decoding. */
  children?: ParsedPsdNode[];
  /** Number of leaf layers inside this subtree (for UI display). */
  leafCount: number;
  /** True if this node or any descendant has animation keyframes or trimmed clip scope. */
  hasAnimation: boolean;
  /** True if this node or any descendant has warnings/issues. */
  hasWarning: boolean;
  /** List of issue IDs tied directly to this node. */
  issueIds: string[];
}

export interface ParsedPsdDocument {
  fileName: string;
  filePath: string | null;
  version: 1 | 2;
  width: number;
  height: number;
  depth: number;
  colorMode: number;
  colorModeLabel: string;
  totalLayers: number;
  totalFolders: number;
  timelineInfo: PsdTimelineInfo | null;
  smartLinks: Map<string, PsdSmartLinkMeta>;
  /** Raw PSD bytes retained for lazy embedded smart-object (`lnk2`) extraction. */
  rawBytes: Uint8Array;
  /** Top-down Pryma display order (index 0 = bottom, last = top). */
  children: ParsedPsdNode[];
  issues: PsdImportIssue[];
  stats: {
    layers: number;
    folders: number;
    animatedLayers: number;
    keyframes: number;
    smartObjects: number;
    shapes: number;
    masks: number;
    clipped: number;
    fxLayers: number;
    adjustments: number;
    videos: number;
    overscanLayers: number;
  };
}

export interface SplitAnimationGroup {
  id: string;
  /** Parent folder node ID, or null for document root. */
  parentId: string | null;
  /** Display name suggested for the folded animated folder. */
  suggestedName: string;
  /** Ordered child node IDs (earliest frame -> latest frame). */
  nodeIds: string[];
  /** Variant matched by the detector. */
  variant: "identical" | "offset-identical" | "contiguous-trimmed";
  /** Per-member pixel compensation shift `(dx, dy)` applied when lifting a constant-offset curve onto the folder. */
  memberOffsets: Record<string, { dx: number; dy: number }>;
  /** Merged position keys transferred onto the folder track. */
  positionKeys: PsdPositionKey[];
  /** Merged opacity keys transferred onto the folder track. */
  opacityKeys: PsdOpacityKey[];
  /** Start and end frames spanning the folded group. */
  startFrame: number;
  endFrame: number;
}

export interface PsdImportOptions {
  destination: PsdImportDestination;
  maskMode: PsdLayerMaskMode;
  blendFallback: PsdBlendFallbackMode;
  unclippedAdjustmentMode?: PsdAdjustmentMode;
  foldSplitAnimations: boolean;
  /** Group IDs explicitly disabled by the user even when `foldSplitAnimations` is true. */
  disabledSplitGroupIds: Set<string>;
  importWorkRange: boolean;
  importVectorShapes?: boolean;
  importSmartObjects?: boolean;
  /** Merge consecutive 100% identical cels inside each animated folder into longer cels. */
  mergeIdenticalFrames?: boolean;
  /** Convert non-consecutive 100% identical cels inside each animated folder into native Pryma clones (`isClone: true`). */
  detectClones?: boolean;
  /** Target FPS override (or parsed PSD FPS rounded to integer). */
  fps: number;
  /** Selected node IDs (both folders and leaf layers). */
  selectedNodeIds: Set<string>;
}
