export interface RgbColor {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
}

export interface HsvColor {
  h: number; // 0..360
  s: number; // 0..1
  v: number; // 0..1
}

export interface HslColor {
  h: number; // 0..360
  s: number; // 0..100
  l: number; // 0..100
}

export interface OklabColor {
  L: number; // 0..1
  a: number; // roughly -0.4..0.4
  b: number; // roughly -0.4..0.4
}

export interface OklchColor {
  l: number; // 0..100 (percent)
  c: number; // 0..0.4
  h: number; // 0..360
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function rgbToHsv(r: number, g: number, b: number, fallbackHue = 0): HsvColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = fallbackHue;
  if (d > 1e-6) {
    if (max === rn) {
      h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    } else if (max === gn) {
      h = ((bn - rn) / d + 2) * 60;
    } else {
      h = ((rn - gn) / d + 4) * 60;
    }
  }

  const s = max <= 1e-6 ? 0 : d / max;
  return { h: (h + 360) % 360, s, v: max };
}

export function hsvToRgb(h: number, s: number, v: number): RgbColor {
  const hn = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = v - c;

  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hn < 60) {
    rn = c;
    gn = x;
  } else if (hn < 120) {
    rn = x;
    gn = c;
  } else if (hn < 180) {
    gn = c;
    bn = x;
  } else if (hn < 240) {
    gn = x;
    bn = c;
  } else if (hn < 300) {
    rn = x;
    bn = c;
  } else {
    rn = c;
    bn = x;
  }

  return {
    r: Math.round(clamp((rn + m) * 255, 0, 255)),
    g: Math.round(clamp((gn + m) * 255, 0, 255)),
    b: Math.round(clamp((bn + m) * 255, 0, 255)),
  };
}

export function rgbToHsl(r: number, g: number, b: number, fallbackHue = 0): HslColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;

  let h = fallbackHue;
  let s = 0;

  if (d > 1e-6) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) {
      h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    } else if (max === gn) {
      h = ((bn - rn) / d + 2) * 60;
    } else {
      h = ((rn - gn) / d + 4) * 60;
    }
  }

  return {
    h: Math.round((h + 360) % 360),
    s: Math.round(clamp(s * 100, 0, 100)),
    l: Math.round(clamp(l * 100, 0, 100)),
  };
}

export function hslToRgb(h: number, s: number, l: number): RgbColor {
  const hn = (((h % 360) + 360) % 360) / 360;
  const sn = clamp(s / 100, 0, 1);
  const ln = clamp(l / 100, 0, 1);

  if (sn === 0) {
    const gray = Math.round(ln * 255);
    return { r: gray, g: gray, b: gray };
  }

  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  const hue2rgb = (t: number): number => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };

  return {
    r: Math.round(clamp(hue2rgb(hn + 1 / 3) * 255, 0, 255)),
    g: Math.round(clamp(hue2rgb(hn) * 255, 0, 255)),
    b: Math.round(clamp(hue2rgb(hn - 1 / 3) * 255, 0, 255)),
  };
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * clamped ** (1 / 2.4) - 0.055;
}

/**
 * Converts sRGB (0..255) into perceptually uniform OKLab coordinates.
 */
export function rgbToOklab(r: number, g: number, b: number): OklabColor {
  const lr = srgbToLinear(r / 255);
  const lg = srgbToLinear(g / 255);
  const lb = srgbToLinear(b / 255);

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

export function rgbToOklch(r: number, g: number, b: number, fallbackHue = 0): OklchColor {
  const lab = rgbToOklab(r, g, b);
  const C = Math.hypot(lab.a, lab.b);
  const H = C > 1e-4 ? (Math.atan2(lab.b, lab.a) * (180 / Math.PI) + 360) % 360 : fallbackHue;

  return {
    l: clamp(lab.L * 100, 0, 100),
    c: clamp(C, 0, 0.4),
    h: ((H % 360) + 360) % 360,
  };
}

/**
 * Returns the Euclidean perceptual distance between two OKLab colors.
 */
export function oklabDistance(x: OklabColor, y: OklabColor): number {
  const dL = x.L - y.L;
  const da = x.a - y.a;
  const db = x.b - y.b;
  return Math.sqrt(dL * dL + da * da + db * db);
}

/**
 * Returns the shortest signed angle difference in degrees (-180..180].
 */
export function shortestHueDelta(fromDeg: number, toDeg: number): number {
  let delta = ((toDeg - fromDeg) % 360 + 540) % 360 - 180;
  if (delta <= -180) delta += 360;
  return delta;
}

/**
 * Interpolates between two OKLCH colors along the shortest hue arc while
 * preserving chroma cleanly when one endpoint is achromatic.
 */
export function interpolateOklch(
  from: OklchColor,
  to: OklchColor,
  t: number
): OklchColor {
  const k = clamp(t, 0, 1);
  const fromNeutral = from.c < 0.015;
  const toNeutral = to.c < 0.015;

  let h: number;
  if (fromNeutral && toNeutral) {
    h = from.h;
  } else if (fromNeutral) {
    h = to.h;
  } else if (toNeutral) {
    h = from.h;
  } else {
    h = (from.h + shortestHueDelta(from.h, to.h) * k + 360) % 360;
  }

  return {
    l: from.l + (to.l - from.l) * k,
    c: from.c + (to.c - from.c) * k,
    h,
  };
}

function oklabToLinearSrgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function isInGamut(rgb: [number, number, number]): boolean {
  const eps = -1e-4;
  return (
    rgb[0] >= eps &&
    rgb[0] <= 1 - eps &&
    rgb[1] >= eps &&
    rgb[1] <= 1 - eps &&
    rgb[2] >= eps &&
    rgb[2] <= 1 - eps
  );
}

/**
 * Returns the maximum in-gamut sRGB Chroma for the given OKLCH Lightness and Hue.
 */
export function getMaxOklchChroma(lPercent: number, h: number): number {
  const L = clamp(lPercent / 100, 0, 1);
  if (L <= 0 || L >= 1) return 0.01;

  const rad = (((h % 360) + 360) % 360) * (Math.PI / 180);
  const cosH = Math.cos(rad);
  const sinH = Math.sin(rad);

  let low = 0;
  let high = 0.37;
  for (let i = 0; i < 14; i++) {
    const mid = (low + high) * 0.5;
    if (isInGamut(oklabToLinearSrgb(L, mid * cosH, mid * sinH))) {
      low = mid;
    } else {
      high = mid;
    }
  }
  return Math.max(0.005, low);
}

/**
 * Converts OKLCH (L in 0..100, C in 0..0.4, H in 0..360) to sRGB using
 * chroma reduction binary search so out-of-gamut colors preserve hue and lightness.
 */
export function oklchToRgb(lPercent: number, c: number, h: number): RgbColor {
  const L = clamp(lPercent / 100, 0, 1);
  if (L <= 0) return { r: 0, g: 0, b: 0 };
  if (L >= 1) return { r: 255, g: 255, b: 255 };

  const rad = (((h % 360) + 360) % 360) * (Math.PI / 180);
  const cosH = Math.cos(rad);
  const sinH = Math.sin(rad);

  const initialC = clamp(c, 0, 0.4);
  let linear = oklabToLinearSrgb(L, initialC * cosH, initialC * sinH);

  if (!isInGamut(linear)) {
    let low = 0;
    let high = initialC;
    for (let i = 0; i < 12; i++) {
      const mid = (low + high) * 0.5;
      const test = oklabToLinearSrgb(L, mid * cosH, mid * sinH);
      if (isInGamut(test)) {
        low = mid;
        linear = test;
      } else {
        high = mid;
      }
    }
    linear = oklabToLinearSrgb(L, low * cosH, low * sinH);
  }

  return {
    r: Math.round(clamp(linearToSrgb(linear[0]) * 255, 0, 255)),
    g: Math.round(clamp(linearToSrgb(linear[1]) * 255, 0, 255)),
    b: Math.round(clamp(linearToSrgb(linear[2]) * 255, 0, 255)),
  };
}

/**
 * Converts OKLab coordinates to gamut-mapped sRGB (0..255).
 */
export function oklabToRgb(lab: OklabColor): RgbColor {
  const c = Math.hypot(lab.a, lab.b);
  const h = c > 1e-4 ? (Math.atan2(lab.b, lab.a) * (180 / Math.PI) + 360) % 360 : 0;
  return oklchToRgb(lab.L * 100, c, h);
}

export function rgbToCss(rgb: RgbColor): string {
  return `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
}
