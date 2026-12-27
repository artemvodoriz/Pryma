/**
 * Pure pen-pressure math utilities for stylus/pen input
 * (brush size for Pencil/Eraser, opacity for Airbrush).
 */

export interface PressureToolPrefs {
  pencil: boolean;
  eraser: boolean;
  airbrush: boolean;
}

const DEFAULT_PREFS: PressureToolPrefs = {
  pencil: false,
  eraser: false,
  airbrush: false,
};

/**
 * Normalizes a raw PointerEvent pressure value for brush dynamics.
 * Returns 1.0 when pressure dynamics are disabled or when input is not a pen.
 */
export function normalizePressure(
  rawPressure: number | undefined,
  pointerType: string | undefined,
  enabled: boolean
): number {
  if (!enabled || pointerType !== "pen") {
    return 1;
  }
  if (rawPressure === undefined || !Number.isFinite(rawPressure)) {
    return 0;
  }
  if (rawPressure <= 0) return 0;
  if (rawPressure >= 1) return 1;
  return rawPressure;
}

/**
 * Applies exponential moving average smoothing to suppress stylus pressure jitter.
 */
export function smoothPressure(
  previous: number,
  next: number,
  alpha = 0.55
): number {
  return previous + (next - previous) * alpha;
}

/**
 * Computes the effective integer brush size for a given maximum size and normalized pressure [0..1].
 *
 * When `preserveParity` is true (default), odd max sizes scale along odd steps (1, 3, 5, ...)
 * and even max sizes scale along even steps (2, 4, 6, ...). This keeps the stamp center locked
 * to the exact same sub-pixel offset and prevents 0.5px wobble during pressure transitions.
 */
export function computeEffectiveBrushSize(
  maxSize: number,
  normalizedPressure: number,
  preserveParity = true
): number {
  const maxS = Math.max(1, Math.round(maxSize));
  if (maxS <= 1) return 1;

  const p = normalizedPressure <= 0 ? 0 : normalizedPressure >= 1 ? 1 : normalizedPressure;
  if (preserveParity) {
    const minS = (maxS & 1) === 1 ? 1 : 2;
    if (minS >= maxS) return maxS;
    const steps = (maxS - minS) / 2;
    return minS + Math.round(p * steps) * 2;
  }

  return Math.max(1, Math.min(maxS, Math.round(1 + (maxS - 1) * p)));
}

/**
 * Linearly interpolates between two effective brush sizes at parameter `t` in [0..1],
 * snapping to the same parity grid as `maxSize` when `preserveParity` is enabled.
 */
export function lerpBrushSize(
  size0: number,
  size1: number,
  t: number,
  maxSize: number,
  preserveParity = true
): number {
  if (size0 === size1) return size0;
  const maxS = Math.max(1, Math.round(maxSize));
  if (maxS <= 1) return 1;

  const raw = size0 + (size1 - size0) * t;
  if (preserveParity) {
    const minS = (maxS & 1) === 1 ? 1 : 2;
    if (minS >= maxS) return maxS;
    const snapped = minS + Math.round((raw - minS) / 2) * 2;
    return Math.max(minS, Math.min(maxS, snapped));
  }

  return Math.max(1, Math.min(maxS, Math.round(raw)));
}

/**
 * Computes the effective opacity [0..maxOpacity] for a given maximum opacity
 * and normalized pressure [0..1]. Used for Airbrush pressure-to-opacity scaling.
 */
export function computeEffectiveOpacity(
  maxOpacity: number,
  normalizedPressure: number
): number {
  const maxO = Math.max(0, Math.min(100, maxOpacity));
  if (maxO <= 0) return 0;
  const p = normalizedPressure <= 0 ? 0 : normalizedPressure >= 1 ? 1 : normalizedPressure;
  return maxO * p;
}

/**
 * Loads per-tool pressure-size toggle preferences from localStorage.
 */
export function loadPressurePrefs(storageKey: string): PressureToolPrefs {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<PressureToolPrefs>;
    return {
      pencil: Boolean(parsed.pencil),
      eraser: Boolean(parsed.eraser),
      airbrush: Boolean(parsed.airbrush),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/**
 * Persists per-tool pressure-size toggle preferences to localStorage.
 */
export function savePressurePrefs(
  storageKey: string,
  prefs: PressureToolPrefs
): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota/privacy errors.
  }
}
