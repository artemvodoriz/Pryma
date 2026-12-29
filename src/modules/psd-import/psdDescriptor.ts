import {
  packRgba,
  type BlendMode,
  type GradientMapEffect,
  type GradientMapStop,
  type HsbEffect,
  type LevelsEffect,
  type PosterizeFilter,
} from "../../core";
import type {
  PsdInterpStyle,
  PsdLayerTimeline,
  PsdOpacityKey,
  PsdPositionKey,
  PsdRationalTime,
  PsdRawFilterEntry,
  PsdRawLayerMeta,
  PsdRawStyleEntry,
  PsdSmartLinkMeta,
  PsdSmartObjectMeta,
  PsdTimelineInfo,
  PsdTransformKey,
} from "./psdTypes";

const TAGS_8BYTE_PSB = new Set([
  "LMsk",
  "Lr16",
  "Lr32",
  "Layr",
  "Mt16",
  "Mt32",
  "Mtrn",
  "Alph",
  "FMsk",
  "lnk2",
  "FEid",
  "FXid",
  "PxSD",
]);

const ADJUSTMENT_TAG_KEYS = new Set([
  "levl",
  "hue2",
  "grdm",
  "curv",
  "blnc",
  "brit",
  "nvrt",
  "post",
  "thrs",
  "selc",
  "mixr",
  "clrB",
  "vibA",
  "phfl",
  "blbw",
  "expA",
  "SoCo",
  "GdFl",
  "PtFl",
  "clrL",
]);

const UNSUPPORTED_STYLE_LABELS: Record<string, string> = {
  ebbl: "Bevel & Emboss",
  ChFX: "Satin",
  patternFill: "Pattern Overlay",
};

const SMART_FILTER_LABELS: Record<string, string> = {
  GsnB: "Gaussian Blur",
  MtnB: "Motion Blur",
  AdNs: "Add Noise",
  Pstr: "Posterize",
  "Msc ": "Mosaic",
  HStr: "Hue/Saturation",
  Lvls: "Levels",
  GdMp: "Gradient Map",
};

/** Maps Photoshop 4-char blend mode keys onto Pryma's 14 blend modes. */
const PSD_BLEND_MAP: Record<string, { mode: BlendMode; approximated: boolean }> = {
  pass: { mode: "pass-through", approximated: false },
  norm: { mode: "normal", approximated: false },
  mul: { mode: "multiply", approximated: false },
  "mul ": { mode: "multiply", approximated: false },
  dark: { mode: "darken", approximated: false },
  idiv: { mode: "deep-shadow", approximated: true },
  lbrn: { mode: "deep-shadow", approximated: true },
  fdiv: { mode: "deep-shadow", approximated: true },
  dkCl: { mode: "darken", approximated: true },
  scrn: { mode: "screen", approximated: false },
  lddg: { mode: "linear-dodge", approximated: false },
  "div ": { mode: "linear-dodge", approximated: true },
  lite: { mode: "surface-light", approximated: true },
  lgCl: { mode: "surface-light", approximated: true },
  over: { mode: "overlay", approximated: false },
  sLit: { mode: "soft-light", approximated: false },
  hLit: { mode: "overlay", approximated: true },
  vLit: { mode: "neon", approximated: true },
  lLit: { mode: "neon", approximated: true },
  pLit: { mode: "neon", approximated: true },
  hMix: { mode: "neon", approximated: true },
  diff: { mode: "difference", approximated: false },
  smud: { mode: "difference", approximated: true },
  fsub: { mode: "difference", approximated: true },
  "colr": { mode: "color", approximated: false },
  "hue ": { mode: "color", approximated: true },
  "lum ": { mode: "color", approximated: true },
  "sat ": { mode: "saturation", approximated: false },
};

/** Maps Photoshop `lclr` color index (0..7+) onto Pryma UI palette tokens. */
export function mapPsdLayerColor(colorId: number): string | null {
  switch (colorId) {
    case 1:
      return "palette:0"; // Red
    case 2:
      return "palette:1"; // Orange
    case 3:
      return "palette:2"; // Yellow
    case 4:
      return "palette:3"; // Green
    case 5:
      return "palette:5"; // Blue
    case 6:
      return "palette:6"; // Violet
    case 7:
      return "palette:9"; // Gray -> warm amber fallback? Keep null so neutral stays clean.
    case 8:
      return "palette:7"; // Magenta / Fuchsia
    case 9:
      return "palette:4"; // Seafoam / Cyan
    case 10:
      return "palette:11"; // Indigo / Mint
    default:
      return null;
  }
}

export function mapPsdBlendMode(blendRaw: string): {
  mode: BlendMode;
  approximated: boolean;
} {
  const mapped = PSD_BLEND_MAP[blendRaw];
  if (mapped) return mapped;
  return { mode: "normal", approximated: true };
}

class BinaryCursor {
  readonly view: DataView;
  readonly bytes: Uint8Array;
  offset: number;

  constructor(bytes: Uint8Array, offset = 0) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.offset = offset;
  }

  readAscii(len: number): string {
    let s = "";
    const end = Math.min(this.bytes.length, this.offset + len);
    for (let i = this.offset; i < end; i++) {
      s += String.fromCharCode(this.bytes[i]);
    }
    this.offset = end;
    return s;
  }

  readUint8(): number {
    return this.bytes[this.offset++];
  }

  readInt16(): number {
    const v = this.view.getInt16(this.offset, false);
    this.offset += 2;
    return v;
  }

  readUint16(): number {
    const v = this.view.getUint16(this.offset, false);
    this.offset += 2;
    return v;
  }

  readInt32(): number {
    const v = this.view.getInt32(this.offset, false);
    this.offset += 4;
    return v;
  }

  readUint32(): number {
    const v = this.view.getUint32(this.offset, false);
    this.offset += 4;
    return v;
  }

  readUint64AsNumber(): number {
    const hi = this.view.getUint32(this.offset, false);
    const lo = this.view.getUint32(this.offset + 4, false);
    this.offset += 8;
    return hi * 0x100000000 + lo;
  }

  readFloat64(): number {
    const v = this.view.getFloat64(this.offset, false);
    this.offset += 8;
    return v;
  }

  readUnicodeString(): string {
    const count = this.readUint32();
    let s = "";
    for (let i = 0; i < count; i++) {
      if (this.offset + 2 > this.bytes.length) break;
      const code = this.view.getUint16(this.offset, false);
      this.offset += 2;
      if (code !== 0) s += String.fromCharCode(code);
    }
    return s;
  }

  readDescriptorId(): string {
    const len = this.readUint32();
    if (len === 0) return this.readAscii(4);
    return this.readAscii(len);
  }
}

type DescObject = Record<string, unknown> & { _class?: string; _name?: string };

/**
 * Parses a Photoshop Action Descriptor (version 16) starting at `startOffset`.
 */
export function parseActionDescriptorWithEnd(
  bytes: Uint8Array,
  startOffset: number,
  skipVersion = false
): { value: DescObject; endOffset: number } | null {
  try {
    const c = new BinaryCursor(bytes, startOffset);
    if (!skipVersion) {
      c.readUint32(); // version (typically 16)
    }

    const readValue = (typeKey: string): unknown => {
      switch (typeKey) {
        case "Objc":
        case "GlbO":
          return readObject();
        case "VlLs": {
          const count = c.readUint32();
          const out: unknown[] = [];
          for (let i = 0; i < count; i++) {
            const itemType = c.readAscii(4);
            out.push(readValue(itemType));
          }
          return out;
        }
        case "doub":
          return c.readFloat64();
        case "UntF": {
          const unit = c.readAscii(4);
          const value = c.readFloat64();
          return { unit, value };
        }
        case "TEXT":
          return c.readUnicodeString();
        case "enum": {
          const enumType = c.readDescriptorId();
          const value = c.readDescriptorId();
          return { enumType, value };
        }
        case "long":
          return c.readInt32();
        case "comp": {
          const hi = c.readInt32();
          const lo = c.readUint32();
          return hi * 0x100000000 + lo;
        }
        case "bool":
          return c.readUint8() !== 0;
        case "type":
        case "GlbC": {
          const name = c.readUnicodeString();
          const cls = c.readDescriptorId();
          return { type: cls, name };
        }
        case "alis": {
          const len = c.readUint32();
          c.offset += len;
          return { aliasLength: len };
        }
        case "tdta": {
          const len = c.readUint32();
          c.offset += len;
          return { rawDataLength: len };
        }
        case "obj ": {
          const count = c.readUint32();
          const refs: unknown[] = [];
          for (let i = 0; i < count; i++) {
            const refType = c.readAscii(4);
            switch (refType) {
              case "prop":
                c.readUnicodeString();
                c.readDescriptorId();
                c.readDescriptorId();
                break;
              case "Clss":
                c.readUnicodeString();
                c.readDescriptorId();
                break;
              case "Enmr":
                c.readUnicodeString();
                c.readDescriptorId();
                c.readDescriptorId();
                c.readDescriptorId();
                break;
              case "rele":
                c.readUnicodeString();
                c.readDescriptorId();
                c.readInt32();
                break;
              case "Idnt":
                c.readInt32();
                break;
              case "indx":
                c.readInt32();
                break;
              case "name":
                c.readUnicodeString();
                break;
              default:
                return refs;
            }
            refs.push(refType);
          }
          return refs;
        }
        case "ObAr": {
          const count = c.readUint32();
          c.readUnicodeString();
          c.readDescriptorId();
          const itemCount = c.readUint32();
          const items: Record<string, unknown> = {};
          for (let i = 0; i < itemCount; i++) {
            const k = c.readDescriptorId();
            const vt = c.readAscii(4);
            items[k] = readValue(vt);
          }
          return { count, items };
        }
        default:
          throw new Error(`Unsupported descriptor value type: ${typeKey}`);
      }
    };

    const readObject = (): DescObject => {
      const name = c.readUnicodeString();
      const cls = c.readDescriptorId();
      const count = c.readUint32();
      const obj: DescObject = { _class: cls };
      if (name) obj._name = name;
      for (let i = 0; i < count; i++) {
        const key = c.readDescriptorId();
        const typeKey = c.readAscii(4);
        obj[key] = readValue(typeKey);
      }
      return obj;
    };

    return { value: readObject(), endOffset: c.offset };
  } catch {
    return null;
  }
}

/**
 * Parses a Photoshop Action Descriptor (version 16) starting at `startOffset`.
 */
export function parseActionDescriptor(
  bytes: Uint8Array,
  startOffset: number,
  skipVersion = false
): DescObject | null {
  return parseActionDescriptorWithEnd(bytes, startOffset, skipVersion)?.value ?? null;
}

function asRational(val: unknown): PsdRationalTime | null {
  if (!val || typeof val !== "object") return null;
  const o = val as Record<string, unknown>;
  if (typeof o.numerator !== "number" || typeof o.denominator !== "number") {
    return null;
  }
  if (o.denominator === 0) return null;
  return { numerator: o.numerator, denominator: o.denominator };
}

function rationalToSec(r: PsdRationalTime | null): number {
  if (!r || r.denominator === 0) return 0;
  return r.numerator / r.denominator;
}

function extractUnitNumber(val: unknown, fallback = 0): number {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (val && typeof val === "object" && typeof (val as { value?: unknown }).value === "number") {
    return (val as { value: number }).value;
  }
  return fallback;
}

function extractEnumValue(val: unknown): string {
  if (val && typeof val === "object" && typeof (val as { value?: unknown }).value === "string") {
    return (val as { value: string }).value;
  }
  return "";
}

function parseDescriptorColor(val: unknown): number {
  if (!val || typeof val !== "object") return packRgba(0, 0, 0, 255);
  const o = val as Record<string, unknown>;
  const r = Math.max(0, Math.min(255, Math.round(extractUnitNumber(o["Rd  "], 0))));
  const g = Math.max(0, Math.min(255, Math.round(extractUnitNumber(o["Grn "], 0))));
  const b = Math.max(0, Math.min(255, Math.round(extractUnitNumber(o["Bl  "], 0))));
  return packRgba(r, g, b, 255);
}

function parseInterpStyle(val: unknown): PsdInterpStyle {
  const s = extractEnumValue(val).trim().toLowerCase();
  return s === "hold" ? "hold" : "linear";
}

function parseLayerTimelineDescriptor(
  desc: DescObject,
  fps: number
): PsdLayerTimeline | undefined {
  const safeFps = fps > 0 ? fps : 12;
  const scope = desc.timeScope as DescObject | undefined;
  const strt = asRational(scope?.Strt);
  const dur = asRational(scope?.duration);
  const inT = asRational(scope?.inTime);
  const outT = asRational(scope?.outTime);

  const startSec = rationalToSec(strt);
  const durationSec = rationalToSec(dur);
  const inSec = rationalToSec(inT);
  const outSec = outT ? rationalToSec(outT) : durationSec;

  const startFrame = Math.round(startSec * safeFps);
  const durationFrames = Math.max(1, Math.round(durationSec * safeFps));
  const inFrame = Math.max(0, Math.round(inSec * safeFps));
  const outFrame = Math.max(inFrame + 1, Math.round(outSec * safeFps));

  const positionKeys: PsdPositionKey[] = [];
  const opacityKeys: PsdOpacityKey[] = [];
  const transformKeys: PsdTransformKey[] = [];
  let hasNegativeKeyTimes = false;

  const trackList = Array.isArray(desc.trackList) ? desc.trackList : [];
  for (const rawTrack of trackList) {
    if (!rawTrack || typeof rawTrack !== "object") continue;
    const track = rawTrack as DescObject;
    if (track.enab === false) continue;
    const trackId = extractEnumValue(track.trackID);
    const keyList = Array.isArray(track.keyList) ? track.keyList : [];
    for (const rawKey of keyList) {
      if (!rawKey || typeof rawKey !== "object") continue;
      const kd = rawKey as DescObject;
      const t = asRational(kd.time);
      const timeSec = rationalToSec(t);
      if (timeSec < 0) hasNegativeKeyTimes = true;
      const frame = Math.round((startSec + timeSec) * safeFps);
      const interp = parseInterpStyle(kd.animInterpStyle);
      const animKey = kd.animKey as DescObject | undefined;
      if (!animKey) continue;
      const keyType = extractEnumValue(animKey.Type);

      if (trackId === "sheetPositionTrack" && keyType === "Pstn") {
        positionKeys.push({
          frame,
          timeSec,
          x: extractUnitNumber(animKey.Hrzn, 0),
          y: extractUnitNumber(animKey.Vrtc, 0),
          interp,
        });
      } else if (trackId === "opacityTrack" && keyType === "Opct") {
        opacityKeys.push({
          frame,
          timeSec,
          opacity: Math.max(0, Math.min(100, extractUnitNumber(animKey.Opct, 100))),
          interp,
        });
      } else if (trackId === "sheetTransformTrack" && keyType === "Trnf") {
        const scl = animKey["Scl "] as DescObject | undefined;
        const skew = animKey.Skew as DescObject | undefined;
        const trans = animKey.translation as DescObject | undefined;
        transformKeys.push({
          frame,
          timeSec,
          scaleX: extractUnitNumber(scl?.Hrzn, 1),
          scaleY: extractUnitNumber(scl?.Vrtc, 1),
          skewXDeg: extractUnitNumber(skew?.Hrzn, 0),
          skewYDeg: extractUnitNumber(skew?.Vrtc, 0),
          rotationDeg: extractUnitNumber(animKey.rotation, 0),
          translateX: extractUnitNumber(trans?.Hrzn, 0),
          translateY: extractUnitNumber(trans?.Vrtc, 0),
          interp,
        });
      }
    }
  }

  positionKeys.sort((a, b) => a.timeSec - b.timeSec);
  opacityKeys.sort((a, b) => a.timeSec - b.timeSec);
  transformKeys.sort((a, b) => a.timeSec - b.timeSec);

  return {
    startFrame,
    durationFrames,
    inFrame,
    outFrame,
    startSec,
    durationSec,
    inSec,
    outSec,
    positionKeys,
    opacityKeys,
    transformKeys,
    hasNegativeKeyTimes,
  };
}

function parseDescriptorGradientStops(
  gradVal: unknown,
  reverse = false
): GradientMapStop[] | null {
  if (!gradVal || typeof gradVal !== "object") return null;
  const g = gradVal as DescObject;
  const rawClrs = Array.isArray(g.Clrs) ? g.Clrs : [];
  if (rawClrs.length < 2) return null;

  const stops: GradientMapStop[] = [];
  for (const item of rawClrs) {
    if (!item || typeof item !== "object") continue;
    const o = item as DescObject;
    const lctn = typeof o.Lctn === "number" ? o.Lctn : 0;
    const pos = Math.max(0, Math.min(1, lctn / 4096));
    const color = parseDescriptorColor(o["Clr "]);
    stops.push({
      position: reverse ? 1 - pos : pos,
      color,
    });
  }
  if (stops.length < 2) return null;
  stops.sort((a, b) => a.position - b.position);
  return stops;
}

function parseLayerFxDescriptor(desc: DescObject): PsdRawStyleEntry[] {
  if (desc.masterFXSwitch === false) return [];
  const entries: PsdRawStyleEntry[] = [];

  const pushOne = (key: string, obj: DescObject): void => {
    if (obj.enab !== true) return;
    if (key === "SoFi" || key === "solidFillMulti") {
      const modeRaw = extractEnumValue(obj["Md  "]) || "norm";
      const blend = mapPsdBlendMode(modeRaw);
      entries.push({
        kind: "solid-overlay",
        enabled: true,
        color: parseDescriptorColor(obj["Clr "]),
        opacity: Math.max(0, Math.min(100, extractUnitNumber(obj.Opct, 100))),
        blendMode: blend.mode,
        blendModeRaw: modeRaw,
        approximatedBlend: blend.approximated,
      });
    } else if (key === "GrFl" || key === "gradientFillMulti") {
      const stops = parseDescriptorGradientStops(obj.Grad, obj.Rvrs === true);
      if (stops) {
        const modeRaw = extractEnumValue(obj["Md  "]) || "norm";
        const blend = mapPsdBlendMode(modeRaw);
        const angleDeg = Math.round(extractUnitNumber(obj.Angl, 90));
        entries.push({
          kind: "gradient-overlay",
          enabled: true,
          stops,
          angleDeg,
          opacity: Math.max(0, Math.min(100, extractUnitNumber(obj.Opct, 100))),
          blendMode: blend.mode,
          blendModeRaw: modeRaw,
          approximatedBlend: blend.approximated,
        });
      } else {
        entries.push({
          kind: "unsupported",
          enabled: true,
          rawKey: key,
          label: "Gradient Overlay",
        });
      }
    } else if (key === "FrFX" || key === "frameFXMulti") {
      const styleRaw = extractEnumValue(obj["Styl"]);
      const position: "outside" | "center" | "inside" =
        styleRaw === "InsF" ? "inside" : styleRaw === "CtrF" ? "center" : "outside";
      entries.push({
        kind: "outline",
        enabled: true,
        color: parseDescriptorColor(obj["Clr "]),
        size: Math.max(1, Math.min(32, Math.round(extractUnitNumber(obj["Sz  "], 1)))),
        position,
        opacity: Math.max(0, Math.min(100, extractUnitNumber(obj.Opct, 100))),
      });
    } else if (
      key === "DrSh" ||
      key === "dropShadowMulti" ||
      key === "IrSh" ||
      key === "innerShadowMulti" ||
      key === "OrGl" ||
      key === "outerGlowMulti" ||
      key === "IrGl" ||
      key === "innerGlowMulti"
    ) {
      const isInner =
        key === "IrSh" ||
        key === "innerShadowMulti" ||
        key === "IrGl" ||
        key === "innerGlowMulti";
      const isGlow =
        key === "OrGl" ||
        key === "outerGlowMulti" ||
        key === "IrGl" ||
        key === "innerGlowMulti";
      const dist = isGlow ? 0 : extractUnitNumber(obj.Dstn, 0);
      const angleDeg = extractUnitNumber(obj.lagl, 90);
      const rad = (angleDeg * Math.PI) / 180;
      const offsetX = isGlow ? 0 : Math.round(-Math.cos(rad) * dist);
      const offsetY = isGlow ? 0 : Math.round(Math.sin(rad) * dist);
      const modeRaw = extractEnumValue(obj["Md  "]) || "norm";
      const blend = mapPsdBlendMode(modeRaw);
      entries.push({
        kind: "shadow-glow",
        enabled: true,
        mode: isInner ? "inner" : "outer",
        isGlow,
        color: parseDescriptorColor(obj["Clr "]),
        offsetX,
        offsetY,
        blur: Math.max(0, Math.round(extractUnitNumber(obj.blur, 0))),
        spread: Math.max(0, Math.round(extractUnitNumber(obj.Ckmt, 0))),
        opacity: Math.max(0, Math.min(100, extractUnitNumber(obj.Opct, 75))),
        blendMode: blend.mode,
        blendModeRaw: modeRaw,
        approximatedBlend: blend.approximated,
      });
    } else if (UNSUPPORTED_STYLE_LABELS[key]) {
      entries.push({
        kind: "unsupported",
        enabled: true,
        rawKey: key,
        label: UNSUPPORTED_STYLE_LABELS[key],
      });
    }
  };

  for (const [k, v] of Object.entries(desc)) {
    if (k.startsWith("_")) continue;
    if (Array.isArray(v)) {
      for (const item of v) {
        if (item && typeof item === "object") pushOne(k, item as DescObject);
      }
    } else if (v && typeof v === "object") {
      pushOne(k, v as DescObject);
    }
  }
  return entries;
}

function parseLevelsBlock(bytes: Uint8Array, start: number, len: number): LevelsEffect | undefined {
  if (len < 22) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, len);
  // Version (2 bytes) + first record (composite RGB master channel: 5x uint16)
  const inBlack = view.getUint16(2, false);
  const inWhite = view.getUint16(4, false);
  const outBlack = view.getUint16(6, false);
  const outWhite = view.getUint16(8, false);
  const gammaRaw = view.getUint16(10, false);
  const gamma = Math.max(0.1, Math.min(9.99, gammaRaw / 100));
  return {
    inBlack: Math.max(0, Math.min(253, inBlack)),
    gamma,
    inWhite: Math.max(2, Math.min(255, inWhite)),
    outBlack: Math.max(0, Math.min(255, outBlack)),
    outWhite: Math.max(0, Math.min(255, outWhite)),
  };
}

function parseHueSatBlock(bytes: Uint8Array, start: number, len: number): HsbEffect | undefined {
  if (len < 16) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, len);
  const version = view.getUint16(0, false);
  if (version !== 2) return undefined;
  const colorize = view.getUint8(2) !== 0;
  // Offset 4..9 = colorization (H, S, L); Offset 10..15 = master (H, S, L)
  const baseOff = colorize ? 4 : 10;
  let hue = view.getInt16(baseOff, false);
  if (colorize && hue > 180) hue -= 360;
  const sat = view.getInt16(baseOff + 2, false);
  const light = view.getInt16(baseOff + 4, false);
  return {
    hue: Math.max(-180, Math.min(180, hue)),
    saturation: Math.max(-100, Math.min(100, sat)),
    brightness: Math.max(-100, Math.min(100, light)),
  };
}

function parseGradientMapBlock(
  bytes: Uint8Array,
  start: number,
  len: number
): GradientMapEffect | undefined {
  if (len < 8) return undefined;
  const end = start + len;
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, len);
  const version = view.getUint16(0, false);
  const reverse = view.getUint8(2) !== 0;
  let off = start + 4; // version (2) + reverse (1) + dither (1)
  if (version === 3) {
    off += 4; // 4-byte interpolation method (e.g. "Gcls", "Perc", "Linr")
  } else if (version !== 1) {
    return undefined;
  }

  // Skip Unicode name string (uint32 char count + UTF-16BE chars)
  if (off + 4 > end) return undefined;
  const nameLen = view.getUint32(off - start, false);
  off += 4 + nameLen * 2;
  if (off + 2 > end) return undefined;

  const stopCount = view.getUint16(off - start, false);
  off += 2;
  if (stopCount < 2 || stopCount > 256) return undefined;

  const stops: GradientMapStop[] = [];
  for (let i = 0; i < stopCount; i++) {
    if (off + 18 > end) break;
    const rel = off - start;
    const location = view.getUint32(rel, false);
    // midpoint at rel + 4 (uint32)
    const colorSpace = view.getUint16(rel + 8, false);
    const c0 = view.getUint16(rel + 10, false);
    const c1 = view.getUint16(rel + 12, false);
    const c2 = view.getUint16(rel + 14, false);
    // c3 at rel + 16 (uint16)
    off += 18;

    let r = 0;
    let g = 0;
    let b = 0;
    if (colorSpace === 0) {
      // RGB (0..65535)
      r = Math.round((c0 / 65535) * 255);
      g = Math.round((c1 / 65535) * 255);
      b = Math.round((c2 / 65535) * 255);
    } else if (colorSpace === 8) {
      // Grayscale (0..10000)
      const v = Math.round((c0 / 10000) * 255);
      r = v;
      g = v;
      b = v;
    } else {
      // Approximate fallback for HSB/CMYK/Lab stops so parsing still succeeds cleanly
      r = Math.round((c0 / 65535) * 255);
      g = Math.round((c1 / 65535) * 255);
      b = Math.round((c2 / 65535) * 255);
    }
    const pos = Math.max(0, Math.min(1, location / 4096));
    stops.push({
      position: reverse ? 1 - pos : pos,
      color: packRgba(
        Math.max(0, Math.min(255, r)),
        Math.max(0, Math.min(255, g)),
        Math.max(0, Math.min(255, b)),
        255
      ),
    });
  }

  if (stops.length < 2) return undefined;
  stops.sort((a, b) => a.position - b.position);
  return {
    stops,
    opacity: 100,
    blendMode: "normal",
  };
}

function parsePosterizeBlock(
  bytes: Uint8Array,
  start: number,
  len: number
): PosterizeFilter | undefined {
  if (len < 2) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, len);
  const levels = view.getUint16(0, false);
  return {
    levels: Math.max(2, Math.min(64, levels)),
  };
}

function parseSmartFiltersDescriptor(filterFXVal: unknown): PsdRawFilterEntry[] {
  if (!filterFXVal || typeof filterFXVal !== "object") return [];
  const root = filterFXVal as DescObject;
  if (root.enab === false) return [];
  const list = Array.isArray(root.filterFXList) ? root.filterFXList : [];
  const out: PsdRawFilterEntry[] = [];

  for (const rawItem of list) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const item = rawItem as DescObject;
    if (item.enab === false) continue;

    const fltr = (item["Fltr"] ?? null) as DescObject | null;
    const rawKey = String(item.filterID ?? fltr?._classID ?? "");
    const rawName = typeof item["Nm  "] === "string" ? item["Nm  "] : "";
    const normalizedKey = rawKey.trim();

    if ((rawKey === "GsnB" || normalizedKey === "gaussianBlur") && fltr) {
      out.push({
        kind: "gaussian-blur",
        enabled: true,
        radius: Math.max(0.5, Math.min(100, extractUnitNumber(fltr["Rds "], 1))),
      });
    } else if ((rawKey === "MtnB" || normalizedKey === "motionBlur") && fltr) {
      out.push({
        kind: "motion-blur",
        enabled: true,
        angleDeg: Math.round(extractUnitNumber(fltr.Angl, 0)),
        distance: Math.max(1, Math.min(200, Math.round(extractUnitNumber(fltr.Dstn, 4)))),
      });
    } else if ((rawKey === "AdNs" || normalizedKey === "addNoise") && fltr) {
      out.push({
        kind: "add-noise",
        enabled: true,
        amount: Math.max(0, Math.min(100, Math.round(extractUnitNumber(fltr.Nose, 10)))),
        monochrome: Boolean(fltr.Mnch),
        seed: typeof fltr.FlRs === "number" ? Math.round(fltr.FlRs) : 1,
      });
    } else if ((rawKey === "Pstr" || normalizedKey === "posterization") && fltr) {
      out.push({
        kind: "posterize",
        enabled: true,
        levels: Math.max(2, Math.min(64, Math.round(extractUnitNumber(fltr.Lvls, 4)))),
      });
    } else if ((rawKey === "Msc " || normalizedKey === "mosaic") && fltr) {
      out.push({
        kind: "mosaic",
        enabled: true,
        blockSize: Math.max(2, Math.min(64, Math.round(extractUnitNumber(fltr.ClSz, 4)))),
      });
    } else if ((rawKey === "HStr" || normalizedKey === "hueSaturation") && fltr) {
      const adjs = Array.isArray(fltr.Adjs) ? fltr.Adjs : [];
      const master = (adjs[0] ?? fltr) as DescObject;
      out.push({
        kind: "hsb",
        enabled: true,
        params: {
          hue: Math.max(-180, Math.min(180, Math.round(extractUnitNumber(master["H   "], 0)))),
          saturation: Math.max(-100, Math.min(100, Math.round(extractUnitNumber(master.Strt, 0)))),
          brightness: Math.max(-100, Math.min(100, Math.round(extractUnitNumber(master.Lght, 0)))),
        },
      });
    } else if ((rawKey === "Lvls" || normalizedKey === "levels") && fltr) {
      const adjs = Array.isArray(fltr.Adjs) ? fltr.Adjs : [];
      const master = (adjs[0] ?? null) as DescObject | null;
      const inpt = Array.isArray(master?.Inpt) ? master.Inpt : [0, 255];
      const otpt = Array.isArray(master?.Otpt) ? master.Otpt : [0, 255];
      const gammaRaw = typeof master?.["Gmm "] === "number" ? master["Gmm "] : 1;
      out.push({
        kind: "levels",
        enabled: true,
        params: {
          inBlack: Math.max(0, Math.min(253, Math.round(Number(inpt[0]) || 0))),
          inWhite: Math.max(2, Math.min(255, Math.round(Number(inpt[1]) || 255))),
          gamma: Math.max(0.1, Math.min(9.99, gammaRaw)),
          outBlack: Math.max(0, Math.min(255, Math.round(Number(otpt[0]) || 0))),
          outWhite: Math.max(0, Math.min(255, Math.round(Number(otpt[1]) || 255))),
        },
      });
    } else if ((rawKey === "GdMp" || normalizedKey === "gradientMapEvent") && fltr) {
      const stops = parseDescriptorGradientStops(fltr.Grad, fltr.Rvrs === true);
      if (stops) {
        out.push({
          kind: "gradient-map",
          enabled: true,
          params: {
            stops,
            opacity: 100,
            blendMode: "normal",
          },
        });
      } else {
        out.push({
          kind: "unsupported",
          enabled: true,
          rawKey,
          label: rawName || SMART_FILTER_LABELS[rawKey] || "Gradient Map",
        });
      }
    } else {
      out.push({
        kind: "unsupported",
        enabled: true,
        rawKey,
        label: rawName || SMART_FILTER_LABELS[rawKey] || normalizedKey || "Smart Filter",
      });
    }
  }

  return out;
}

function parseSmartObjectMeta(bytes: Uint8Array, start: number): PsdSmartObjectMeta | undefined {
  // Skip 4-byte "soLD" signature + 4-byte version
  const desc = parseActionDescriptor(bytes, start + 8);
  if (!desc) return undefined;
  // `Idnt` references the shared `lnk2` asset UUID; `placed` is the per-instance UUID
  const placedId =
    typeof desc.Idnt === "string"
      ? desc.Idnt
      : typeof desc.placed === "string"
        ? desc.placed
        : "";
  const typeNum = typeof desc.Type === "number" ? desc.Type : 0;
  const sz = desc["Sz  "] as DescObject | undefined;
  const trnf = Array.isArray(desc.Trnf) ? (desc.Trnf as number[]) : undefined;
  const nonAffine = Array.isArray(desc.nonAffineTransform)
    ? (desc.nonAffineTransform as number[])
    : undefined;
  const warpObj = desc.warp as DescObject | undefined;
  const warpStyle = extractEnumValue(warpObj?.warpStyle);
  const hasWarp = Boolean(warpStyle && warpStyle !== "warpNone");
  const dur = asRational(desc.duration);
  return {
    placedId,
    type: typeNum === 1 ? "vector" : typeNum === 2 ? "raster" : "unknown",
    width: Math.max(0, Math.round(extractUnitNumber(sz?.Wdth, 0))),
    height: Math.max(0, Math.round(extractUnitNumber(sz?.Hght, 0))),
    frameStep: asRational(desc.frameStep),
    durationSec: dur ? rationalToSec(dur) : undefined,
    frameCount: typeof desc.frameCount === "number" ? desc.frameCount : undefined,
    hasNonAffineTransform: Boolean(nonAffine && nonAffine.length === 8),
    hasWarp,
    transform: trnf,
    nonAffineTransform: nonAffine,
  };
}

function parseLnk2Table(bytes: Uint8Array, dataStart: number, dataLen: number): Map<string, PsdSmartLinkMeta> {
  const map = new Map<string, PsdSmartLinkMeta>();
  const end = Math.min(bytes.length, dataStart + dataLen);
  const c = new BinaryCursor(bytes, dataStart);

  while (c.offset + 8 <= end) {
    const recLen = c.readUint64AsNumber();
    if (recLen <= 0 || c.offset + recLen > end + 8) break;
    const recStart = c.offset;
    const type = c.readAscii(4);
    c.readUint32(); // version
    const uidLen = c.readUint8();
    const uid = c.readAscii(uidLen);
    const fileName = c.readUnicodeString();
    const fileType = c.readAscii(4);
    const fileCreator = c.readAscii(4);
    const payloadLen = c.readUint64AsNumber();
    const hasDesc = c.readUint8() !== 0;

    if (hasDesc) {
      // Advance past openDescriptor (compInfo etc.) to find exact payload start
      const parsed = parseActionDescriptorWithEnd(bytes, c.offset);
      if (!parsed) {
        const pad = (4 - (recLen % 4)) % 4;
        c.offset = recStart + recLen + pad;
        continue;
      }
      c.offset = parsed.endOffset;
    }

    const dataOffset = c.offset;
    map.set(uid, {
      uniqueId: uid,
      fileName,
      fileType,
      fileCreator,
      dataOffset,
      dataLength: payloadLen,
      isExternal: type === "liFE",
    });

    const pad = (4 - (recLen % 4)) % 4;
    c.offset = recStart + recLen + pad;
  }

  return map;
}

export interface PsdPreScanResult {
  version: 1 | 2;
  width: number;
  height: number;
  depth: number;
  colorMode: number;
  timelineInfo: PsdTimelineInfo | null;
  layers: PsdRawLayerMeta[];
  smartLinks: Map<string, PsdSmartLinkMeta>;
  /** Exact byte offsets of `8BIMPxSc` markers that crash ag-psd when parsing vdPS video layers. */
  pxScKeyOffsets: number[];
}

/**
 * Performs a fast structured binary pre-scan over PSD/PSB metadata without
 * decoding pixel data or copying embedded Smart Object payloads (`lnk2`).
 */
export function preScanPsdMetadata(bytes: Uint8Array): PsdPreScanResult {
  const c = new BinaryCursor(bytes, 0);
  const sig = c.readAscii(4);
  if (sig !== "8BPS") {
    throw new Error("Invalid PSD/PSB signature (expected 8BPS).");
  }
  const version = c.readUint16() as 1 | 2;
  if (version !== 1 && version !== 2) {
    throw new Error(`Unsupported PSD version: ${version}.`);
  }
  c.offset += 6; // reserved
  c.readUint16(); // channels
  const height = c.readUint32();
  const width = c.readUint32();
  const depth = c.readUint16();
  const colorMode = c.readUint16();

  // Color Mode Data section
  const colorDataLen = c.readUint32();
  c.offset += colorDataLen;

  // Image Resources section
  const imgResLen = c.readUint32();
  const imgResEnd = Math.min(bytes.length, c.offset + imgResLen);
  let timelineInfo: PsdTimelineInfo | null = null;
  let onionSkin: PsdTimelineInfo["onionSkin"] | undefined;

  while (c.offset + 12 <= imgResEnd) {
    const rSig = c.readAscii(4);
    if (rSig !== "8BIM") break;
    const rId = c.readUint16();
    const nameLen = c.readUint8();
    const namePad = (nameLen + 1) % 2 === 0 ? 0 : 1;
    c.offset += nameLen + namePad;
    const dLen = c.readUint32();
    const dStart = c.offset;

    if (rId === 1075 && dLen > 4) {
      const desc = parseActionDescriptor(bytes, dStart);
      if (desc) {
        const frameRate =
          typeof desc.frameRate === "number" && desc.frameRate > 0 ? desc.frameRate : 12;
        const dur = asRational(desc.duration);
        const workIn = asRational(desc.workInTime);
        const workOut = asRational(desc.workOutTime);
        const durationFrames = dur
          ? Math.max(1, Math.round(rationalToSec(dur) * frameRate))
          : 1;
        const workInFrame = workIn
          ? Math.max(0, Math.round(rationalToSec(workIn) * frameRate))
          : null;
        const workOutFrame = workOut
          ? Math.max(0, Math.round(rationalToSec(workOut) * frameRate))
          : null;
        timelineInfo = {
          enabled: desc.enab !== false,
          frameRate,
          frameStep: asRational(desc.frameStep),
          durationFrames,
          workInFrame,
          workOutFrame,
          hasMotion: desc.hasMotion === true,
        };
      }
    } else if (rId === 1078 && dLen > 4) {
      const desc = parseActionDescriptor(bytes, dStart);
      if (desc) {
        onionSkin = {
          enabled: desc.enab === true,
          numBefore: typeof desc.numBefore === "number" ? desc.numBefore : 1,
          numAfter: typeof desc.numAfter === "number" ? desc.numAfter : 1,
        };
      }
    }

    c.offset = dStart + dLen + (dLen % 2);
  }
  if (timelineInfo && onionSkin) {
    timelineInfo.onionSkin = onionSkin;
  }

  const fps = timelineInfo?.frameRate ?? 12;

  // Layer and Mask Information section
  c.offset = imgResEnd;
  const lmLen = version === 1 ? c.readUint32() : c.readUint64AsNumber();
  const lmStart = c.offset;
  const lmEnd = Math.min(bytes.length, lmStart + lmLen);
  const layerInfoLen = version === 1 ? c.readUint32() : c.readUint64AsNumber();
  const layerInfoStart = c.offset;
  const layerCountRaw = layerInfoLen > 0 ? c.readInt16() : 0;
  const layerCount = Math.abs(layerCountRaw);

  const layers: PsdRawLayerMeta[] = [];
  const allPxScOffsets: number[] = [];

  for (let i = 0; i < layerCount; i++) {
    const top = c.readInt32();
    const left = c.readInt32();
    const bottom = c.readInt32();
    const right = c.readInt32();
    const numCh = c.readUint16();
    c.offset += numCh * (version === 1 ? 6 : 10);

    c.offset += 4; // 8BIM
    const blendRaw = c.readAscii(4);
    const opacity = c.readUint8();
    const clipping = c.readUint8() !== 0;
    const flags = c.readUint8();
    c.offset += 1; // filler
    const extraLen = c.readUint32();
    const extraEnd = Math.min(bytes.length, c.offset + extraLen);

    // Mask data
    const maskLen = c.readUint32();
    c.offset += maskLen;

    // Blending ranges
    const brLen = c.readUint32();
    c.offset += brLen;

    // Pascal layer name padded to multiple of 4
    const nLen = c.readUint8();
    const pascalName = c.readAscii(nLen);
    const nPad = (4 - ((nLen + 1) % 4)) % 4;
    c.offset += nPad;

    let name = pascalName;
    let lyid: number | undefined;
    let alphaLocked = (flags & 1) !== 0;
    let locked = false;
    let colorId = 0;
    let isFolderOpen = false;
    let isFolderClosed = false;
    let isFolderEnd = false;
    let isVideo = false;
    let videoFileName: string | undefined;
    let isText = false;
    let isShape = false;
    let hasSmartObject = false;
    let smartMeta: PsdSmartObjectMeta | undefined;
    let adjustmentKey: string | undefined;
    let levels: LevelsEffect | undefined;
    let hsb: HsbEffect | undefined;
    let gradientMap: GradientMapEffect | undefined;
    let posterize: PosterizeFilter | undefined;
    let hasLayerEffects = false;
    const styles: PsdRawStyleEntry[] = [];
    const smartFilters: PsdRawFilterEntry[] = [];
    let timeline: PsdLayerTimeline | undefined;
    const pxScKeyOffsets: number[] = [];

    while (c.offset + 12 <= extraEnd) {
      const tSigOffset = c.offset;
      const tSig = c.readAscii(4);
      if (tSig !== "8BIM" && tSig !== "8B64") break;
      const key = c.readAscii(4);
      const is8 = version === 2 && TAGS_8BYTE_PSB.has(key);
      const tLen = is8 ? c.readUint64AsNumber() : c.readUint32();
      const tStart = c.offset;

      if (key === "luni" && tLen >= 4) {
        name = c.readUnicodeString();
        c.offset = tStart;
      } else if (key === "lyid" && tLen >= 4) {
        lyid = c.view.getUint32(tStart, false);
      } else if (key === "lclr" && tLen >= 2) {
        colorId = c.view.getUint16(tStart, false);
      } else if (key === "lspf" && tLen >= 4) {
        const pf = c.view.getUint32(tStart, false);
        if (pf & 1) alphaLocked = true;
        if (pf & 2 || pf & 4 || pf & 8) locked = true;
      } else if ((key === "lsct" || key === "lsdk") && tLen >= 4) {
        const divType = c.view.getUint32(tStart, false);
        if (divType === 1) isFolderOpen = true;
        else if (divType === 2) isFolderClosed = true;
        else if (divType === 3) isFolderEnd = true;
      } else if (key === "TySh") {
        isText = true;
      } else if (key === "vmsk" || key === "vsms" || key === "vogk") {
        isShape = true;
      } else if (key === "SoLd" || key === "SoLE" || key === "PlLd") {
        hasSmartObject = true;
        if (key === "SoLd" || key === "SoLE") {
          smartMeta = parseSmartObjectMeta(bytes, tStart);
          const soDesc = parseActionDescriptor(bytes, tStart + 8);
          if (soDesc?.filterFX) {
            smartFilters.push(...parseSmartFiltersDescriptor(soDesc.filterFX));
          }
        }
      } else if (key === "PxSc") {
        isVideo = true;
        pxScKeyOffsets.push(tSigOffset + 4);
        allPxScOffsets.push(tSigOffset + 4);
        const pxDesc = parseActionDescriptor(bytes, tStart);
        const frameReader = pxDesc?.frameReader as DescObject | undefined;
        const lnk = frameReader?.["Lnk "] as DescObject | undefined;
        if (lnk && typeof lnk["Nm  "] === "string") {
          videoFileName = lnk["Nm  "];
        }
      } else if (key === "mlst") {
        isVideo = true;
      } else if (key === "lfx2" && tLen >= 8) {
        hasLayerEffects = true;
        const fxDesc = parseActionDescriptor(bytes, tStart + 4);
        if (fxDesc) {
          styles.push(...parseLayerFxDescriptor(fxDesc));
        }
      } else if (key === "lrFX") {
        hasLayerEffects = true;
      } else if (ADJUSTMENT_TAG_KEYS.has(key)) {
        adjustmentKey = key;
        if (key === "levl") {
          levels = parseLevelsBlock(bytes, tStart, tLen);
        } else if (key === "hue2") {
          hsb = parseHueSatBlock(bytes, tStart, tLen);
        } else if (key === "grdm") {
          gradientMap = parseGradientMapBlock(bytes, tStart, tLen);
        } else if (key === "post") {
          posterize = parsePosterizeBlock(bytes, tStart, tLen);
        }
      } else if (key === "shmd" && tLen >= 4) {
        const sCount = c.view.getUint32(tStart, false);
        let sOff = tStart + 4;
        for (let j = 0; j < sCount && sOff + 16 <= tStart + tLen; j++) {
          const sKey = String.fromCharCode(
            bytes[sOff + 4],
            bytes[sOff + 5],
            bytes[sOff + 6],
            bytes[sOff + 7]
          );
          const sLen = c.view.getUint32(sOff + 12, false);
          if (sKey === "tmln" && sLen > 4) {
            const tDesc = parseActionDescriptor(bytes, sOff + 16);
            if (tDesc) {
              timeline = parseLayerTimelineDescriptor(tDesc, fps);
            }
          }
          sOff += 16 + sLen;
        }
      }

      c.offset = tStart + tLen + (tLen % 2);
    }

    c.offset = extraEnd;
    layers.push({
      recordIndex: i,
      lyid,
      name,
      left,
      top,
      right,
      bottom,
      blendRaw,
      opacity,
      clipping,
      alphaLocked,
      locked,
      colorId,
      isFolderOpen,
      isFolderClosed,
      isFolderEnd,
      isVideo,
      videoFileName,
      isText,
      isShape,
      hasSmartObject,
      smartMeta,
      adjustmentKey,
      levels,
      hsb,
      gradientMap,
      posterize,
      hasLayerEffects,
      styles,
      smartFilters,
      timeline,
      pxScKeyOffsets,
    });
  }

  // Scan global tagged blocks after Layer Info and Global Layer Mask
  let smartLinks = new Map<string, PsdSmartLinkMeta>();
  const afterLayerInfo = layerInfoStart + layerInfoLen + (layerInfoLen % 2);
  if (afterLayerInfo + 4 <= lmEnd) {
    const gmLen = c.view.getUint32(afterLayerInfo, false);
    let gOff = afterLayerInfo + 4 + gmLen;
    while (gOff + 12 <= lmEnd) {
      const s0 = bytes[gOff];
      const s1 = bytes[gOff + 1];
      const s2 = bytes[gOff + 2];
      const s3 = bytes[gOff + 3];
      const isSig =
        s0 === 0x38 &&
        s1 === 0x42 &&
        ((s2 === 0x49 && s3 === 0x4d) || (s2 === 0x36 && s3 === 0x34));
      if (!isSig) {
        gOff += 1;
        continue;
      }
      const key = String.fromCharCode(
        bytes[gOff + 4],
        bytes[gOff + 5],
        bytes[gOff + 6],
        bytes[gOff + 7]
      );
      const is8 = version === 2 && TAGS_8BYTE_PSB.has(key);
      c.offset = gOff + 8;
      const tLen = is8 ? c.readUint64AsNumber() : c.readUint32();
      const tStart = c.offset;
      if ((key === "lnk2" || key === "lnkD") && tLen > 0) {
        smartLinks = parseLnk2Table(bytes, tStart, tLen);
      }
      gOff = tStart + tLen + (tLen % 2);
    }
  }

  return {
    version,
    width,
    height,
    depth,
    colorMode,
    timelineInfo,
    layers,
    smartLinks,
    pxScKeyOffsets: allPxScOffsets,
  };
}

/**
 * Extracts raw embedded Smart Object bytes from `lnk2` lazily when needed.
 */
export function extractSmartLinkBytes(
  psdBytes: Uint8Array,
  link: PsdSmartLinkMeta
): Uint8Array | null {
  if (link.isExternal || link.dataLength <= 0) return null;
  const end = link.dataOffset + link.dataLength;
  if (link.dataOffset < 0 || end > psdBytes.length) return null;
  return psdBytes.slice(link.dataOffset, end);
}
