import type {
  DocumentNode,
  FxCategory,
  GradientMapEffect,
  HsbEffect,
  LayerFxItem,
  LayerFxKind,
  LevelsEffect,
} from "./types";

export const FX_CATEGORY_ORDER: readonly FxCategory[] = [
  "adjustment",
  "style",
  "filter",
];

export const FX_CATEGORY_LABELS: Record<FxCategory, string> = {
  adjustment: "Adjustments",
  style: "Styles",
  filter: "Filters",
};

export const FX_KIND_LABELS: Record<LayerFxKind, string> = {
  levels: "Levels",
  hsb: "Hue / Saturation",
  "gradient-map": "Gradient Map",
  outline: "Outline",
  overlay: "Overlay",
  "shadow-glow": "Shadow / Glow",
  "gaussian-blur": "Gaussian Blur",
  "motion-blur": "Motion Blur",
  "add-noise": "Add Noise",
  posterize: "Posterize",
  mosaic: "Mosaic",
};

let fxIdCounter = 0;

/**
 * Generates a unique identifier for a layer effect entry.
 */
export function generateFxId(kind: LayerFxKind): string {
  fxIdCounter += 1;
  return `fx-${kind}-${Date.now().toString(36)}-${fxIdCounter}`;
}

function isLevelsDefault(levels?: LevelsEffect | null): boolean {
  if (!levels) return true;
  return (
    Math.round(levels.inBlack) === 0 &&
    Math.abs(levels.gamma - 1) < 0.005 &&
    Math.round(levels.inWhite) === 255 &&
    Math.round(levels.outBlack) === 0 &&
    Math.round(levels.outWhite) === 255
  );
}

function isHsbDefault(hsb?: HsbEffect | null): boolean {
  if (!hsb) return true;
  return (
    Math.round(hsb.hue) === 0 &&
    Math.round(hsb.saturation) === 0 &&
    Math.round(hsb.brightness) === 0
  );
}

/**
 * Deep-clones a single layer effect item.
 */
export function cloneFxItem(item: LayerFxItem, freshId = false): LayerFxItem {
  const id = freshId ? generateFxId(item.kind) : item.id;
  switch (item.kind) {
    case "levels":
      return { id, category: "adjustment", kind: "levels", enabled: item.enabled, params: { ...item.params } };
    case "hsb":
      return { id, category: "adjustment", kind: "hsb", enabled: item.enabled, params: { ...item.params } };
    case "gradient-map":
      return {
        id,
        category: "adjustment",
        kind: "gradient-map",
        enabled: item.enabled,
        params: {
          stops: item.params.stops.map((s) => ({ ...s })),
          opacity: item.params.opacity,
          blendMode: item.params.blendMode,
          ...(item.params.steps !== undefined ? { steps: item.params.steps } : {}),
          ...(item.params.artistic !== undefined ? { artistic: item.params.artistic } : {}),
          ...(item.params.hueShift !== undefined ? { hueShift: item.params.hueShift } : {}),
          ...(item.params.dither !== undefined ? { dither: item.params.dither } : {}),
        },
      };
    case "outline":
      return { id, category: "style", kind: "outline", enabled: item.enabled, params: { ...item.params } };
    case "overlay":
      return {
        id,
        category: "style",
        kind: "overlay",
        enabled: item.enabled,
        params: {
          ...item.params,
          ...(item.params.stops ? { stops: item.params.stops.map((s) => ({ ...s })) } : {}),
        },
      };
    case "shadow-glow":
      return { id, category: "style", kind: "shadow-glow", enabled: item.enabled, params: { ...item.params } };
    case "gaussian-blur":
      return { id, category: "filter", kind: "gaussian-blur", enabled: item.enabled, params: { ...item.params } };
    case "motion-blur":
      return { id, category: "filter", kind: "motion-blur", enabled: item.enabled, params: { ...item.params } };
    case "add-noise":
      return { id, category: "filter", kind: "add-noise", enabled: item.enabled, params: { ...item.params } };
    case "posterize":
      return { id, category: "filter", kind: "posterize", enabled: item.enabled, params: { ...item.params } };
    case "mosaic":
      return { id, category: "filter", kind: "mosaic", enabled: item.enabled, params: { ...item.params } };
  }
}

/**
 * Deep-clones an array of layer effect items.
 */
export function cloneFxList(list?: LayerFxItem[] | null, freshIds = false): LayerFxItem[] | undefined {
  if (!list || list.length === 0) return undefined;
  return list.map((item) => cloneFxItem(item, freshIds));
}

/**
 * Returns the node's FX stack, falling back to synthesizing entries from
 * legacy `node.levels` / `node.hsb` fields when `node.fx` is absent.
 */
export function getNodeFxList(node: Pick<DocumentNode, "fx" | "levels" | "hsb">): LayerFxItem[] {
  if (node.fx && node.fx.length > 0) {
    return node.fx;
  }
  const synthesized: LayerFxItem[] = [];
  if (node.levels && !isLevelsDefault(node.levels)) {
    synthesized.push({
      id: "fx-levels-legacy",
      category: "adjustment",
      kind: "levels",
      enabled: true,
      params: { ...node.levels },
    });
  }
  if (node.hsb && !isHsbDefault(node.hsb)) {
    synthesized.push({
      id: "fx-hsb-legacy",
      category: "adjustment",
      kind: "hsb",
      enabled: true,
      params: { ...node.hsb },
    });
  }
  return synthesized;
}

/**
 * Normalizes a serialized FX list together with legacy `levels` / `hsb` fields
 * so old `.pryma` documents seamlessly populate `node.fx`.
 */
export function migrateLegacyFx(
  fx: LayerFxItem[] | undefined,
  levels: LevelsEffect | undefined,
  hsb: HsbEffect | undefined
): LayerFxItem[] | undefined {
  if (Array.isArray(fx) && fx.length > 0) {
    return fx.map((item) => cloneFxItem(item));
  }
  const migrated: LayerFxItem[] = [];
  if (levels && !isLevelsDefault(levels)) {
    migrated.push({
      id: generateFxId("levels"),
      category: "adjustment",
      kind: "levels",
      enabled: true,
      params: { ...levels },
    });
  }
  if (hsb && !isHsbDefault(hsb)) {
    migrated.push({
      id: generateFxId("hsb"),
      category: "adjustment",
      kind: "hsb",
      enabled: true,
      params: { ...hsb },
    });
  }
  return migrated.length > 0 ? migrated : undefined;
}

/**
 * Returns the effective Levels adjustment for compositing, honoring `enabled` in `node.fx`.
 */
export function getEffectiveNodeLevels(
  node: Pick<DocumentNode, "fx" | "levels">
): LevelsEffect | undefined {
  if (node.fx) {
    const entry = node.fx.find((item) => item.kind === "levels");
    if (entry) {
      return entry.enabled ? entry.params : undefined;
    }
  }
  return node.levels;
}

/**
 * Returns the effective HSB adjustment for compositing, honoring `enabled` in `node.fx`.
 */
export function getEffectiveNodeHsb(
  node: Pick<DocumentNode, "fx" | "hsb">
): HsbEffect | undefined {
  if (node.fx) {
    const entry = node.fx.find((item) => item.kind === "hsb");
    if (entry) {
      return entry.enabled ? entry.params : undefined;
    }
  }
  return node.hsb;
}

/**
 * Returns all enabled Gradient Map adjustments on a node in stack order.
 */
export function getEffectiveNodeGradientMaps(
  node: Pick<DocumentNode, "fx">
): GradientMapEffect[] {
  if (!node.fx) return [];
  const out: GradientMapEffect[] = [];
  for (const item of node.fx) {
    if (item.kind === "gradient-map" && item.enabled && item.params.opacity > 0) {
      out.push(item.params);
    }
  }
  return out;
}

/**
 * Derives legacy `levels` and `hsb` properties from an FX stack so older
 * code paths and timeline metadata stay synchronized.
 */
export function deriveLegacyAdjustmentsFromFx(fx?: LayerFxItem[] | null): {
  levels: LevelsEffect | undefined;
  hsb: HsbEffect | undefined;
} {
  if (!fx || fx.length === 0) {
    return { levels: undefined, hsb: undefined };
  }
  const levelsItem = fx.find((item): item is Extract<LayerFxItem, { kind: "levels" }> => item.kind === "levels");
  const hsbItem = fx.find((item): item is Extract<LayerFxItem, { kind: "hsb" }> => item.kind === "hsb");
  return {
    levels: levelsItem && !isLevelsDefault(levelsItem.params) ? { ...levelsItem.params } : undefined,
    hsb: hsbItem && !isHsbDefault(hsbItem.params) ? { ...hsbItem.params } : undefined,
  };
}

/**
 * Upserts a single-instance legacy adjustment (`levels` or `hsb`) into a cloned FX list.
 * Preserves the existing entry ID and `enabled` flag unless explicitly provided.
 */
export function upsertLegacyAdjustmentInFx(
  currentFx: LayerFxItem[] | undefined,
  kind: "levels" | "hsb",
  value: LevelsEffect | HsbEffect | undefined,
  forceEnabled?: boolean
): LayerFxItem[] | undefined {
  const list = currentFx ? currentFx.map((i) => cloneFxItem(i)) : [];
  const idx = list.findIndex((i) => i.kind === kind);

  const isEmpty =
    !value ||
    (kind === "levels"
      ? isLevelsDefault(value as LevelsEffect)
      : isHsbDefault(value as HsbEffect));

  if (isEmpty) {
    if (idx !== -1) list.splice(idx, 1);
    return list.length > 0 ? list : undefined;
  }

  if (idx !== -1) {
    const existing = list[idx];
    if (kind === "levels") {
      list[idx] = {
        id: existing.id,
        category: "adjustment",
        kind: "levels",
        enabled: forceEnabled ?? existing.enabled,
        params: { ...(value as LevelsEffect) },
      };
    } else {
      list[idx] = {
        id: existing.id,
        category: "adjustment",
        kind: "hsb",
        enabled: forceEnabled ?? existing.enabled,
        params: { ...(value as HsbEffect) },
      };
    }
  } else {
    if (kind === "levels") {
      list.push({
        id: generateFxId("levels"),
        category: "adjustment",
        kind: "levels",
        enabled: forceEnabled ?? true,
        params: { ...(value as LevelsEffect) },
      });
    } else {
      list.push({
        id: generateFxId("hsb"),
        category: "adjustment",
        kind: "hsb",
        enabled: forceEnabled ?? true,
        params: { ...(value as HsbEffect) },
      });
    }
  }

  return list;
}

/**
 * Returns a short single-line parameter summary for display in the FX popover.
 */
export function getFxSummary(item: LayerFxItem): string {
  switch (item.kind) {
    case "levels":
      return `${Math.round(item.params.inBlack)} · ${item.params.gamma.toFixed(2)} · ${Math.round(item.params.inWhite)}`;
    case "hsb": {
      const h = Math.round(item.params.hue);
      const s = Math.round(item.params.saturation);
      const b = Math.round(item.params.brightness);
      return `H${h >= 0 ? `+${h}` : h} S${s >= 0 ? `+${s}` : s} B${b >= 0 ? `+${b}` : b}`;
    }
    case "gradient-map": {
      const parts: string[] = [];
      if (item.params.steps && item.params.steps >= 2) {
        parts.push(`${Math.round(item.params.steps)} stp`);
      } else {
        parts.push(`${item.params.stops.length} stops`);
      }
      if (item.params.artistic) parts.push("OKLCH");
      if (item.params.dither === "bayer2") parts.push("2×2");
      else if (item.params.dither === "bayer4") parts.push("4×4");
      parts.push(`${Math.round(item.params.opacity)}%`);
      return parts.join(" · ");
    }
    case "outline":
      return `${item.params.size}px · ${item.params.pixelMode}`;
    case "overlay":
      return `${item.params.mode === "solid" ? "Solid" : "Grad"} · ${Math.round(item.params.opacity)}%`;
    case "shadow-glow":
      return `${item.params.mode === "outer" ? "Outer" : "Inner"} · ${item.params.blur}px`;
    case "gaussian-blur":
      return `${item.params.radius}px`;
    case "motion-blur":
      return `${item.params.distance}px · ${Math.round(item.params.angleDeg)}°`;
    case "add-noise":
      return `${Math.round(item.params.amount)}%`;
    case "posterize":
      return `${item.params.levels} lvls`;
    case "mosaic":
      return `${item.params.blockSize}px`;
  }
}

/**
 * Returns true if the FX stack contains at least one enabled item.
 */
export function hasEnabledFx(node: Pick<DocumentNode, "fx" | "levels" | "hsb">): boolean {
  const list = getNodeFxList(node);
  return list.some((item) => item.enabled);
}

/**
 * Returns the order index of an FX category for grouped rendering.
 */
export function getFxCategoryOrder(category: FxCategory): number {
  return FX_CATEGORY_ORDER.indexOf(category);
}

/**
 * Groups an FX list into ordered category buckets, omitting empty categories.
 */
export function groupFxByCategory(
  list: LayerFxItem[]
): Array<{ category: FxCategory; label: string; items: LayerFxItem[] }> {
  const result: Array<{ category: FxCategory; label: string; items: LayerFxItem[] }> = [];
  for (const category of FX_CATEGORY_ORDER) {
    const items = list.filter((item) => item.category === category);
    if (items.length > 0) {
      result.push({ category, label: FX_CATEGORY_LABELS[category], items });
    }
  }
  return result;
}
