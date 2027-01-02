import type { CompressedPixelBlob } from "./pixelBlobCodec";

/**
 * Packed 32-bit color in little-endian ABGR format (0xAABBGGRR),
 * matching Canvas2D ImageData Uint32Array layout for zero-copy rendering.
 */
export type PackedColor = number;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ToolId =
  | "pencil"
  | "eraser"
  | "airbrush"
  | "bucket"
  | "eyedropper"
  | "move"
  | "marquee"
  | "lasso"
  | "wand"
  | "shapes"
  | "pen"
  | "text"
  | "crop"
  | "zoom"
  | "hand";

export type BlendMode =
  | "pass-through"
  | "normal"
  | "multiply"
  | "darken"
  | "deep-shadow"
  | "screen"
  | "linear-dodge"
  | "surface-light"
  | "neon"
  | "overlay"
  | "soft-light"
  | "color"
  | "difference"
  | "saturation";

export type MaskMode = "normal" | "clip" | "erase" | "alpha-mask";

export interface LevelsEffect {
  inBlack: number;
  gamma: number;
  inWhite: number;
  outBlack: number;
  outWhite: number;
}

export interface HsbEffect {
  /** Hue shift in degrees (-180..180) */
  hue: number;
  /** Saturation adjustment (-100..100) */
  saturation: number;
  /** Brightness adjustment (-100..100) */
  brightness: number;
}

export type FxCategory = "adjustment" | "style" | "filter";

export interface GradientMapStop {
  /** Normalized position along luminance ramp (0..1) */
  position: number;
  /** Packed ABGR color */
  color: PackedColor;
}

export type GradientMapDither = "none" | "bayer2" | "bayer4";

export interface GradientMapEffect {
  stops: GradientMapStop[];
  /** Opacity in range 0..100 */
  opacity: number;
  blendMode: BlendMode;
  /** Optional discrete color step count (0 = smooth, 2..32 = quantized pixel ramp). */
  steps?: number;
  /** When true, interpolate stops in OKLCH space for richer artistic ramps. */
  artistic?: boolean;
  /** Shadow-to-highlight hue shift in degrees (-90..90). */
  hueShift?: number;
  /** Optional ordered Bayer dithering used when `steps >= 2`. */
  dither?: GradientMapDither;
}

export type OutlinePosition = "outside" | "inside";
export type OutlinePixelMode = "crisp" | "smooth";
export type OutlineCornerMode = "round" | "sharp" | "smart";
export type OutlineColorMode = "solid" | "adaptive";
export type OutlineAdaptPalette = "auto" | "p2" | "p4" | "p12" | "p24" | "p32";

export interface OutlineStyle {
  color: PackedColor;
  size: number;
  position: OutlinePosition;
  opacity: number;
  pixelMode: OutlinePixelMode;
  corners?: OutlineCornerMode;
  /** Solid single-color outline vs pixel-art tone-grouped adaptive palette. */
  colorMode?: OutlineColorMode;
  blendMode?: BlendMode;
  /** Palette source in adaptive mode: auto per-layer/folder clustering or fixed shared palette. */
  adaptPalette?: OutlineAdaptPalette;
  /** Maximum distinct outline palette colors in adaptive mode (1..16). */
  adaptColors?: number;
  /** Tone-similarity merge aggressiveness in adaptive mode (0..100). */
  adaptGroup?: number;
  /** OKLCH lightness shift for adaptive outline (-100..50, negative darkens). */
  adaptLightness?: number;
  /** Lightness contrast spread across adaptive material groups (-100..100). */
  adaptContrast?: number;
  /** OKLCH hue shift in degrees for adaptive outline (-60..60). */
  adaptHueShift?: number;
  /** OKLCH chroma adjustment percentage for adaptive outline (-100..100). */
  adaptChroma?: number;
  /** Enables directional lighting tint and hard-cutoff artistic breaks. */
  lightEnabled?: boolean;
  /** Angle in degrees pointing toward the light source (225 = top-left). */
  lightAngle?: number;
  /** Tint color blended onto the lit side of the outline. */
  lightColor?: PackedColor;
  /** Strength of directional light tinting (0..100). */
  lightStrength?: number;
  /** Hard-cutoff break removing outline pixels facing the light (0..100). */
  litBreak?: number;
  /** Hard-cutoff break skipping outline near bright sprite highlights (0..100). */
  skipHighlights?: number;
}

export interface OverlayStyle {
  mode: "solid" | "gradient";
  color: PackedColor;
  stops?: GradientMapStop[];
  angleDeg?: number;
  blendMode: BlendMode;
  opacity: number;
}

export interface ShadowGlowStyle {
  mode: "outer" | "inner";
  color: PackedColor;
  offsetX: number;
  offsetY: number;
  blur: number;
  spread: number;
  opacity: number;
  blendMode: BlendMode;
}

export interface GaussianBlurFilter {
  radius: number;
}

export interface MotionBlurFilter {
  angleDeg: number;
  distance: number;
}

export interface AddNoiseFilter {
  amount: number;
  monochrome: boolean;
  seed: number;
}

export interface PosterizeFilter {
  levels: number;
}

export interface MosaicFilter {
  blockSize: number;
}

export type LayerFxItem =
  | { id: string; category: "adjustment"; kind: "levels"; enabled: boolean; params: LevelsEffect }
  | { id: string; category: "adjustment"; kind: "hsb"; enabled: boolean; params: HsbEffect }
  | { id: string; category: "adjustment"; kind: "gradient-map"; enabled: boolean; params: GradientMapEffect }
  | { id: string; category: "style"; kind: "outline"; enabled: boolean; params: OutlineStyle }
  | { id: string; category: "style"; kind: "overlay"; enabled: boolean; params: OverlayStyle }
  | { id: string; category: "style"; kind: "shadow-glow"; enabled: boolean; params: ShadowGlowStyle }
  | { id: string; category: "filter"; kind: "gaussian-blur"; enabled: boolean; params: GaussianBlurFilter }
  | { id: string; category: "filter"; kind: "motion-blur"; enabled: boolean; params: MotionBlurFilter }
  | { id: string; category: "filter"; kind: "add-noise"; enabled: boolean; params: AddNoiseFilter }
  | { id: string; category: "filter"; kind: "posterize"; enabled: boolean; params: PosterizeFilter }
  | { id: string; category: "filter"; kind: "mosaic"; enabled: boolean; params: MosaicFilter };

export type LayerFxKind = LayerFxItem["kind"];

export type Anchor3x3 =
  | "top-left"
  | "top-center"
  | "top-right"
  | "middle-left"
  | "center"
  | "middle-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

export interface ExportCropPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ExportCropFrameRange {
  mode: "auto" | "custom";
  startFrame?: number;
  endFrame?: number;
}

export type ExportCropSizeSnap = "exact" | "multiple-of-4";

export type ExportFormat = "gif" | "webp" | "spritesheet" | "jpg";
export type ExportSpriteLayoutMode = "auto" | "custom";
export type ExportGifLoopMode = "forever" | "once";
export type ExportFrameSource = "folder" | "range";

export interface ExportZoneSettings {
  format: ExportFormat;
  includePngSequence: boolean;
  /** Integer pixel scale factor (1..16, nearest-neighbor). */
  scale: number;
  /** Optional relative subfolder under the .pryma directory (empty = beside .pryma). */
  subfolder: string;
  /** Whether frames come from the folder/zone bounds or a selected timeline Play Range. */
  frameSource?: ExportFrameSource;
  /** ID of the timeline Play Range used when `frameSource === "range"`. */
  playRangeId?: string;
  /** Sprite sheet grid mode: auto nearest pixel-square vs manual cols/rows. */
  spriteLayout: ExportSpriteLayoutMode;
  spriteCols: number;
  spriteRows: number;
  /** Gap between frames in pixels (scaled output space or pre-scale; we apply in unscaled/px). */
  spriteSpacing: number;
  /** Append `_<cols>-<rows>` suffix to sprite sheet filename. */
  appendGridSuffix: boolean;
  /** Optional GIF FPS override (falls back to timeline FPS when omitted). */
  gifFps?: number;
  gifLoop: ExportGifLoopMode;
  gifTransparent: boolean;
  /** Packed opaque ABGR background color used when `gifTransparent` is false. */
  gifBgColor?: PackedColor;
  /** Optional WebP FPS override (falls back to timeline FPS when omitted). */
  webpFps?: number;
  /** WebP animation loop mode (`forever` or `once`). */
  webpLoop?: ExportGifLoopMode;
  /** Preserve alpha channel in lossless WebP output. */
  webpTransparent?: boolean;
  /** Packed opaque ABGR background color used when `webpTransparent` is false. */
  webpBgColor?: PackedColor;
  /** JPEG compression quality (1..100). */
  jpgQuality?: number;
  /** Packed opaque ABGR matte color composited behind transparent pixels for JPEG. */
  jpgBgColor?: PackedColor;
}

export interface ExportCropZone {
  showOnCanvas: boolean;
  mode: "auto" | "fixed";
  sizeSnap: ExportCropSizeSnap;
  anchor: Anchor3x3;
  anchorX: number;
  anchorY: number;
  x: number;
  y: number;
  width: number;
  height: number;
  padding: ExportCropPadding;
  frameRange?: ExportCropFrameRange;
  exportSettings?: ExportZoneSettings;
}

export interface BaseNode {
  id: string;
  name: string;
  visible: boolean;
  locked?: boolean;
  alphaLocked?: boolean;
  /** Opacity in range 0..100 */
  opacity: number;
  blendMode: BlendMode;
  maskMode: MaskMode;
  levels?: LevelsEffect;
  hsb?: HsbEffect;
  fx?: LayerFxItem[];
  cropZone?: ExportCropZone;
  color?: string | null;
  isAnimated?: boolean;
  timelineRole?: TimelineLayerRole;
  parentId: string | null;
}

export type TimelineLayerRole = "cel" | "track" | "ignore";
export type TimelineEaseType = "linear" | "bezier" | "hold";

export interface TimelineEaseSide {
  type: TimelineEaseType;
  x: number;
  y: number;
}

export interface TimelineCel {
  id: string;
  layerId: string;
  startFrame: number;
  duration: number;
  isClone: boolean;
  /** Non-destructive left-trim offset inside a Smart Object source clip. */
  sourceStartFrame?: number;
}

export interface TimelineSmartTransformKey {
  frame: number;
  scaleX: number;
  scaleY: number;
  angleDeg: number;
  skewXDeg: number;
  skewYDeg: number;
  inEase: TimelineEaseSide;
  outEase: TimelineEaseSide;
}

export interface TimelineTransformKey {
  frame: number;
  x: number;
  y: number;
  inEase: TimelineEaseSide;
  outEase: TimelineEaseSide;
}

export interface TimelineOpacityKey {
  frame: number;
  opacity: number;
  inEase: TimelineEaseSide;
  outEase: TimelineEaseSide;
}

export interface TimelineLevelsKey {
  frame: number;
  levels: LevelsEffect;
  inEase: TimelineEaseSide;
  outEase: TimelineEaseSide;
}

export interface TimelineHsbKey {
  frame: number;
  hsb: HsbEffect;
  inEase: TimelineEaseSide;
  outEase: TimelineEaseSide;
}

export interface TimelineTrack {
  id: string;
  nodeId: string;
  collapsed: boolean;
  onionSkin?: boolean;
  cels: TimelineCel[];
  keyframes: TimelineTransformKey[];
  opacityKeyframes: TimelineOpacityKey[];
  levelsKeyframes?: TimelineLevelsKey[];
  hsbKeyframes?: TimelineHsbKey[];
  transformKeyframes?: TimelineSmartTransformKey[];
}

export interface TimelinePlayRange {
  id: string;
  name: string;
  /** 0-based inclusive start frame */
  startFrame: number;
  /** 0-based inclusive end frame */
  endFrame: number;
  color: string;
  /** Optional node ID when this range automatically tracks a timeline track/folder */
  linkedNodeId?: string;
  /** When true, range start/end handles are locked against manual edits */
  locked?: boolean;
}

export type OnionSkinRange = 1 | 2 | 3;
export type OnionSkinColorPreset = "red-blue" | "green-orange" | "yellow-purple";

export interface OnionSkinPrefs {
  range: OnionSkinRange;
  colors: OnionSkinColorPreset;
}

export interface TimelineCustomRange {
  /** 0-based inclusive start frame */
  startFrame: number;
  /** 0-based inclusive end frame */
  endFrame: number;
}

export interface TimelineData {
  version: number;
  fps: number;
  currentFrame: number;
  totalFrames: number;
  panelOpen?: boolean;
  tracks: TimelineTrack[];
  playRanges?: TimelinePlayRange[];
  activeRangeId?: string | null;
  /** Built-in resizable "Custom" play range; cannot be deleted, renamed, or recolored */
  customRange?: TimelineCustomRange;
}

export type UiColorScheme = "pastel" | "vivid" | "acid";

/**
 * Vivid interface palette (7 spectral colors on top, 7 derived colors below).
 */
export const VIVID_UI_COLORS = [
  "#FF2A4B", // Spectral Red
  "#FF7A00", // Spectral Orange
  "#FFD000", // Spectral Yellow
  "#10D95B", // Spectral Green
  "#00D5FF", // Spectral Cyan
  "#2670FF", // Spectral Blue
  "#9638FF", // Spectral Violet
  "#FF1B88", // Crimson Fuchsia
  "#FF6358", // Coral Terracotta
  "#FFAE00", // Gold Amber
  "#A6FF1A", // Lime
  "#1FF0AC", // Mint
  "#5636FF", // Indigo
  "#E056FF", // Orchid
] as const;

/**
 * Pastel interface palette (default scheme: softer versions of the 14 UI colors).
 */
export const PASTEL_UI_COLORS = [
  "#F06E82", // Pastel Red
  "#F29958", // Pastel Orange
  "#F2D35E", // Pastel Yellow
  "#5FD68D", // Pastel Green
  "#5ACFED", // Pastel Cyan
  "#649AF2", // Pastel Blue
  "#AA72F2", // Pastel Violet
  "#EE68A8", // Pastel Crimson Fuchsia
  "#F08880", // Pastel Coral Terracotta
  "#F2BA54", // Pastel Gold Amber
  "#B4EA62", // Pastel Lime
  "#62E3C2", // Pastel Mint
  "#826EF2", // Pastel Indigo
  "#D57AF2", // Pastel Orchid
] as const;

/**
 * Acid / Neon interface palette (ultra-bright electric colors).
 */
export const ACID_UI_COLORS = [
  "#FF003C", // Acid Red
  "#FF5E00", // Acid Orange
  "#FFFF00", // Acid Yellow
  "#00FF41", // Acid Green
  "#00FFFF", // Acid Cyan
  "#0055FF", // Acid Blue
  "#B000FF", // Acid Violet
  "#FF00AA", // Acid Fuchsia
  "#FF4D4D", // Acid Coral
  "#FFC800", // Acid Amber
  "#BFFF00", // Acid Lime
  "#00FFBF", // Acid Mint
  "#5500FF", // Acid Indigo
  "#FF00FF", // Acid Orchid
] as const;

export const UI_COLORS = VIVID_UI_COLORS;

export const GUIDE_GRAY = "#808080";
export const GUIDE_BLACK = "#000000";

let activeUiColorScheme: UiColorScheme = "pastel";

export interface ViewportPrefs {
  highlightPickedLayer: boolean;
}

export const STORAGE_ONION_SKIN_KEY = "pryma:onion-skin-prefs";
export const STORAGE_TIMELINE_HEIGHT_KEY = "pryma:timeline-height";
export const STORAGE_TIMELINE_TRACKS_WIDTH_KEY = "pryma:timeline-tracks-width";
export const STORAGE_PRESSURE_PREFS_KEY = "pryma:pressure-prefs";
export const STORAGE_PREVIEW_PREFS_KEY = "pryma:preview-window-prefs";
export const STORAGE_VIEWPORT_PREFS_KEY = "pryma:viewport-prefs";

export const ONION_SKIN_COLOR_PAIRS: Record<
  OnionSkinColorPreset,
  { prev: [number, number, number]; next: [number, number, number]; label: string }
> = {
  "red-blue": {
    prev: [235, 80, 80],
    next: [65, 165, 245],
    label: "Red / Blue",
  },
  "green-orange": {
    prev: [72, 204, 112],
    next: [245, 148, 52],
    label: "Green / Orange",
  },
  "yellow-purple": {
    prev: [235, 206, 62],
    next: [168, 96, 245],
    label: "Yellow / Purple",
  },
};

export function getOnionSkinPrefs(): OnionSkinPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_ONION_SKIN_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OnionSkinPrefs>;
      const range: OnionSkinRange =
        parsed.range === 3 ? 3 : parsed.range === 2 ? 2 : 1;
      const colors: OnionSkinColorPreset =
        parsed.colors === "green-orange" || parsed.colors === "yellow-purple"
          ? parsed.colors
          : "red-blue";
      return { range, colors };
    }
  } catch {
    // ignore storage errors
  }
  return { range: 1, colors: "red-blue" };
}

export function setOnionSkinPrefs(prefs: OnionSkinPrefs): void {
  try {
    localStorage.setItem(STORAGE_ONION_SKIN_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function getViewportPrefs(): ViewportPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_VIEWPORT_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ViewportPrefs>;
      return {
        highlightPickedLayer:
          typeof parsed.highlightPickedLayer === "boolean"
            ? parsed.highlightPickedLayer
            : true,
      };
    }
  } catch {
    // ignore storage errors
  }
  return { highlightPickedLayer: true };
}

export function setViewportPrefs(prefs: ViewportPrefs): void {
  try {
    localStorage.setItem(STORAGE_VIEWPORT_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function getUiColorScheme(): UiColorScheme {
  return activeUiColorScheme;
}

export function setUiColorScheme(scheme: UiColorScheme): void {
  activeUiColorScheme =
    scheme === "vivid" || scheme === "acid" ? scheme : "pastel";
}

export function getUiColors(scheme: UiColorScheme = activeUiColorScheme): readonly string[] {
  if (scheme === "vivid") return VIVID_UI_COLORS;
  if (scheme === "acid") return ACID_UI_COLORS;
  return PASTEL_UI_COLORS;
}

export function getGuideColors(scheme: UiColorScheme = activeUiColorScheme): readonly string[] {
  const cols = getUiColors(scheme);
  return [
    GUIDE_GRAY,
    ...cols.slice(0, 7),
    GUIDE_BLACK,
    ...cols.slice(7, 14),
  ];
}

/**
 * Maps any stored palette color (vivid or pastel) to the corresponding
 * color in the currently active UI color scheme.
 */
export function resolveUiColor(hex: string): string {
  if (hex.startsWith("palette:")) {
    const idx = Number.parseInt(hex.slice(8), 10);
    const cols = getUiColors();
    if (Number.isInteger(idx) && idx >= 0 && idx < cols.length) {
      return cols[idx];
    }
  }
  const lower = hex.toLowerCase();
  const vIdx = VIVID_UI_COLORS.findIndex((c) => c.toLowerCase() === lower);
  if (vIdx !== -1) return getUiColors()[vIdx];
  const pIdx = PASTEL_UI_COLORS.findIndex((c) => c.toLowerCase() === lower);
  if (pIdx !== -1) return getUiColors()[pIdx];
  const aIdx = ACID_UI_COLORS.findIndex((c) => c.toLowerCase() === lower);
  if (aIdx !== -1) return getUiColors()[aIdx];
  return hex;
}

/**
 * Guide palette (8×2 grid): gray & black in the first column vertically,
 * followed by the 7 spectral colors on top and 7 derived colors below.
 */
export const GUIDE_COLORS = [
  GUIDE_GRAY,
  ...UI_COLORS.slice(0, 7),
  GUIDE_BLACK,
  ...UI_COLORS.slice(7, 14),
] as const;
export const DEFAULT_GUIDE_COLOR = GUIDE_GRAY;

export interface LayerOverscan {
  /** X coordinate of `layer.pixels[0,0]` inside this overscan buffer */
  offsetX: number;
  /** Y coordinate of `layer.pixels[0,0]` inside this overscan buffer */
  offsetY: number;
  width: number;
  height: number;
  pixels: Uint32Array;
}

export type ShapeBoolOp = "union" | "subtract" | "intersect" | "exclude";
export type ShapePrimitiveKind =
  | "rect"
  | "ellipse"
  | "triangle"
  | "polygon"
  | "star"
  | "line";

export interface ShapeVec2 {
  x: number;
  y: number;
}

/**
 * Anchor node of a freeform cubic Bezier path.
 * Control handles are stored in absolute canvas coordinates (null means a sharp corner on that side).
 */
export interface ShapeAnchor {
  x: number;
  y: number;
  inHandle: ShapeVec2 | null;
  outHandle: ShapeVec2 | null;
}

export interface ShapeRectItem {
  id: string;
  name: string;
  kind: "rect";
  visible: boolean;
  boolOp: ShapeBoolOp;
  x: number;
  y: number;
  w: number;
  h: number;
  rotationDeg?: number;
  /** Optional per-corner radii in canvas pixels: [topLeft, topRight, bottomRight, bottomLeft] */
  cornerRadii?: [number, number, number, number];
}

export interface ShapeEllipseItem {
  id: string;
  name: string;
  kind: "ellipse";
  visible: boolean;
  boolOp: ShapeBoolOp;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rotationDeg?: number;
}

export interface ShapeTriangleItem {
  id: string;
  name: string;
  kind: "triangle";
  visible: boolean;
  boolOp: ShapeBoolOp;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** Optional uniform corner radius in canvas pixels. */
  cornerRadius?: number;
  rotationDeg?: number;
}

export interface ShapePolygonItem {
  id: string;
  name: string;
  kind: "polygon";
  visible: boolean;
  boolOp: ShapeBoolOp;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  sides: number;
  /** Optional uniform corner radius in canvas pixels. */
  cornerRadius?: number;
  rotationDeg?: number;
}

export interface ShapeStarItem {
  id: string;
  name: string;
  kind: "star";
  visible: boolean;
  boolOp: ShapeBoolOp;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** Number of outer points (3..64). */
  points: number;
  /** Inner radius ratio relative to outer radius (0.05..0.95). */
  innerRatio: number;
  /** Optional uniform outer tip rounding radius in canvas pixels. */
  outerRadius?: number;
  /** Optional uniform inner valley rounding radius in canvas pixels. */
  innerRadius?: number;
  rotationDeg?: number;
}

export interface ShapePathItem {
  id: string;
  name: string;
  kind: "path";
  visible: boolean;
  boolOp: ShapeBoolOp;
  closed: boolean;
  anchors: ShapeAnchor[];
}

export type ShapeItem =
  | ShapeRectItem
  | ShapeEllipseItem
  | ShapeTriangleItem
  | ShapePolygonItem
  | ShapeStarItem
  | ShapePathItem;

export interface ShapeFillStyle {
  enabled: boolean;
  /** Packed ABGR uint32 (alpha channel ignored; opacity controls alpha) */
  color: PackedColor;
  /** Opacity in range 0..100 */
  opacity: number;
}

export interface ShapeStrokeStyle {
  enabled: boolean;
  /** Packed ABGR uint32 (alpha channel ignored; opacity controls alpha) */
  color: PackedColor;
  /** Stroke thickness in canvas pixels (>= 1) */
  width: number;
  /** Opacity in range 0..100 */
  opacity: number;
}

export interface ShapeLayerData {
  version: 1;
  fill: ShapeFillStyle;
  stroke: ShapeStrokeStyle;
  items: ShapeItem[];
}

export type SmartObjectFormat = "pryma" | "png" | "webp" | "jpg" | "gif";
export type SmartObjectSampler =
  | "crisp"
  | "nearest"
  | "rotsprite"
  | "bilinear"
  | "bicubic";
export type SmartObjectPlaybackMode = "animated" | "freeze";
export type SmartObjectFpsMode = "match-frames" | "sync-fps";
export type SmartObjectStatus = "ok" | "missing" | "cycle" | "error";

export interface SmartObjectPlayRangeMeta {
  id: string;
  name: string;
  startFrame: number;
  endFrame: number;
  color: string;
}

export interface SmartObjectSource {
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
  /** Raw `.pryma` v2 bytes for embedded sources (carries its own isolated history). */
  prymaBytes?: Uint8Array;
  byteLength?: number;
  /** Path relative to the parent `.pryma` file directory (preferred for portability). */
  relativePath?: string;
  /** Absolute fallback path on disk for linked sources. */
  absolutePath?: string;
  lastModifiedMs?: number;
  fileSize?: number;
  status: SmartObjectStatus;
  errorMessage?: string;
}

export interface SmartCornerQuad {
  /** Normalized corner coordinates in local un-deformed frame space (`[0..1] x [0..1]` for identity). */
  nw: ShapeVec2;
  ne: ShapeVec2;
  se: ShapeVec2;
  sw: ShapeVec2;
}

export interface WarpMeshNode {
  /** Node position in normalized local frame space (`[0..1] x [0..1]` for identity). */
  x: number;
  y: number;
  /** Relative tangent handle vectors from `(x, y)`. */
  inX?: ShapeVec2;
  outX?: ShapeVec2;
  inY?: ShapeVec2;
  outY?: ShapeVec2;
  /** When true (default), opposite handles stay angle-locked unless broken with Alt. */
  smoothX?: boolean;
  smoothY?: boolean;
}

export interface WarpMeshData {
  cols: number;
  rows: number;
  /** Row-major array of length `(cols + 1) * (rows + 1)` in local `[0..1]` space. */
  nodes: WarpMeshNode[];
}

export interface SmartObjectInstance {
  sourceId: string;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  angleDeg: number;
  skewXDeg: number;
  skewYDeg: number;
  flipX: boolean;
  flipY: boolean;
  anchorX: number;
  anchorY: number;
  sampler: SmartObjectSampler;
  mode: SmartObjectPlaybackMode;
  freezeFrame: number;
  /** Optional ID of a Play Range inside the source `.pryma` document. */
  sourceRangeId: string | null;
  fpsMode: SmartObjectFpsMode;
  /** Optional non-destructive corner distortion quad in local `[0..1]` frame space. */
  quad?: SmartCornerQuad;
  /** Optional non-destructive bicubic Bezier warp mesh in local `[0..1]` frame space. */
  warp?: WarpMeshData;
}

export type TextAlign = "left" | "center" | "right" | "justify";
export type TextMode = "point" | "box";

export interface TextLayerData {
  version: 1;
  /** Raw text string (paragraphs separated by `\n`). */
  content: string;
  /** Font ID referencing a built-in pixel font or user-imported font in FontRegistry. */
  fontId: string;
  /** Font size in canvas pixels. */
  fontSize: number;
  /** Packed ABGR uint32 (alpha channel ignored; opacity controls alpha). */
  color: PackedColor;
  /** Paragraph horizontal alignment. */
  align: TextAlign;
  /** Line height multiplier (legacy fallback when `lineGap` is unset). */
  lineHeight: number;
  /** Extra spacing between characters in native 1× logical pixels. */
  letterSpacing?: number;
  /** Extra spacing between lines in native 1× logical pixels (added on top of font height). */
  lineGap?: number;
  /** Anchor / box top-left X coordinate in canvas pixels. */
  x: number;
  /** Anchor / box top-left Y coordinate in canvas pixels. */
  y: number;
  /** Point text (wraps only on Enter) vs box text (word-wraps inside boxWidth). */
  mode: TextMode;
  /** Box width in canvas pixels (used when `mode === "box"`). */
  boxWidth: number;
  /** Box height in canvas pixels (used when `mode === "box"`). */
  boxHeight: number;
}

export interface LayerNode extends BaseNode {
  kind: "layer";
  /** Pixel buffer of size width * height (packed ABGR uint32). Serves as raster cache for shape, text, and smart object layers. */
  pixels: Uint32Array;
  /** Non-destructive off-canvas pixel storage preserved across crops */
  overscan?: LayerOverscan;
  /** Optional non-destructive vector shape definition for this layer */
  shape?: ShapeLayerData;
  /** Optional non-destructive text definition for this layer */
  text?: TextLayerData;
  /** Optional non-destructive Smart Object instance definition for this layer */
  smart?: SmartObjectInstance;
}

export interface FolderNode extends BaseNode {
  kind: "folder";
  children: DocumentNode[];
  expanded: boolean;
}

export type DocumentNode = LayerNode | FolderNode;

export interface ViewportCamera {
  panX: number;
  panY: number;
  zoom: number;
}

export interface ReferenceItem {
  id: string;
  name: string;
  /** Optimized image data URL (max 1500px longer side) */
  dataUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  placed: boolean;
  visible: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  angleDeg: number;
  skewXDeg: number;
  skewYDeg: number;
  flipX: boolean;
  flipY: boolean;
  opacity: number;
}

export interface SelectionOverscan {
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  mask: Uint8Array;
}

export interface LayerSelectionMask {
  mask: Uint8Array;
  overscan?: SelectionOverscan;
}

export interface DocumentState {
  id: string;
  name: string;
  width: number;
  height: number;
  nodes: DocumentNode[];
  activeNodeId: string | null;
  /** Binary selection mask (0 or 1) of size width * height */
  selectionMask: Uint8Array;
  /** Optional off-canvas selection mask extending outside [0..width, 0..height]. */
  selectionOverscan?: SelectionOverscan;
  /** Optional per-layer selection masks produced by multi-layer Magic Wand selections. */
  selectionLayerMasks?: Map<string, LayerSelectionMask>;
  /** Transient symmetry sector index where the current selection was last drawn/clicked. */
  selectionSymmetrySector?: number;
  hasSelection: boolean;
  selectionBounds: Rect | null;
  primaryColor: PackedColor;
  secondaryColor: PackedColor;
  /** Up to 10 most recently used colors saved with the document (.pryma) */
  colorHistory: PackedColor[];
  tabColor: string | null;
  camera: ViewportCamera | null;
  rulers: RulerSettings;
  timeline: TimelineData;
  references: ReferenceItem[];
  symmetry: SymmetryState;
  /** Optional export settings for Full Canvas export mode. */
  fullCanvasExport?: ExportZoneSettings;
  /** Shared pool of embedded and linked Smart Object sources in this document. */
  smartSources?: Record<string, SmartObjectSource>;
  /** Populated when loading a .pryma file that contains saved history */
  savedHistory?: SerializedHistoryData;
}

export type SymmetryPreset =
  | "vertical"
  | "horizontal"
  | "inverted180"
  | "diag-bs"
  | "diag-fs"
  | "quad"
  | "pinwheel90"
  | "pinwheel90-x"
  | "cross-diag"
  | "octa";

export type SymmetryClipMode = "cross" | "clipped";

export interface SymmetrySource {
  id: string;
  name: string;
  /** Strictly integer grid intersection X (between pixel cx-1 and cx) */
  cx: number;
  /** Strictly integer grid intersection Y (between pixel cy-1 and cy) */
  cy: number;
  preset: SymmetryPreset;
  clipMode: SymmetryClipMode;
  color: string;
  locked: boolean;
}

export interface SymmetryState {
  enabled: boolean;
  activeSourceId: string | null;
  sources: SymmetrySource[];
}

export interface SerializedPixelDiff {
  layerId: string;
  rect: Rect;
  beforeBase64?: string;
  afterBase64?: string;
  beforePixels?: Uint32Array;
  afterPixels?: Uint32Array;
  beforeCompressed?: CompressedPixelBlob;
  afterCompressed?: CompressedPixelBlob;
  beforeBlobId?: number;
  afterBlobId?: number;
}

export interface SerializedOverscanData {
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  pixelsBase64?: string;
  pixels?: Uint32Array;
  compressed?: CompressedPixelBlob;
  blobId?: number;
}

export interface SerializedOverscanDiff {
  layerId: string;
  before: SerializedOverscanData | null;
  after: SerializedOverscanData | null;
}

export interface SerializedNodeMeta {
  id: string;
  kind: "layer" | "folder";
  name: string;
  visible: boolean;
  opacity: number;
  blendMode: BlendMode;
  maskMode: MaskMode;
  locked?: boolean;
  alphaLocked?: boolean;
  levels?: LevelsEffect;
  hsb?: HsbEffect;
  fx?: LayerFxItem[];
  cropZone?: ExportCropZone;
  shape?: ShapeLayerData;
  text?: TextLayerData;
  smart?: SmartObjectInstance;
  color: string | null;
  isAnimated?: boolean;
  timelineRole?: TimelineLayerRole;
  parentId: string | null;
  expanded?: boolean;
  children?: SerializedNodeMeta[];
}

export interface SerializedFullLayer {
  id: string;
  pixelsBase64?: string;
  pixels?: Uint32Array;
  compressed?: CompressedPixelBlob;
  blobId?: number;
  overscan?: SerializedOverscanData | null;
}

export interface SerializedHistoryStep {
  id: string;
  label: string;
  pixelDiffs?: SerializedPixelDiff[];
  overscanDiffs?: SerializedOverscanDiff[];
  structure?: {
    before: {
      width: number;
      height: number;
      activeNodeId: string | null;
      tree: SerializedNodeMeta[];
      layers: SerializedFullLayer[];
    };
    after: {
      width: number;
      height: number;
      activeNodeId: string | null;
      tree: SerializedNodeMeta[];
      layers: SerializedFullLayer[];
    };
  };
  timeline?: {
    before: TimelineData;
    after: TimelineData;
  };
}

export interface SerializedHistoryData {
  index: number;
  steps: SerializedHistoryStep[];
}

export type GuideLineStyle = "solid" | "dotted" | "dashed";
export type RulerUnit = "px" | "percent";
export type TiledMode = "off" | "x" | "y" | "xy";
export type TiledGridSize = 3 | 5 | 7;
export type GridGuidelineMode = "ortho" | "1:1" | "2:1" | "3:1";
export type GridGuidelineSteps = [
  number | null,
  number | null,
  number | null,
  number | null,
];

export const GRID_GUIDELINE_MAX_STEP = 4096;

/**
 * Normalizes an arbitrary value into a supported grid guideline mode.
 */
export function normalizeGridGuidelineMode(raw: unknown): GridGuidelineMode {
  return raw === "1:1" || raw === "2:1" || raw === "3:1" ? raw : "ortho";
}

/**
 * Returns the pixel-safe step increment (2 * k) for a diagonal grid mode.
 * Guarantees every / and \ line intersection lands on an exact integer pixel corner.
 */
export function getDiagonalGridStepUnit(mode: GridGuidelineMode): number {
  if (mode === "1:1") return 2;
  if (mode === "2:1") return 4;
  if (mode === "3:1") return 6;
  return 1;
}

/**
 * Normalizes and snaps a diagonal grid tile width to a positive multiple of 2 * k
 * (or returns null when empty/invalid).
 */
export function normalizeGridGuidelineDiag(
  raw: unknown,
  mode: GridGuidelineMode = "ortho"
): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const rounded = Math.round(raw);
  if (rounded < 1) return null;
  const unit = getDiagonalGridStepUnit(mode);
  const maxVal = Math.floor(GRID_GUIDELINE_MAX_STEP / unit) * unit;
  const snapped = Math.round(rounded / unit) * unit;
  return Math.max(unit, Math.min(maxVal, snapped));
}

/**
 * Normalizes an arbitrary array into a 4-slot repeating grid guideline step tuple.
 * Non-positive or non-numeric entries become null (empty cell).
 */
export function normalizeGridGuidelineSteps(raw: unknown): GridGuidelineSteps {
  const out: GridGuidelineSteps = [null, null, null, null];
  if (!Array.isArray(raw)) return out;
  for (let i = 0; i < 4; i++) {
    const val = raw[i];
    if (typeof val === "number" && Number.isFinite(val)) {
      const rounded = Math.round(val);
      if (rounded >= 1) {
        out[i] = Math.min(GRID_GUIDELINE_MAX_STEP, rounded);
      }
    }
  }
  return out;
}

export type GoldenGuideMode =
  | "spiral"
  | "subdivisions"
  | "phi-grid"
  | "triangles"
  | "thirds";

export type GoldenGuideOrientation = "auto" | "landscape" | "portrait";

export interface GoldenGuideRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GoldenGuideSettings {
  enabled: boolean;
  mode: GoldenGuideMode;
  fitMode: "auto" | "manual";
  orientation: GoldenGuideOrientation;
  flipH: boolean;
  flipV: boolean;
  rect: GoldenGuideRect | null;
  showBoxes: boolean;
  showFocus: boolean;
  depth: number;
  opacity: number;
}

export interface RulerSettings {
  rulersVisible: boolean;
  guidesVisible: boolean;
  unit?: RulerUnit;
  pixelGridMode: PixelGridMode;
  snapStep: number;
  guideColor: string;
  guideStyle: GuideLineStyle;
  guideOpacity: number;
  guides: GuideLine[];
  gridGuideVisible?: boolean;
  gridGuideMode?: GridGuidelineMode;
  gridGuideV?: GridGuidelineSteps;
  gridGuideH?: GridGuidelineSteps;
  gridGuideDiag?: number | null;
  tiledMode?: TiledMode;
  tiledGridSize?: TiledGridSize;
  tiledOpacity?: number;
  tiledShowBorder?: boolean;
  goldenGuide?: GoldenGuideSettings;
}

export interface PixelPatch {
  layerId: string;
  rect: Rect;
  before: Uint32Array;
  after: Uint32Array;
}

export interface HistoryEntry {
  id: string;
  label: string;
}

export type Handedness = "right" | "left";

export interface DocumentTabInfo {
  id: string;
  name: string;
  filePath: string | null;
  tabColor: string | null;
  dirty: boolean;
  /** Present when this tab edits an embedded Smart Object inside another tab. */
  smartParentTabId?: string | null;
  /** Disk path of the parent .pryma when opened standalone from Gallery without a parent tab. */
  smartParentFilePath?: string | null;
  smartSourceId?: string | null;
}

export interface RightPanelConfig {
  id: string;
  title: string;
  /** Tabler SVG icon markup (18x18) */
  iconSvg: string;
  /** Optional centralized icon ID */
  iconId?: import("./icons").IconId;
  element: HTMLElement;
  /** When true, the panel can be pinned to the permanent far-right dock (defaults to flyout-only) */
  dockable?: boolean;
  /** Optional custom width (px) when shown in the flyout popover. */
  flyoutWidth?: number;
  /** Optional callback invoked when the panel becomes visible in the dock or flyout */
  onShow?: () => void;
  /** Optional callback invoked when the panel is hidden from the dock or flyout */
  onHide?: () => void;
}

export interface MenuDropdownController {
  setOpen(open: boolean): void;
  isOpen(): boolean;
  dispose(): void;
}

export interface LayoutSlots {
  menuBar: HTMLElement;
  topMenu: HTMLElement;
  toolOptions: HTMLElement;
  toolsDock: HTMLElement;
  viewport: HTMLElement;
  timeline: HTMLElement;
  rightPanels: HTMLElement;
  registerRightPanel(config: RightPanelConfig): void;
  openRightPanel(panelId: string): void;
  closeRightPanel(panelId: string): void;
  registerMenuDropdown(
    btn: HTMLButtonElement,
    dropdown: HTMLElement
  ): MenuDropdownController;
  gallery: HTMLElement;
  /** Symmetrical right-hand footer slot inside Gallery for system/update notices. */
  gallerySystemSlot: HTMLElement;
}

export interface LayerContextMenuItem {
  label: string;
  checked?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export interface LayerContextSubmenu {
  id: string;
  label: string;
  items: LayerContextMenuItem[];
}

export type LayerContextMenuContributor = (
  node: DocumentNode
) => LayerContextSubmenu | null;

export type LayerBadgeContributor = (
  node: DocumentNode
) => HTMLElement | null;

export type UpdateKind = "app" | "module";

export interface UpdateProgress {
  downloadedBytes: number;
  totalBytes: number | null;
  phase: "downloading" | "installing" | "done";
}

export interface UpdateInfo {
  version: string;
  changelog: string;
  date?: string;
  sizeBytes?: number;
  /** Optional provider-specific handle passed back into install(). */
  payload?: unknown;
}

export interface UpdateProvider {
  readonly id: string;
  readonly kind: UpdateKind;
  readonly name: string;
  readonly currentVersion: string;
  /** When true, Pryma will prompt to save unsaved tabs and restart after install. */
  readonly requiresRestart?: boolean;
  check(): Promise<UpdateInfo | null>;
  install(
    info: UpdateInfo,
    onProgress: (progress: UpdateProgress) => void
  ): Promise<void>;
}

export interface UpdateCandidate {
  provider: UpdateProvider;
  info: UpdateInfo;
}

export interface Command {
  id: string;
  label: string;
  execute(): void;
  undo(): void;
  /** Optional serialized delta captured automatically by DocumentStore */
  serializedDelta?: SerializedHistoryStep;
}

export type BrushShape = "circle" | "square";

export type AirbrushShape = "circle" | "oval" | "square" | "line";

export interface AirbrushParams {
  shape: AirbrushShape;
  softness: number;
  angle: number;
  opacity: number;
}

export type PixelGridMode = "auto" | "on" | "off";

export interface ViewportPointerCoalescedSample {
  /** Pixel X in document space (floored integer) */
  x: number;
  /** Pixel Y in document space (floored integer) */
  y: number;
  /** Normalized raw pointer pressure (0..1) */
  pressure: number;
}

export interface ViewportPointerPayload {
  /** Pixel X in document space (floored integer) */
  x: number;
  /** Pixel Y in document space (floored integer) */
  y: number;
  /** Exact sub-pixel X in document space (aligned with rendered vector overlays) */
  exactX?: number;
  /** Exact sub-pixel Y in document space (aligned with rendered vector overlays) */
  exactY?: number;
  /** Screen clientX */
  clientX: number;
  /** Screen clientY */
  clientY: number;
  button: number;
  buttons: number;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  /** Raw PointerEvent pressure (0..1) */
  pressure?: number;
  /** PointerEvent pointerType ("mouse" | "pen" | "touch") */
  pointerType?: string;
  /** High-frequency coalesced pen samples for smooth pressure transitions */
  coalesced?: ViewportPointerCoalescedSample[];
}

export type SelectionPreview =
  | { kind: "rect"; rect: Rect }
  | {
      kind: "lasso";
      points: Array<{ x: number; y: number }>;
      mask?: Uint8Array;
      bounds?: Rect;
    }
  | null;

export type EyedropperSampleMode = "composite" | "raw";

export interface ToolPixelPreview {
  kind: "draw" | "erase";
  color: PackedColor;
  size: number;
  shape: BrushShape;
  points: Array<{ x: number; y: number }>;
}

export interface BrushResizePreview {
  x: number;
  y: number;
  size: number;
  shape: BrushShape;
}

export interface GuideLine {
  id: string;
  axis: "x" | "y";
  /** Position in document pixel coordinates (or anchor X when angled) */
  pos: number;
  /** Anchor Y in document pixel coordinates when angled */
  anchorY?: number;
  /** Angle in degrees (0 = horizontal, 90 = vertical). Omitted for axis-aligned guides. */
  angleDeg?: number;
  /** Per-guide color override (#rrggbb); inherits ruler default if omitted */
  color?: string;
  /** Per-guide style override; inherits ruler default if omitted */
  style?: GuideLineStyle;
  /** Per-guide opacity override (10..100); inherits ruler default if omitted */
  opacity?: number;
  /** Optional user-defined name rendered as a flag outside the canvas */
  label?: string;
}

export interface ViewportTransform {
  panX: number;
  panY: number;
  zoom: number;
  viewWidth: number;
  viewHeight: number;
  flipX?: boolean;
  flipY?: boolean;
  flipReferences?: boolean;
  docWidth?: number;
  docHeight?: number;
}

export interface CropOverlayState {
  active: boolean;
  rect: Rect | null;
  drawing: boolean;
  cursor: string;
}

export interface MoveOverlayState {
  originX: number;
  originY: number;
  width: number;
  height: number;
  dx: number;
  dy: number;
  ghostCanvas?: HTMLCanvasElement;
}

export type TransformMode = "affine" | "distort" | "warp";

export interface TransformWarpHandleOverlay {
  nodeIndex: number;
  key: "inX" | "outX" | "inY" | "outY";
  x: number;
  y: number;
}

export interface TransformWarpOverlayState {
  cols: number;
  rows: number;
  /** World-space Bezier mesh nodes. */
  nodes: WarpMeshNode[];
  activeNodeIndex: number | null;
  activeHandle: { nodeIndex: number; key: "inX" | "outX" | "inY" | "outY" } | null;
}

export interface TransformOverlayState {
  x: number;
  y: number;
  width: number;
  height: number;
  angleDeg: number;
  skewXDeg: number;
  skewYDeg: number;
  anchorRatioX: number;
  anchorRatioY: number;
  cursor: string;
  hideSkew?: boolean;
  mode?: TransformMode;
  /** Optional world-space corner quad rendered when `mode === "distort"`. */
  quad?: SmartCornerQuad;
  /** Optional world-space bicubic Bezier warp mesh rendered when `mode === "warp"`. */
  warp?: TransformWarpOverlayState;
}

/**
 * Typed event map for communication between core and modules via EventBus.
 */
export interface CoreEventMap {
  "document:created": { documentId: string; width: number; height: number };
  "document:dirty": { rect?: Rect };
  "layer:added": { nodeId: string; parentId: string | null };
  "layer:removed": { nodeId: string };
  "layer:updated": { nodeId: string };
  "layer:reordered": {
    nodeId: string;
    parentId: string | null;
    index: number;
    timelineAlreadySynced?: boolean;
  };
  "layer:selected": {
    nodeId: string | null;
    fromTimelineScrub?: boolean;
    explicit?: boolean;
  };
  "selection:changed": { hasSelection: boolean; bounds: Rect | null };
  "selection:preview": SelectionPreview;
  "color:changed": { primary: PackedColor; secondary: PackedColor };
  "color:used": { color: PackedColor };
  "color:pick-custom": {
    initialColor: PackedColor;
    title?: string;
    onPreview?: (color: PackedColor) => void;
    onCommit: (color: PackedColor) => void;
    onCancel?: () => void;
  };
  "tool:changed": { toolId: ToolId; temporary: boolean };
  "tool:select": { toolId: ToolId };
  "tool:brush-size": { size: number };
  "tool:pressure-size": { size: number | null };
  "tool:pressure-opacity": { opacity: number | null };
  "tool:brush-shape": { shape: BrushShape };
  "tool:brush-opacity": { opacity: number };
  "tool:airbrush-params": AirbrushParams;
  "tool:brush-resize-preview": BrushResizePreview | null;
  "tool:preview-pixels": ToolPixelPreview | null;
  "tool:lasso-state": { polygonal: boolean; mode: "replace" | "add" | "subtract" };
  "tool:wand-state": { mode: "replace" | "add" | "subtract" };
  "tool:bucket-contiguous": { contiguous: boolean };
  "tool:eyedropper-mode": { mode: EyedropperSampleMode };
  "tool:move-axis-lock": { axis: "h" | "v" | "nwse" | "nesw" | null };
  "tool:move-overlay": MoveOverlayState | null;
  "hotkeys:changed": Record<string, never>;
  "modules:changed": Record<string, never>;
  "settings:open": { tab?: "general" | "animation" | "hotkeys" | "modules" | "about" };
  "updates:check-request": { silent?: boolean; openModalIfFound?: boolean };
  "updates:open-modal": { providerId?: string };
  "updates:changed": {
    checking: boolean;
    available: UpdateCandidate[];
    lastCheckedAt: number | null;
    lastError: string | null;
  };
  "refboard:changed": Record<string, never>;
  "refboard:transform-state": {
    active: boolean;
    overlay: TransformOverlayState | null;
    refId: string | null;
  };
  "history:changed": {
    index: number;
    length: number;
    canUndo: boolean;
    canRedo: boolean;
  };
  "viewport:cursor": { x: number; y: number; inside: boolean; inViewport: boolean };
  "viewport:zoom": { zoom: number };
  "viewport:transform": ViewportTransform;
  "viewport:sync-camera": Record<string, never>;
  "viewport:grid-mode": { mode: PixelGridMode };
  "viewport:zoom-at": { factor: number; px: number; py: number };
  "viewport:set-zoom": { zoom: number };
  "viewport:fit": Record<string, never>;
  "viewport:pointerdown": ViewportPointerPayload;
  "viewport:pointermove": ViewportPointerPayload;
  "viewport:pointerup": ViewportPointerPayload;
  "viewport:draw-off-canvas": { enabled: boolean };
  "viewport:tiled-changed": {
    mode: TiledMode;
    gridSize: TiledGridSize;
    opacity: number;
    showBorder: boolean;
  };
  "viewport:flip-view-changed": {
    flipX: boolean;
    flipY: boolean;
    flipReferences: boolean;
  };
  "viewport:set-flip-view": {
    flipX?: boolean;
    flipY?: boolean;
    flipReferences?: boolean;
  };
  "crop:apply-rect": { rect: Rect; label?: string };
  "guides:changed": {
    guides: GuideLine[];
    preview: GuideLine | null;
    previewCursor?: { x: number; y: number } | null;
    visible: boolean;
    color: string;
    style: GuideLineStyle;
    opacity: number;
  };
  "golden-guide:changed": {
    settings: GoldenGuideSettings;
    committed?: boolean;
  };
  "golden-guide:edit-mode": {
    active: boolean;
  };
  "tabs:will-change": {
    fromTabId: string;
  };
  "tabs:changed": {
    tabs: DocumentTabInfo[];
    activeTabId: string | null;
  };
  "timeline:changed": Record<string, never>;
  "timeline:frame-changed": { frame: number };
  "timeline:playback-changed": { playing: boolean };
  "timeline:onion-skin-changed": {
    enabledTrackIds: string[];
  };
  "settings:onion-skin-changed": OnionSkinPrefs;
  "settings:viewport-changed": ViewportPrefs;
  "timeline:toggle-play": Record<string, never>;
  "timeline:add-cel-to-folder": { folderId: string };
  "timeline:clone-layer": { layerId: string };
  "timeline:cels-selected": { layerIds: string[]; cloneCelIds: string[] };
  "layers:selection-changed": { nodeIds: string[]; cloneCelIds: string[] };
  "symmetry:changed": { state: SymmetryState };
  "symmetry:edit-mode": { active: boolean };
  "shapes:changed": { layerId: string | null };
  "text:changed": { layerId: string | null };
  "fonts:changed": Record<string, never>;
  "shapes:select-items": { layerId: string | null; itemIds: string[] };
  "shapes:tool-settings": {
    primitive: ShapePrimitiveKind;
    sides: number;
    boolOp: ShapeBoolOp;
    fill: ShapeFillStyle;
    stroke: ShapeStrokeStyle;
  };
  "shapes:preview": {
    layerId: string | null;
    draftOffsetNodeId?: string | null;
    items: ShapeItem[];
    activeItemId: string | null;
    selectedAnchorIndex: number | null;
    selectedAnchors: Array<{ itemId: string; index: number }>;
    hoveredItemId: string | null;
    hoveredAnchorIndex: number | null;
    hoveredSegment: { itemId: string; segmentIndex: number } | null;
    selectBox: { x0: number; y0: number; x1: number; y1: number } | null;
    draftPath: ShapePathItem | null;
    draftCursor: ShapeVec2 | null;
    draftPrimitive: ShapeItem | null;
  } | null;
  "file:new-request": Record<string, never>;
  "file:open-request": Record<string, never>;
  "file:open-path-request": { path: string };
  "file:save-request": {
    tabId?: string;
    forceSaveAs?: boolean;
    onDone?: (saved: boolean) => void;
  };
  "tab:close-request": { tabId: string };
  "recovery:changed": Record<string, never>;
  "file:saving": { documentId: string };
  "file:saved": {
    documentId: string;
    name: string;
    filePath: string | null;
  };
  "transform:start": {
    layerId?: string;
    /** Optional pixel buffer pasted directly onto the target layer for live transform before commit. */
    pasteOverlay?: {
      pixels: Uint32Array;
      width: number;
      height: number;
      label?: string;
    };
    /** Optional callback invoked when the active transform session is cancelled (Esc / X). */
    onCancel?: () => void;
  };
  "levels:open": { nodeId?: string; frame?: number };
  "hsb:open": { nodeId?: string; frame?: number };
  "transform:state": {
    active: boolean;
    overlay: TransformOverlayState | null;
  };
  "crop:state": CropOverlayState;
  "crop-zones:focus": { nodeId: string };
  "crop-zones:selected": { nodeId: string | null };
  "crop-zones:edit-mode": { nodeId: string | null; cursor?: string | null };
  "export:changed": Record<string, never>;
  "import:open-request": { mode?: "spritesheet" | "animation" | "sequence" };
  "psd-import:open-request": { path?: string };
  "psd-import:open-path-request": { path: string };
  "space:pan-used": Record<string, never>;
  "smart-object:changed": { sourceId?: string; nodeId?: string };
  "smart-object:open-source": { nodeId: string };
  "smart-object:place-request": { kind: "embedded" | "linked" };
  "smart-object:place-paths": { paths: string[]; kind?: "embedded" | "linked" };
  "smart-object:convert-request": { nodeIds: string[] };
  "smart-object:inspect": { nodeId: string };
  "layers:delete-active": Record<string, never>;
  "settings:color-scheme-changed": { scheme: UiColorScheme };
  "settings:handedness-changed": { handedness: Handedness };
}

/**
 * Packs RGBA components (0..255) into a little-endian ABGR uint32.
 */
export function packRgba(r: number, g: number, b: number, a = 255): PackedColor {
  return (
    (((a & 0xff) << 24) |
      ((b & 0xff) << 16) |
      ((g & 0xff) << 8) |
      (r & 0xff)) >>>
    0
  );
}

/**
 * Unpacks a little-endian ABGR uint32 into [r, g, b, a].
 */
export function unpackRgba(color: PackedColor): [number, number, number, number] {
  return [
    color & 0xff,
    (color >>> 8) & 0xff,
    (color >>> 16) & 0xff,
    (color >>> 24) & 0xff,
  ];
}

/**
 * Converts a packed ABGR uint32 to a #rrggbb hex string (ignoring alpha).
 */
export function packedToHex(color: PackedColor): string {
  const r = (color & 0xff).toString(16).padStart(2, "0");
  const g = ((color >>> 8) & 0xff).toString(16).padStart(2, "0");
  const b = ((color >>> 16) & 0xff).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

/**
 * Parses a #rrggbb hex string into a packed ABGR uint32 with optional alpha.
 */
export function hexToPacked(hex: string, alpha = 255): PackedColor {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (clean.length !== 6) return packRgba(0, 0, 0, alpha);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return packRgba(
    Number.isNaN(r) ? 0 : r,
    Number.isNaN(g) ? 0 : g,
    Number.isNaN(b) ? 0 : b,
    alpha
  );
}

export const MAX_COLOR_HISTORY = 10;

/**
 * Default 10-color starter row shown whenever a document has no (or fewer than 10)
 * saved MRU colors so the top strip of the color picker is never empty.
 */
export const DEFAULT_COLOR_HISTORY: readonly PackedColor[] = [
  hexToPacked("#FFFFFF"),
  hexToPacked("#9CA3AF"),
  hexToPacked("#374151"),
  hexToPacked("#000000"),
  hexToPacked("#EF4444"),
  hexToPacked("#F97316"),
  hexToPacked("#EAB308"),
  hexToPacked("#22C55E"),
  hexToPacked("#3B82F6"),
  hexToPacked("#A855F7"),
];

/**
 * Normalizes a document's MRU color history: deduplicates opaque colors, caps at
 * MAX_COLOR_HISTORY (10), and pads any missing slots from DEFAULT_COLOR_HISTORY.
 */
export function normalizeColorHistory(raw?: readonly number[]): PackedColor[] {
  const result: PackedColor[] = [];
  const seen = new Set<number>();
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry !== "number" || !Number.isFinite(entry)) continue;
      const opaque = (entry | 0xff000000) >>> 0;
      if (seen.has(opaque)) continue;
      seen.add(opaque);
      result.push(opaque);
      if (result.length >= MAX_COLOR_HISTORY) return result;
    }
  }
  for (const fallback of DEFAULT_COLOR_HISTORY) {
    if (seen.has(fallback)) continue;
    seen.add(fallback);
    result.push(fallback);
    if (result.length >= MAX_COLOR_HISTORY) break;
  }
  return result;
}

const brushMaskCache = new Map<string, Uint8Array>();

/**
 * Returns a cached binary mask (size * size) for the given brush size and shape.
 */
export function getBrushMask(size: number, shape: BrushShape): Uint8Array {
  const s = Math.max(1, Math.round(size));
  const key = `${shape}:${s}`;
  const cached = brushMaskCache.get(key);
  if (cached) return cached;

  const mask = new Uint8Array(s * s);
  if (shape === "square" || s <= 2) {
    mask.fill(1);
    brushMaskCache.set(key, mask);
    return mask;
  }

  const center = (s - 1) / 2;
  const radius = (s - 0.3) / 2;
  const radiusSq = radius * radius;

  for (let y = 0; y < s; y++) {
    const dy = y - center;
    const rowOffset = y * s;
    for (let x = 0; x < s; x++) {
      const dx = x - center;
      if (dx * dx + dy * dy <= radiusSq) {
        mask[rowOffset + x] = 1;
      }
    }
  }

  brushMaskCache.set(key, mask);
  return mask;
}

const airbrushMaskCache = new Map<string, Uint8Array>();

/**
 * Returns a cached alpha mask (0..255, size * size) for the Airbrush tool
 * supporting circle, tilted oval, tilted square, and tilted flat line shapes.
 */
export function getAirbrushMask(
  size: number,
  shape: AirbrushShape,
  softness: number,
  angleDeg: number
): Uint8Array {
  const s = Math.max(1, Math.round(size));
  const soft = Math.max(0, Math.min(100, Math.round(softness)));
  const ang = Math.round(angleDeg);
  const key = `${shape}:${s}:${soft}:${ang}`;
  const cached = airbrushMaskCache.get(key);
  if (cached) return cached;

  if (airbrushMaskCache.size > 128) {
    airbrushMaskCache.clear();
  }

  const mask = new Uint8Array(s * s);
  if (s === 1) {
    mask[0] = 255;
    airbrushMaskCache.set(key, mask);
    return mask;
  }

  const center = (s - 1) / 2;
  const radius = Math.max(0.5, (s - 0.1) / 2);
  const rad = (ang * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const softFrac = soft / 100;
  const hardEdge = 1 - softFrac;

  for (let y = 0; y < s; y++) {
    const dy = y - center;
    const rowOffset = y * s;
    for (let x = 0; x < s; x++) {
      const dx = x - center;
      const lx = dx * cos + dy * sin;
      const ly = -dx * sin + dy * cos;

      let distNorm: number;
      if (shape === "circle") {
        distNorm = Math.hypot(dx, dy) / radius;
      } else if (shape === "oval") {
        const ry = Math.max(0.6, radius * 0.45);
        distNorm = Math.hypot(lx / radius, ly / ry);
      } else if (shape === "square") {
        distNorm = Math.max(Math.abs(lx), Math.abs(ly)) / radius;
      } else {
        const lineHalfThick = Math.max(0.65, s * 0.08);
        distNorm = Math.max(
          Math.abs(lx) / radius,
          Math.abs(ly) / lineHalfThick
        );
      }

      if (distNorm >= 1) continue;

      if (softFrac <= 0 || distNorm <= hardEdge) {
        mask[rowOffset + x] = 255;
      } else {
        const t = (distNorm - hardEdge) / softFrac;
        const smooth = 1 - t * t * (3 - 2 * t);
        mask[rowOffset + x] = Math.max(0, Math.min(255, Math.round(smooth * 255)));
      }
    }
  }

  airbrushMaskCache.set(key, mask);
  return mask;
}
