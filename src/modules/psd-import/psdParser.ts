import {
  getLayerImageData,
  getLayerMaskImageData,
  initializeCanvas,
  readPsd,
  type Layer as AgPsdLayer,
} from "ag-psd";
import { packRgba, type LayerOverscan } from "../../core";
import {
  mapPsdBlendMode,
  mapPsdLayerColor,
  preScanPsdMetadata,
} from "./psdDescriptor";
import { extractShapeLayerData } from "./psdVector";
import type {
  ParsedPsdDocument,
  ParsedPsdNode,
  PsdImportIssue,
  PsdLayerMaskData,
  PsdRawLayerMeta,
} from "./psdTypes";

const COLOR_MODE_LABELS: Record<number, string> = {
  0: "Bitmap",
  1: "Grayscale",
  2: "Indexed",
  3: "RGB",
  4: "CMYK",
  7: "Multichannel",
  8: "Duotone",
  9: "Lab",
};

const ADJUSTMENT_LABELS: Record<string, string> = {
  levl: "Levels",
  hue2: "Hue/Saturation",
  grdm: "Gradient Map",
  curv: "Curves",
  blnc: "Color Balance",
  brit: "Brightness/Contrast",
  nvrt: "Invert",
  post: "Posterize",
  thrs: "Threshold",
  selc: "Selective Color",
  mixr: "Channel Mixer",
  clrB: "Color Balance",
  vibA: "Vibrance",
  phfl: "Photo Filter",
  blbw: "Black & White",
  expA: "Exposure",
  clrL: "Color Lookup",
  SoCo: "Solid Color Fill",
  GdFl: "Gradient Fill",
  PtFl: "Pattern Fill",
};

let canvasInitialized = false;

function ensureAgPsdCanvas(): void {
  if (canvasInitialized || typeof document === "undefined") return;
  initializeCanvas(
    (width, height) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas;
    },
    (width, height) => new ImageData(width, height)
  );
  canvasInitialized = true;
}

/**
 * Converts RGBA ImageData bytes inside layer bounds into Pryma's doc-sized
 * `pixels` buffer plus a trimmed `overscan` buffer when pixels extend outside
 * `[0..docW, 0..docH]`.
 */
function imageDataToLayerBuffers(
  img: { data: Uint8ClampedArray | Uint8Array; width: number; height: number },
  left: number,
  top: number,
  docW: number,
  docH: number
): { pixels: Uint32Array; overscan?: LayerOverscan } {
  const pixels = new Uint32Array(docW * docH);
  const srcW = img.width;
  const srcH = img.height;
  const src = img.data;

  // Clip intersection with canvas bounds
  const dstX0 = Math.max(0, left);
  const dstY0 = Math.max(0, top);
  const dstX1 = Math.min(docW, left + srcW);
  const dstY1 = Math.min(docH, top + srcH);

  for (let dy = dstY0; dy < dstY1; dy++) {
    const sy = dy - top;
    const dstRow = dy * docW;
    const srcRow = sy * srcW * 4;
    for (let dx = dstX0; dx < dstX1; dx++) {
      const sx = dx - left;
      const si = srcRow + sx * 4;
      const a = src[si + 3];
      if (a === 0) continue;
      pixels[dstRow + dx] = packRgba(src[si], src[si + 1], src[si + 2], a);
    }
  }

  // Detect any opaque/non-zero pixels strictly outside canvas bounds
  let minOutX = Infinity;
  let minOutY = Infinity;
  let maxOutX = -Infinity;
  let maxOutY = -Infinity;
  let hasOutside = false;

  if (left < 0 || top < 0 || left + srcW > docW || top + srcH > docH) {
    for (let sy = 0; sy < srcH; sy++) {
      const wy = top + sy;
      const rowOutsideY = wy < 0 || wy >= docH;
      const srcRow = sy * srcW * 4;
      for (let sx = 0; sx < srcW; sx++) {
        const si = srcRow + sx * 4;
        if (src[si + 3] === 0) continue;
        const wx = left + sx;
        if (rowOutsideY || wx < 0 || wx >= docW) {
          hasOutside = true;
          if (wx < minOutX) minOutX = wx;
          if (wx > maxOutX) maxOutX = wx;
          if (wy < minOutY) minOutY = wy;
          if (wy > maxOutY) maxOutY = wy;
        }
      }
    }
  }

  if (!hasOutside) {
    return { pixels };
  }

  // Also include canvas rect in overscan bounds (matching `layerOverscan.ts` invariant)
  const trimMinX = Math.min(minOutX, 0);
  const trimMinY = Math.min(minOutY, 0);
  const trimMaxX = Math.max(maxOutX + 1, docW);
  const trimMaxY = Math.max(maxOutY + 1, docH);
  const trimW = trimMaxX - trimMinX;
  const trimH = trimMaxY - trimMinY;
  const ovPixels = new Uint32Array(trimW * trimH);

  // Copy canvas area first
  for (let y = 0; y < docH; y++) {
    ovPixels.set(
      pixels.subarray(y * docW, (y + 1) * docW),
      (y - trimMinY) * trimW + (0 - trimMinX)
    );
  }
  // Copy outside source pixels
  for (let sy = 0; sy < srcH; sy++) {
    const wy = top + sy;
    const rowOutsideY = wy < 0 || wy >= docH;
    const srcRow = sy * srcW * 4;
    const dstRow = (wy - trimMinY) * trimW;
    for (let sx = 0; sx < srcW; sx++) {
      const wx = left + sx;
      if (!rowOutsideY && wx >= 0 && wx < docW) continue;
      const si = srcRow + sx * 4;
      const a = src[si + 3];
      if (a === 0) continue;
      ovPixels[dstRow + (wx - trimMinX)] = packRgba(src[si], src[si + 1], src[si + 2], a);
    }
  }

  return {
    pixels,
    overscan: {
      offsetX: -trimMinX,
      offsetY: -trimMinY,
      width: trimW,
      height: trimH,
      pixels: ovPixels,
    },
  };
}

function hasRealPixelMask(layer: AgPsdLayer): boolean {
  const m = layer.mask;
  if (!m || m.disabled) return false;
  const w = (m.right ?? 0) - (m.left ?? 0);
  const h = (m.bottom ?? 0) - (m.top ?? 0);
  // Ignore default empty 0×0 vector/adjustment layer masks
  if (w <= 0 || h <= 0) return false;
  return true;
}

/**
 * Parses a `.psd` / `.psb` binary buffer into Pryma's intermediate model.
 * Pixels and embedded Smart Object bytes (`lnk2`) stay lazy until selected.
 */
export function parsePsdBuffer(
  bytes: Uint8Array,
  fileName: string,
  filePath: string | null = null
): ParsedPsdDocument {
  ensureAgPsdCanvas();

  const preScan = preScanPsdMetadata(bytes);
  const colorModeLabel = COLOR_MODE_LABELS[preScan.colorMode] ?? `Mode ${preScan.colorMode}`;

  if (
    preScan.colorMode !== 3 && // RGB
    preScan.colorMode !== 1 && // Grayscale
    preScan.colorMode !== 2 && // Indexed
    preScan.colorMode !== 0 // Bitmap
  ) {
    throw new Error(
      `Unsupported PSD color mode: ${colorModeLabel}. Convert the file to RGB in Photoshop before importing.`
    );
  }

  const issues: PsdImportIssue[] = [];
  let issueSeq = 0;
  const addIssue = (
    severity: PsdImportIssue["severity"],
    category: PsdImportIssue["category"],
    message: string,
    node?: { id: string; name: string }
  ): string => {
    const id = `psd-issue-${++issueSeq}`;
    issues.push({
      id,
      severity,
      category,
      nodeId: node?.id,
      nodeName: node?.name,
      message,
    });
    return id;
  };

  if (preScan.colorMode !== 3) {
    addIssue(
      "warning",
      "color-mode",
      `Document color mode is ${colorModeLabel}; colors will be converted to 8-bit RGBA.`
    );
  }
  if (preScan.depth !== 8) {
    addIssue(
      "warning",
      "bit-depth",
      `Document bit depth is ${preScan.depth}-bit; pixels will be converted to 8-bit RGBA.`
    );
  }
  if (preScan.timelineInfo && !Number.isInteger(preScan.timelineInfo.frameRate)) {
    addIssue(
      "warning",
      "timeline",
      `Non-integer PSD frame rate (${preScan.timelineInfo.frameRate} FPS). Round to an integer FPS before importing.`
    );
  }

  // Mask out buggy `8BIMPxSc` keys ONLY at exact pre-scanned header offsets so ag-psd doesn't crash on video layers
  let bytesForAgPsd = bytes;
  if (preScan.pxScKeyOffsets.length > 0) {
    const copy = bytes.slice();
    for (const off of preScan.pxScKeyOffsets) {
      copy[off] = 0x50; // 'P'
      copy[off + 1] = 0x78; // 'x'
      copy[off + 2] = 0x58; // 'X'
      copy[off + 3] = 0x5f; // '_'
    }
    bytesForAgPsd = copy;
  }

  const psd = readPsd(bytesForAgPsd, {
    skipCompositeImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
    useImageData: true,
    useRawData: true,
    skipLayerImageData: false,
    imageResourcesWhitelist: [],
  });

  // Index pre-scanned metadata by `lyid` (unique) and fallback stack order
  const metaByLyid = new Map<number, PsdRawLayerMeta>();
  const nonEndMetas: PsdRawLayerMeta[] = [];
  for (const m of preScan.layers) {
    if (m.lyid !== undefined) metaByLyid.set(m.lyid, m);
    if (!m.isFolderEnd) nonEndMetas.push(m);
  }

  const stats = {
    layers: 0,
    folders: 0,
    animatedLayers: 0,
    keyframes: 0,
    smartObjects: 0,
    shapes: 0,
    masks: 0,
    clipped: 0,
    fxLayers: 0,
    adjustments: 0,
    videos: 0,
    overscanLayers: 0,
  };

  let fallbackCounter = 0;

  const convertNode = (agLayer: AgPsdLayer): ParsedPsdNode => {
    const lyid = typeof agLayer.id === "number" ? agLayer.id : undefined;
    const meta =
      (lyid !== undefined ? metaByLyid.get(lyid) : undefined) ??
      nonEndMetas[fallbackCounter++];
    const isFolder = Array.isArray(agLayer.children);
    const id = lyid !== undefined ? `psd-ly-${lyid}` : `psd-idx-${meta?.recordIndex ?? fallbackCounter}`;
    const name = meta?.name || agLayer.name || (isFolder ? "Group" : "Layer");
    const blendRaw = meta?.blendRaw ?? "norm";
    const blend = mapPsdBlendMode(blendRaw);
    const left = Math.round(agLayer.left ?? meta?.left ?? 0);
    const top = Math.round(agLayer.top ?? meta?.top ?? 0);
    const right = Math.round(agLayer.right ?? meta?.right ?? left);
    const bottom = Math.round(agLayer.bottom ?? meta?.bottom ?? top);
    const hasOverscan =
      !isFolder &&
      right > left &&
      bottom > top &&
      (left < 0 || top < 0 || right > preScan.width || bottom > preScan.height);
    const isVideo = Boolean(meta?.isVideo);
    const isText = Boolean(meta?.isText || agLayer.text);
    const isShape = Boolean(meta?.isShape || agLayer.vectorMask);
    const shapeData = !isFolder && isShape ? extractShapeLayerData(agLayer) ?? undefined : undefined;
    const isAdjustment = Boolean(meta?.adjustmentKey);
    const isSmartObject = Boolean(meta?.hasSmartObject || agLayer.placedLayer);
    const hasPixelMask = !isAdjustment && hasRealPixelMask(agLayer);
    const smartLink = meta?.smartMeta?.placedId
      ? preScan.smartLinks.get(meta.smartMeta.placedId)
      : undefined;
    const styles = meta?.styles ?? [];
    const smartFilters = meta?.smartFilters ?? [];
    const hasDisabledFx = Boolean(
      meta?.hasLayerEffects && styles.length === 0 && smartFilters.length === 0
    );
    const opacity =
      typeof agLayer.opacity === "number"
        ? Math.max(0, Math.min(100, Math.round(agLayer.opacity * 100)))
        : meta
          ? Math.max(0, Math.min(100, Math.round((meta.opacity / 255) * 100)))
          : 100;

    const issueIds: string[] = [];
    const noteIssue = (
      severity: PsdImportIssue["severity"],
      category: PsdImportIssue["category"],
      message: string
    ) => {
      issueIds.push(addIssue(severity, category, message, { id, name }));
    };

    if (isVideo) {
      stats.videos += 1;
      noteIssue(
        "warning",
        "video",
        `Video layer "${name}"${meta?.videoFileName ? ` (${meta.videoFileName})` : ""} is not supported and will be skipped.`
      );
    }
    if (blend.approximated && blendRaw !== "norm" && blendRaw !== "pass") {
      noteIssue(
        "info",
        "blend-mode",
        `Blend mode "${blendRaw}" mapped to "${blend.mode}".`
      );
    }
    if (isAdjustment && meta?.adjustmentKey) {
      stats.adjustments += 1;
      const adjLabel = ADJUSTMENT_LABELS[meta.adjustmentKey] ?? meta.adjustmentKey;
      const isSupportedAdj =
        (meta.adjustmentKey === "levl" && Boolean(meta.levels)) ||
        (meta.adjustmentKey === "hue2" && Boolean(meta.hsb)) ||
        (meta.adjustmentKey === "grdm" && Boolean(meta.gradientMap)) ||
        (meta.adjustmentKey === "post" && Boolean(meta.posterize));
      if (!isSupportedAdj) {
        noteIssue(
          "warning",
          "adjustment",
          `Adjustment layer "${adjLabel}" is not natively supported yet and will be skipped.`
        );
      }
    }
    if (isText) {
      noteIssue(
        "info",
        "text",
        `Text layer "${name}" will be imported as rasterized PSD pixels.`
      );
    }
    if (isSmartObject) {
      stats.smartObjects += 1;
      if (meta?.smartMeta?.hasWarp) {
        noteIssue(
          "warning",
          "smart-object",
          `Smart Object "${name}" uses warp; imported rendered pixels are preserved.`
        );
      }
    }
    if (isShape) stats.shapes += 1;
    if (hasPixelMask) stats.masks += 1;
    if (meta?.clipping) stats.clipped += 1;
    if (styles.some((s) => s.enabled) || smartFilters.some((f) => f.enabled && f.kind !== "unsupported")) {
      stats.fxLayers += 1;
    }
    for (const s of styles) {
      if (s.kind === "unsupported") {
        noteIssue(
          "warning",
          "style",
          `Layer style "${s.label}" on "${name}" is not supported and will be skipped.`
        );
      }
    }
    for (const f of smartFilters) {
      if (f.kind === "unsupported") {
        noteIssue(
          "warning",
          "style",
          `Smart filter "${f.label}" on "${name}" is not supported and will be skipped.`
        );
      }
    }
    if (hasOverscan) stats.overscanLayers += 1;

    const tl = meta?.timeline;
    const kfCount =
      (tl?.positionKeys.length ?? 0) +
      (tl?.opacityKeys.length ?? 0) +
      (tl?.transformKeys.length ?? 0);
    if (kfCount > 0) {
      stats.animatedLayers += 1;
      stats.keyframes += kfCount;
    }
    if (tl?.hasNegativeKeyTimes) {
      noteIssue(
        "info",
        "timeline",
        `Layer "${name}" has keyframes before its clip start time; values are clamped cleanly at frame start.`
      );
    }

    let children: ParsedPsdNode[] | undefined;
    let leafCount = isFolder ? 0 : 1;
    let hasAnimation = kfCount > 0;
    let hasWarning = issueIds.length > 0 && issues.some((it) => issueIds.includes(it.id) && it.severity === "warning");

    if (isFolder && agLayer.children) {
      stats.folders += 1;
      children = agLayer.children.map((ch) => convertNode(ch));
      for (const ch of children) {
        leafCount += ch.leafCount;
        if (ch.hasAnimation) hasAnimation = true;
        if (ch.hasWarning) hasWarning = true;
      }
    } else {
      stats.layers += 1;
    }

    const decodePixels =
      !isFolder && !isVideo && !isAdjustment
        ? () => {
            try {
              const img = getLayerImageData(agLayer);
              if (!img || img.width <= 0 || img.height <= 0) {
                return { pixels: new Uint32Array(preScan.width * preScan.height) };
              }
              return imageDataToLayerBuffers(
                { data: img.data as Uint8ClampedArray | Uint8Array, width: img.width, height: img.height },
                left,
                top,
                preScan.width,
                preScan.height
              );
            } catch {
              return { pixels: new Uint32Array(preScan.width * preScan.height) };
            }
          }
        : undefined;

    const decodeMask =
      hasPixelMask
        ? (): PsdLayerMaskData | null => {
            try {
              const maskImg = getLayerMaskImageData(agLayer);
              const m = agLayer.mask;
              if (!maskImg || !m) return null;
              const alphaBytes = new Uint8Array(maskImg.width * maskImg.height);
              for (let i = 0; i < alphaBytes.length; i++) {
                // ag-psd stores mask grayscale value in RGB channels
                alphaBytes[i] = maskImg.data[i * 4];
              }
              return {
                left: Math.round(m.left ?? 0),
                top: Math.round(m.top ?? 0),
                width: maskImg.width,
                height: maskImg.height,
                defaultColor: m.defaultColor ?? 255,
                disabled: Boolean(m.disabled),
                alphaBytes,
              };
            } catch {
              return null;
            }
          }
        : undefined;

    return {
      id,
      recordIndex: meta?.recordIndex ?? -1,
      lyid,
      kind: isFolder ? "folder" : "layer",
      name,
      visible: !agLayer.hidden,
      opacity,
      blendRaw,
      blendMode: blend.mode,
      blendApproximated: blend.approximated,
      isClipped: Boolean(agLayer.clipping || meta?.clipping),
      alphaLocked: Boolean(agLayer.transparencyProtected || meta?.alphaLocked),
      locked: Boolean(meta?.locked),
      color: mapPsdLayerColor(meta?.colorId ?? 0),
      left,
      top,
      right,
      bottom,
      hasOverscan,
      isVideo,
      videoFileName: meta?.videoFileName,
      isText,
      isShape,
      ...(shapeData ? { shapeData } : {}),
      isAdjustment,
      adjustmentKey: meta?.adjustmentKey,
      levels: meta?.levels,
      hsb: meta?.hsb,
      gradientMap: meta?.gradientMap,
      posterize: meta?.posterize,
      isSmartObject,
      smartMeta: meta?.smartMeta,
      smartLink,
      hasDisabledFx,
      styles,
      smartFilters,
      timeline: tl,
      hasPixelMask,
      decodePixels,
      decodeMask,
      children,
      leafCount,
      hasAnimation,
      hasWarning,
      issueIds,
    };
  };

  const children = (psd.children ?? []).map((ch) => convertNode(ch));

  return {
    fileName,
    filePath,
    version: preScan.version,
    width: preScan.width,
    height: preScan.height,
    depth: preScan.depth,
    colorMode: preScan.colorMode,
    colorModeLabel,
    totalLayers: stats.layers,
    totalFolders: stats.folders,
    timelineInfo: preScan.timelineInfo,
    smartLinks: preScan.smartLinks,
    rawBytes: bytes,
    children,
    issues,
    stats,
  };
}
