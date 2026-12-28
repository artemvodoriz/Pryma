import { getIconPaths, type IconId } from "./icons";

export interface NotAllowedBadgeOptions {
  cx: number;
  cy: number;
  r?: number;
  strokeWidth?: number;
  outlineWidth?: number;
  color?: string;
  fill?: string;
}

export interface StateBadgeOptions {
  cx: number;
  cy: number;
  r: number;
  strokeWidth?: number;
  outlineWidth?: number;
  color?: string;
}

export interface SvgCursorOptions {
  hotX?: number;
  hotY?: number;
  fallback?: string;
  compact?: boolean;
  strokeWidth?: number;
  outlineWidth?: number;
  fill?: string;
  badge?: "add" | "subtract" | "select" | "marquee" | "close" | "move" | "notAllowed" | "alphaLock";
  stateBadge?: StateBadgeOptions;
  notAllowedBadge?: NotAllowedBadgeOptions;
  /** When true, generates a horizontally mirrored variant for left-handed mode. */
  mirrorable?: boolean;
}

const cursorFlipMap = new Map<string, string>();

function renderSvgCursor(
  paths: string,
  opts: SvgCursorOptions,
  flipX: boolean
): string {
  const rawHotX = opts.hotX ?? 12;
  const hotX = flipX ? 24 - rawHotX : rawHotX;
  const hotY = opts.hotY ?? 12;
  const fallback = opts.fallback ?? "default";
  const compact = opts.compact ?? false;
  const strokeWidth = opts.strokeWidth ?? 2;
  const outlineWidth = opts.outlineWidth ?? 4;
  const fill = opts.fill ?? "none";

  const outlineGroup = `<g stroke="#000" stroke-width="${outlineWidth}" stroke-linecap="round" stroke-linejoin="round" fill="none">${paths}</g>`;
  const fillGroup =
    fill !== "none" ? `<g fill="${fill}" stroke="none">${paths}</g>` : "";
  const strokeGroup = `<g stroke="#fff" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" fill="none">${paths}</g>`;
  const glyphContent = outlineGroup + fillGroup + strokeGroup;
  const innerBody = compact
    ? `<g transform="translate(2, 2) scale(0.8333)">${glyphContent}</g>`
    : glyphContent;
  const body = flipX
    ? `<g transform="translate(24, 0) scale(-1, 1)">${innerBody}</g>`
    : innerBody;
  const mx = (cx: number) => (flipX ? Number((24 - cx).toFixed(2)) : cx);

  let badgeGroup = "";
  if (opts.badge === "add" || opts.badge === "subtract") {
    const sb = opts.stateBadge;
    const cx = mx(sb?.cx ?? 19.5);
    const cy = sb?.cy ?? 20.5;
    const r = sb?.r ?? 2;
    const swBadge = sb?.strokeWidth ?? 1.25;
    const owBadge = sb?.outlineWidth ?? 2.75;
    const colorBadge = sb?.color ?? "#fff";
    const x0 = Number((cx - r).toFixed(2));
    const y0 = Number((cy - r).toFixed(2));
    const size = Number((r * 2).toFixed(2));
    const badgePath =
      opts.badge === "add"
        ? `<path d="M${cx} ${y0}v${size}M${x0} ${cy}h${size}"/>`
        : `<path d="M${x0} ${cy}h${size}"/>`;
    badgeGroup =
      (owBadge > 0
        ? `<g stroke="#000" stroke-width="${owBadge}" stroke-linecap="round">${badgePath}</g>`
        : "") +
      `<g stroke="${colorBadge}" stroke-width="${swBadge}" stroke-linecap="round">${badgePath}</g>`;
  } else if (opts.badge === "select") {
    const sb = opts.stateBadge;
    const cx = mx(sb?.cx ?? 19.5);
    const cy = sb?.cy ?? 20.5;
    const r = sb?.r ?? 2.25;
    const owBadge = sb?.outlineWidth ?? 1.4;
    const colorBadge = sb?.color ?? "#fff";
    const size = (r * 2).toFixed(2);
    badgeGroup = `<rect x="${(cx - r).toFixed(2)}" y="${(cy - r).toFixed(2)}" width="${size}" height="${size}" fill="${colorBadge}" stroke="#000" stroke-width="${owBadge}" stroke-linejoin="miter"/>`;
  } else if (opts.badge === "marquee") {
    const sb = opts.stateBadge;
    const cx = mx(sb?.cx ?? 5.5);
    const cy = sb?.cy ?? 5;
    const hw = sb?.r ?? 4.5;
    const hh = Number((hw * 0.78).toFixed(2));
    const swBadge = sb?.strokeWidth ?? 1.25;
    const owBadge = sb?.outlineWidth ?? 3.2;
    const colorBadge = sb?.color ?? "#fff";
    const f = (n: number) => Number(n.toFixed(2));
    const x0 = f(cx - hw);
    const x1 = f(cx + hw);
    const y0 = f(cy - hh);
    const y1 = f(cy + hh);
    const w = f(hw * 2);
    const h = f(hh * 2);
    // Corner L-brackets plus centered horizontal dashes keep corners razor-sharp
    // and ensure dark outline gaps stay legible over light canvas areas.
    const ch = f(w * 0.22);
    const cv = f(h * 0.31);
    const mh = f(w * 0.1);
    const dashPath =
      `M${x0} ${f(y0 + cv)}V${y0}H${f(x0 + ch)}` +
      `M${f(cx - mh)} ${y0}H${f(cx + mh)}` +
      `M${f(x1 - ch)} ${y0}H${x1}V${f(y0 + cv)}` +
      `M${x1} ${f(y1 - cv)}V${y1}H${f(x1 - ch)}` +
      `M${f(cx + mh)} ${y1}H${f(cx - mh)}` +
      `M${f(x0 + ch)} ${y1}H${x0}V${f(y1 - cv)}`;
    badgeGroup =
      (owBadge > 0
        ? `<rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="none" stroke="#000" stroke-width="${owBadge}" stroke-linejoin="miter"/>`
        : "") +
      `<path d="${dashPath}" fill="none" stroke="${colorBadge}" stroke-width="${swBadge}" stroke-linecap="butt" stroke-linejoin="miter"/>`;
  } else if (opts.badge === "close") {
    const sb = opts.stateBadge;
    const cx = mx(sb?.cx ?? 2.9);
    const cy = sb?.cy ?? 2.9;
    const r = sb?.r ?? 2.1;
    const swBadge = sb?.strokeWidth ?? 1.3;
    const owBadge = sb?.outlineWidth ?? 2.6;
    const colorBadge = sb?.color ?? "#fff";
    badgeGroup =
      (owBadge > 0
        ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#000" stroke-width="${owBadge}"/>`
        : "") +
      `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${colorBadge}" stroke-width="${swBadge}"/>`;
  } else if (opts.badge === "move") {
    const sb = opts.stateBadge;
    const cx = mx(sb?.cx ?? 3.5);
    const cy = sb?.cy ?? 3.6;
    const r = sb?.r ?? 3.0;
    const g = r * 0.44;
    const s = r * 0.35;
    const owBadge = sb?.outlineWidth ?? 1.25;
    const colorBadge = sb?.color ?? "#fff";
    const f = (n: number) => Number(n.toFixed(2));
    // 4 separated outward triangles with a clean open center so arrows never merge at tiny cursor sizes.
    const movePath =
      `<path d="M${cx} ${f(cy - r)}L${f(cx - s)} ${f(cy - g)}H${f(cx + s)}Z` +
      `M${cx} ${f(cy + r)}L${f(cx - s)} ${f(cy + g)}H${f(cx + s)}Z` +
      `M${f(cx - r)} ${cy}L${f(cx - g)} ${f(cy - s)}V${f(cy + s)}Z` +
      `M${f(cx + r)} ${cy}L${f(cx + g)} ${f(cy - s)}V${f(cy + s)}Z"/>`;
    badgeGroup =
      (owBadge > 0
        ? `<g fill="#000" stroke="#000" stroke-width="${owBadge}" stroke-linejoin="round">${movePath}</g>`
        : "") +
      `<g fill="${colorBadge}" stroke="none">${movePath}</g>`;
  } else if (opts.badge === "notAllowed" || opts.notAllowedBadge) {
    // Small circle-with-slash badge with a dark backing halo
    // so it stays legible over both the tool glyph and light/dark canvas regions.
    const cfg = opts.notAllowedBadge;
    const cx = mx(cfg?.cx ?? 19.2);
    const cy = cfg?.cy ?? 19.2;
    const r = cfg?.r ?? 3.6;
    const swBadge = cfg?.strokeWidth ?? 1.35;
    const owBadge = cfg?.outlineWidth ?? 2.6;
    const colorBadge = cfg?.color ?? "#fff";
    const fillBadge = cfg?.fill ?? "#000";
    const d = r * 0.7071;
    const x1 = (cx - d).toFixed(2);
    const y1 = (cy - d).toFixed(2);
    const x2 = (cx + d).toFixed(2);
    const y2 = (cy + d).toFixed(2);
    const halo =
      owBadge > 0 || fillBadge !== "none"
        ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fillBadge}" stroke="#000" stroke-width="${owBadge}"/>`
        : "";
    badgeGroup =
      halo +
      `<g fill="none" stroke="${colorBadge}" stroke-width="${swBadge}" stroke-linecap="round">` +
      `<circle cx="${cx}" cy="${cy}" r="${r}"/>` +
      `<path d="M${x1} ${y1}L${x2} ${y2}"/>` +
      `</g>`;
  } else if (opts.badge === "alphaLock") {
    const sb = opts.stateBadge;
    const cx = mx(sb?.cx ?? 4.6);
    const cy = sb?.cy ?? 4.6;
    const r = sb?.r ?? 3.0;
    const size = r * 2;
    const cell = size / 3;
    const x0 = cx - r;
    const y0 = cy - r;
    const f = (n: number) => Number(n.toFixed(2));
    // Compact 3x3 checkerboard with dark backing halo so it stays legible over both light and dark canvases.
    const cells =
      `<rect x="${f(x0)}" y="${f(y0)}" width="${f(cell)}" height="${f(cell)}"/>` +
      `<rect x="${f(x0 + cell * 2)}" y="${f(y0)}" width="${f(cell)}" height="${f(cell)}"/>` +
      `<rect x="${f(x0 + cell)}" y="${f(y0 + cell)}" width="${f(cell)}" height="${f(cell)}"/>` +
      `<rect x="${f(x0)}" y="${f(y0 + cell * 2)}" width="${f(cell)}" height="${f(cell)}"/>` +
      `<rect x="${f(x0 + cell * 2)}" y="${f(y0 + cell * 2)}" width="${f(cell)}" height="${f(cell)}"/>`;
    badgeGroup =
      `<rect x="${f(x0 - 0.6)}" y="${f(y0 - 0.6)}" width="${f(size + 1.2)}" height="${f(size + 1.2)}" rx="0.8" fill="#000" stroke="#000" stroke-width="0.9"/>` +
      `<g fill="#fff" stroke="none">${cells}</g>`;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="25" height="25" viewBox="-0.5 -0.5 25 25" fill="none">${body}${badgeGroup}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hotX} ${hotY}, ${fallback}`;
}

/**
 * Unified 25x25 custom SVG cursors (`viewBox="-0.5 -0.5 25 25"`, white glyph with black outline).
 * Odd 25x25 grid keeps `(12, 12)` as the exact pixel center without 0.5px offset.
 */
export function buildSvgCursor(
  paths: string,
  optionsOrHotX: SvgCursorOptions | number = {},
  hotYArg = 12,
  fallbackArg = "default",
  compactArg = false
): string {
  const opts: SvgCursorOptions =
    typeof optionsOrHotX === "number"
      ? { hotX: optionsOrHotX, hotY: hotYArg, fallback: fallbackArg, compact: compactArg }
      : optionsOrHotX;

  const normal = renderSvgCursor(paths, opts, false);
  if (opts.mirrorable) {
    cursorFlipMap.set(normal, renderSvgCursor(paths, opts, true));
  }
  return normal;
}

/**
 * Returns the horizontally mirrored left-handed variant of a mirrorable cursor,
 * or the original cursor unchanged for symmetric/excluded cursors.
 */
export function resolveCursorForHandedness(
  cursor: string,
  isLeftHanded: boolean
): string {
  if (!isLeftHanded) return cursor;
  return cursorFlipMap.get(cursor) ?? cursor;
}

/**
 * Builds a 25x25 tool cursor with bottom-left crosshair hotspot (4, 20),
 * optional +/- selection badge, and Tabler tool icon.
 */
export function buildToolCursorFromIcon(
  iconId: IconId,
  badge?: "add" | "subtract"
): string {
  const paths = getIconPaths(iconId);
  const crosshair = '<path d="M4 17.5v5M1.5 20h5"/>';
  const badgePath =
    badge === "add"
      ? '<path d="M9.5 19.5v4M7.5 21.5h4"/>'
      : badge === "subtract"
        ? '<path d="M7.5 21.5h4"/>'
        : "";
  const glyph = `<g transform="translate(4, 0) scale(0.8333)"><g stroke="#000" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">${paths}</g><g stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</g></g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="25" height="25" viewBox="-0.5 -0.5 25 25" fill="none"><g stroke="#000" stroke-width="2.75" stroke-linecap="round">${crosshair}${badgePath}</g><g stroke="#fff" stroke-width="1.25" stroke-linecap="round">${crosshair}${badgePath}</g>${glyph}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 4 20, crosshair`;
}

/**
 * Builds a 25x25 cursor from an IconId.
 */
export function buildIconCursor(
  iconId: IconId,
  optionsOrHotX: SvgCursorOptions | number = {},
  hotY = 12,
  fallback = "default",
  compact = false
): string {
  if (typeof optionsOrHotX === "number") {
    return buildSvgCursor(getIconPaths(iconId), {
      hotX: optionsOrHotX,
      hotY,
      fallback,
      compact,
    });
  }
  return buildSvgCursor(getIconPaths(iconId), optionsOrHotX);
}

const CURSOR_PATHS = {
  move: '<path d="M18 9l3 3l-3 3"/><path d="M15 12h6"/><path d="M6 9l-3 3l3 3"/><path d="M3 12h6"/><path d="M9 18l3 3l3 -3"/><path d="M12 15v6"/><path d="M15 6l-3 -3l-3 3"/><path d="M12 3v6"/>',
  pencil: '<path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4"/><path d="M13.5 6.5l4 4"/>',
  eraser: '<path stroke-linecap="round" stroke-linejoin="round" d="m11.607 6.535l-7.779 7.779a2 2 0 0 0 0 2.828l1.536 1.536a2 2 0 0 0 1.414.585h6.243M11.607 6.535l2.12-2.12a2 2 0 0 1 2.83 0l4.242 4.242a2 2 0 0 1 0 2.828l-2.121 2.122m-7.071-7.072l7.07 7.072m0 0l-5.656 5.656m0 0H20"/>',
  airbrush: '<g transform="translate(2.5, 1)"><g transform="rotate(-45 12 12)"><g transform="scale(0.048622)"><path d="M481.173,183.602c-7.911-7.901-18.841-12.434-30.005-12.434l-241.027,0.009v-14.563c19.507-9.367,33.08-29.135,33.08-52.226 V60.404c0-7.787-6.329-14.108-14.106-14.108H141.16c-7.792,0-14.108,6.322-14.108,14.108v43.984 c0,23.091,13.573,42.87,33.099,52.235v14.554h-48.133c-1.773,0-3.532,0.382-5.141,1.115L43.12,201.128H12.494 C5.598,201.128,0,206.726,0,213.624c0,6.899,5.598,12.498,12.494,12.498H43.12l63.721,28.851c1.626,0.731,3.385,1.113,5.159,1.113 h142.106v25.865c0,9.229,5.044,17.201,12.498,21.53v7.289c0,19.015-15.474,34.482-34.498,34.482 c-32.788,0-59.456,26.678-59.456,59.476v30.087c0,6.901,5.598,12.498,12.493,12.498c6.9,0,12.499-5.597,12.499-12.498v-30.087 c0-19.016,15.459-34.481,34.465-34.481c32.806,0,59.494-26.678,59.494-59.476v-7.289c7.436-4.33,12.494-12.302,12.494-21.53v-25.855 H451.15c11.342,0,21.984-4.41,30.023-12.442c8.024-8.021,12.434-18.678,12.434-30.054 C493.607,202.437,489.083,191.501,481.173,183.602z M463.501,225.982c-3.254,3.256-7.746,5.118-12.352,5.118l-336.449-0.009 l-38.583-17.458l38.602-17.461l336.448-0.007c4.588,0,9.08,1.862,12.334,5.11c3.254,3.247,5.109,7.736,5.109,12.365 C468.611,218.237,466.755,222.736,463.501,225.982z"/></g></g></g>',
  bucket: '<path d="M5 16l1.465 1.638a2 2 0 1 1 -3.015 .099l1.55 -1.737"/><path d="M13.737 9.737c2.299 -2.3 3.23 -5.095 2.081 -6.245c-1.15 -1.15 -3.945 -.217 -6.244 2.082c-2.3 2.299 -3.231 5.095 -2.082 6.244c1.15 1.15 3.946 .218 6.245 -2.081"/><path d="M7.492 11.818c.362 .362 .768 .676 1.208 .934l6.895 4.047c1.078 .557 2.255 -.075 3.692 -1.512c1.437 -1.437 2.07 -2.614 1.512 -3.692c-.372 -.718 -1.72 -3.017 -4.047 -6.895a6.015 6.015 0 0 0 -.934 -1.208"/>',
  bucketRoller: '<g transform="translate(0.5, -1.5)"><path d="M5 5a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2l0 -2"/><path d="M19 6h1a2 2 0 0 1 2 2a5 5 0 0 1 -5 5l-5 0v2"/><path d="M10 16a1 1 0 0 1 1 -1h2a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1l0 -4"/></g>',
  eyedropper: '<path stroke-linecap="round" stroke-linejoin="round" d="m14 13l-5 5l-5 2l2-5l5-5M9 8l7 7m-2-2l1 1l4-4a3.536 3.536 0 0 0-5-5l-4 4l1 1"/>',
  marquee: '<g transform="translate(0, 0) scale(0.75)"><path d="M12 6H8V2H6v4H2v2h4v4h2V8h4zm4 0h4v2h-4zm8 0v2h4v4h2V8a2 2 0 0 0-2-2ZM6 16h2v4H6zm2 12v-4H6v4a2 2 0 0 0 2 2h4v-2Zm20-12h2v4h-2zM16 28h4v2h-4zm12-4v4h-4v2h4a2 2 0 0 0 2-2v-4Z"/></g>',
  lasso: '<path d="M4.028 13.252c-.657 -.972 -1.028 -2.078 -1.028 -3.252c0 -3.866 4.03 -7 9 -7s9 3.134 9 7s-4.03 7 -9 7c-1.913 0 -3.686 -.464 -5.144 -1.255"/><path d="M3 15a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M5 17c0 1.42 .316 2.805 1 4"/>',
  lassoPoly: '<path d="M4.028 13.252l-1.028 -3.252l2 -7l7 5l8 -3l1 9l-9 3l-5.144 -1.255"/><path d="M3 15a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M5 17c0 1.42 .316 2.805 1 4"/>',
  wand: '<g transform="translate(24, 0) scale(-1, 1)"><path stroke-linecap="round" stroke-linejoin="round" d="M14.0002 7.00004L16.8286 9.82846M3.69763 19.5653L4.26331 20.131C4.65933 20.527 4.85734 20.7251 5.08567 20.7992C5.28651 20.8645 5.50286 20.8645 5.7037 20.7992C5.93203 20.7251 6.13004 20.527 6.52606 20.131L20.0828 6.57427C20.4788 6.17825 20.6768 5.98025 20.751 5.75192C20.8163 5.55107 20.8163 5.33473 20.751 5.13388C20.6768 4.90555 20.4788 4.70755 20.0828 4.31153L19.5171 3.74584C19.1211 3.34983 18.9231 3.15182 18.6948 3.07763C18.4939 3.01237 18.2776 3.01237 18.0767 3.07763C17.8484 3.15182 17.6504 3.34983 17.2544 3.74585L3.69763 17.3026C3.30161 17.6986 3.1036 17.8966 3.02941 18.125C2.96415 18.3258 2.96415 18.5422 3.02941 18.743C3.1036 18.9713 3.30161 19.1693 3.69763 19.5653Z"/></g>',
  pen: '<g transform="translate(1.5, 2.5)"><g transform="rotate(-90 12 12)"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4L6.81877 13.8657C7.51796 16.3128 9.45494 18 12 18C12.575 18 13.1499 17.8953 13.7037 17.7037L15.5858 19.5858C16.3668 20.3668 17.6332 20.3668 18.4142 19.5858L19.5858 18.4142C20.3668 17.6332 20.3668 16.3668 19.5858 15.5858L17.7083 13.7083C17.8964 13.1601 18 12.5852 18 12C18 9.45494 16.3128 7.51796 13.8657 6.81877L4 4ZM4 4L11.2929 11.2929M11.2929 11.2929C11.1119 11.4739 11 11.7239 11 12C11 12.5523 11.4477 13 12 13C12.5523 13 13 12.5523 13 12C13 11.4477 12.5523 11 12 11C11.7239 11 11.4739 11.1119 11.2929 11.2929Z"/></g></g>',
  penHandle: '<g transform="rotate(-90 12 12)"><path stroke-linecap="round" stroke-linejoin="round" d="M8.3184 20.5112L3.0341 3.9139C2.8602 3.3677 3.3816 2.8558 3.9268 3.0373L20.5197 8.5617C21.1361 8.7669 21.1671 9.6243 20.5672 9.8732L13.4774 12.8146C13.3157 12.8817 13.1848 13.0065 13.1107 13.1647L9.6254 20.596C9.3541 21.174 8.5121 21.1195 8.3184 20.5112Z"/></g>',
  zoom: '<g transform="translate(-0.6, -0.6)"><path d="M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"/><path d="M7 10l6 0"/><path d="M10 7l0 6"/><path d="M21 21l-6 -6"/></g>',
  zoomOut: '<g transform="translate(-0.6, -0.6)"><path d="M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"/><path d="M7 10l6 0"/><path d="M21 21l-6 -6"/></g>',
  grab: '<path d="M8 13v-7.5a1.5 1.5 0 0 1 3 0v6.5"/><path d="M11 5.5v-2a1.5 1.5 0 1 1 3 0v8.5"/><path d="M14 5.5a1.5 1.5 0 0 1 3 0v6.5"/><path d="M17 7.5a1.5 1.5 0 0 1 3 0v8.5a6 6 0 0 1 -6 6h-2h.208a6 6 0 0 1 -5.012 -2.7a69.74 69.74 0 0 1 -.196 -.3c-.312 -.479 -1.407 -2.388 -3.286 -5.728a1.5 1.5 0 0 1 .536 -2.022a1.867 1.867 0 0 1 2.28 .28l1.47 1.47"/>',
  grabbing: '<path d="M8 11v-3a1.5 1.5 0 0 1 3 0v2"/><path d="M11 8v-1.5a1.5 1.5 0 0 1 3 0v3.5"/><path d="M14 8.5a1.5 1.5 0 0 1 3 0v3.5"/><path d="M17 10a1.5 1.5 0 0 1 3 0v5a6 6 0 0 1 -6 6h-2h.208a6 6 0 0 1 -5.012 -2.7l-2.6 -3.9a1.5 1.5 0 0 1 .536 -2.022a1.867 1.867 0 0 1 2.28 .28l1.588 1.342"/>',
  pointer: '<path d="M8 13v-8.5a1.5 1.5 0 0 1 3 0v7.5"/><path d="M11 11.5v-2a1.5 1.5 0 0 1 3 0v2.5"/><path d="M14 12v-1.5a1.5 1.5 0 0 1 3 0v1.5"/><path d="M17 12v-1a1.5 1.5 0 0 1 3 0v4.5a6 6 0 0 1 -6 6h-2h.208a6 6 0 0 1 -5.012 -2.7a69.74 69.74 0 0 1 -.196 -.3c-.312 -.479 -1.407 -2.388 -3.286 -5.728a1.5 1.5 0 0 1 .536 -2.022a1.867 1.867 0 0 1 2.28 .28l1.47 1.47"/>',
  ewResize: '<path d="M5 12h14"/><path d="M8 9l-3 3l3 3"/><path d="M16 9l3 3l-3 3"/>',
  nsResize: '<path d="M12 5v14"/><path d="M9 8l3 -3l3 3"/><path d="M9 16l3 3l3 -3"/>',
  nwseResize: '<path d="M7 7l10 10"/><path d="M11 7h-4v4"/><path d="M13 17h4v-4"/>',
  neswResize: '<path d="M17 7l-10 10"/><path d="M13 7h4v4"/><path d="M11 17h-4v-4"/>',
  crosshair: '<path stroke-linecap="round" stroke-linejoin="round" d="M15.52 12.15h5.85m-18.74 0h5.86M12 8.62V2.78m0 18.44v-5.48"/>',
  rotate: '<path d="M19.95 11a8 8 0 1 0 -.5 4m.5 5v-5h-5"/>',
  distort: '<path stroke-linecap="round" stroke-linejoin="round" d="M5 4l13 5l-5 2l-2 5z"/>',
  warpNode: '<path stroke-linecap="round" stroke-linejoin="round" d="M4 12c2 -4 6 -6 8 -6s6 2 8 6"/><circle cx="12" cy="12" r="2.2"/>',
  layerPick: '<path stroke-linecap="round" stroke-linejoin="round" d="M2.5 7V4.5a2 2 0 0 1 2-2H7m6 0h2.5a2 2 0 0 1 2 2V7m-15 6v2.5a2 2 0 0 0 2 2H7m4-6.5l10 3.75l-4.25 2l-2 4.25Z"/>',
  notAllowed: '<path d="M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0 -16 0"/><path d="M6.5 6.5l11 11"/>',
  tlReorder: '<path d="M12 4v16"/><path d="M8 9l-3 3l3 3"/><path d="M16 9l3 3l-3 3"/>',
  tlLeft: '<path d="M6 5v14"/><path d="M19 12h-9"/><path d="M13 8l-4 4l4 4"/>',
  tlRight: '<path d="M18 5v14"/><path d="M5 12h9"/><path d="M11 8l4 4l-4 4"/>',
  tlPair: '<path d="M12 5v14"/><path d="M7 9l-3 3l3 3"/><path d="M17 9l3 3l-3 3"/>',
};

export const CURSOR_MOVE = buildSvgCursor(CURSOR_PATHS.move, { hotX: 12, hotY: 12, fallback: "move" });
export const CURSOR_PENCIL = buildSvgCursor(CURSOR_PATHS.pencil, { hotX: 3, hotY: 21, fallback: "crosshair", mirrorable: true });
export const CURSOR_PENCIL_ALPHA_LOCK = buildSvgCursor(CURSOR_PATHS.pencil, { hotX: 3, hotY: 21, fallback: "crosshair", badge: "alphaLock", stateBadge: { cx: 4.6, cy: 4.6, r: 3.0 }, mirrorable: true });
export const CURSOR_PENCIL_BLOCKED = buildSvgCursor(CURSOR_PATHS.pencil, { hotX: 3, hotY: 21, fallback: "not-allowed", notAllowedBadge: { cx: 4.6, cy: 4.6, r: 3.2, strokeWidth: 1.4, outlineWidth: 3.5, color: "#fff", fill: "#000" }, mirrorable: true });
export const CURSOR_ERASER = buildSvgCursor(CURSOR_PATHS.eraser, { hotX: 5, hotY: 20, fallback: "crosshair", mirrorable: true });
export const CURSOR_ERASER_BLOCKED = buildSvgCursor(CURSOR_PATHS.eraser, { hotX: 5, hotY: 20, fallback: "not-allowed", notAllowedBadge: { cx: 4.6, cy: 4.6, r: 3.2, strokeWidth: 1.4, outlineWidth: 3.5, color: "#fff", fill: "#000" }, mirrorable: true });
export const CURSOR_AIRBRUSH = buildSvgCursor(CURSOR_PATHS.airbrush, { hotX: 4, hotY: 21, fallback: "crosshair", strokeWidth: 22.6235, outlineWidth: 82.2673, fill: "#fff", mirrorable: true });
export const CURSOR_AIRBRUSH_ALPHA_LOCK = buildSvgCursor(CURSOR_PATHS.airbrush, { hotX: 4, hotY: 21, fallback: "crosshair", strokeWidth: 22.6235, outlineWidth: 82.2673, fill: "#fff", badge: "alphaLock", stateBadge: { cx: 5.8, cy: 8.5, r: 3.0 }, mirrorable: true });
export const CURSOR_AIRBRUSH_BLOCKED = buildSvgCursor(CURSOR_PATHS.airbrush, { hotX: 4, hotY: 21, fallback: "not-allowed", strokeWidth: 22.6235, outlineWidth: 82.2673, fill: "#fff", notAllowedBadge: { cx: 5.8, cy: 8.5, r: 3.5, strokeWidth: 1.4, outlineWidth: 4, color: "#fff", fill: "#000" }, mirrorable: true });
export const CURSOR_BUCKET = buildSvgCursor(CURSOR_PATHS.bucket, { hotX: 5, hotY: 21, fallback: "crosshair", mirrorable: true });
export const CURSOR_BUCKET_BLOCKED = buildSvgCursor(CURSOR_PATHS.bucket, { hotX: 5, hotY: 21, fallback: "not-allowed", notAllowedBadge: { cx: 4.9, cy: 18.9, r: 3.5, strokeWidth: 1.4, outlineWidth: 3.3, color: "#fff", fill: "#000" }, mirrorable: true });
export const CURSOR_BUCKET_ROLLER = buildSvgCursor(CURSOR_PATHS.bucketRoller, { hotX: 5, hotY: 1, fallback: "crosshair", mirrorable: true });
export const CURSOR_BUCKET_ROLLER_BLOCKED = buildSvgCursor(CURSOR_PATHS.bucketRoller, { hotX: 5, hotY: 1, fallback: "not-allowed", notAllowedBadge: { cx: 4.5, cy: 13.1, r: 3.3, strokeWidth: 1.4, outlineWidth: 3.5, color: "#fff", fill: "#000" }, mirrorable: true });
export const CURSOR_EYEDROPPER = buildSvgCursor(CURSOR_PATHS.eyedropper, { hotX: 3, hotY: 21, fallback: "crosshair", mirrorable: true });
export const CURSOR_MARQUEE = buildSvgCursor(CURSOR_PATHS.marquee, { hotX: 5, hotY: 5, fallback: "crosshair", strokeWidth: 0.9, outlineWidth: 3.3, fill: "#fff", mirrorable: true });
export const CURSOR_LASSO = buildSvgCursor(CURSOR_PATHS.lasso, { hotX: 6, hotY: 22, fallback: "crosshair", mirrorable: true });
export const CURSOR_LASSO_ADD = buildSvgCursor(CURSOR_PATHS.lasso, { hotX: 6, hotY: 22, fallback: "crosshair", badge: "add", mirrorable: true });
export const CURSOR_LASSO_SUBTRACT = buildSvgCursor(CURSOR_PATHS.lasso, { hotX: 6, hotY: 22, fallback: "crosshair", badge: "subtract", mirrorable: true });
export const CURSOR_LASSO_POLY = buildSvgCursor(CURSOR_PATHS.lassoPoly, { hotX: 6, hotY: 22, fallback: "crosshair", mirrorable: true });
export const CURSOR_LASSO_POLY_ADD = buildSvgCursor(CURSOR_PATHS.lassoPoly, { hotX: 6, hotY: 22, fallback: "crosshair", badge: "add", mirrorable: true });
export const CURSOR_LASSO_POLY_SUBTRACT = buildSvgCursor(CURSOR_PATHS.lassoPoly, { hotX: 6, hotY: 22, fallback: "crosshair", badge: "subtract", mirrorable: true });
export const CURSOR_WAND = buildSvgCursor(CURSOR_PATHS.wand, { hotX: 3, hotY: 3, fallback: "crosshair", mirrorable: true });
export const CURSOR_WAND_ADD = buildSvgCursor(CURSOR_PATHS.wand, { hotX: 3, hotY: 3, fallback: "crosshair", badge: "add", stateBadge: { cx: 14, cy: 3.5, r: 3.6, strokeWidth: 1.35, outlineWidth: 2.6, color: "#fff" }, mirrorable: true });
export const CURSOR_WAND_SUBTRACT = buildSvgCursor(CURSOR_PATHS.wand, { hotX: 3, hotY: 3, fallback: "crosshair", badge: "subtract", stateBadge: { cx: 14, cy: 3.5, r: 3.6, strokeWidth: 1.35, outlineWidth: 2.6, color: "#fff" }, mirrorable: true });
export const CURSOR_PEN = buildSvgCursor(CURSOR_PATHS.pen, { hotX: 5, hotY: 23, fallback: "crosshair", strokeWidth: 1.8, outlineWidth: 4, mirrorable: true });
export const CURSOR_PEN_ADD = buildSvgCursor(CURSOR_PATHS.pen, { hotX: 5, hotY: 23, fallback: "crosshair", strokeWidth: 1.8, outlineWidth: 4, badge: "add", stateBadge: { cx: 5.5, cy: 5.5, r: 4, strokeWidth: 2, outlineWidth: 4, color: "#fff" }, mirrorable: true });
export const CURSOR_PEN_SELECT = buildSvgCursor(CURSOR_PATHS.pen, { hotX: 5, hotY: 23, fallback: "crosshair", strokeWidth: 1.8, outlineWidth: 4, badge: "select", stateBadge: { cx: 5, cy: 5, r: 3.5, outlineWidth: 1.2, color: "#fff" }, mirrorable: true });
export const CURSOR_PEN_MARQUEE = buildSvgCursor(CURSOR_PATHS.pen, { hotX: 5, hotY: 23, fallback: "crosshair", strokeWidth: 1.8, outlineWidth: 4, badge: "marquee", stateBadge: { cx: 5.5, cy: 5, r: 4.5, strokeWidth: 1.25, outlineWidth: 3.2, color: "#fff" }, mirrorable: true });
export const CURSOR_PEN_SUBTRACT = buildSvgCursor(CURSOR_PATHS.pen, { hotX: 5, hotY: 23, fallback: "crosshair", strokeWidth: 1.8, outlineWidth: 4, badge: "subtract", stateBadge: { cx: 5.5, cy: 5.5, r: 4, strokeWidth: 2, outlineWidth: 4, color: "#fff" }, mirrorable: true });
export const CURSOR_PEN_CLOSE = buildSvgCursor(CURSOR_PATHS.pen, { hotX: 5, hotY: 23, fallback: "crosshair", strokeWidth: 1.8, outlineWidth: 4, badge: "close", stateBadge: { cx: 5.5, cy: 5, r: 3.4, strokeWidth: 1.7, outlineWidth: 4, color: "#fff" }, mirrorable: true });
export const CURSOR_PEN_MOVE = buildSvgCursor(CURSOR_PATHS.pen, { hotX: 5, hotY: 23, fallback: "move", strokeWidth: 1.8, outlineWidth: 4, badge: "move", stateBadge: { cx: 6, cy: 6, r: 5.5, strokeWidth: 2.1, outlineWidth: 2.2, color: "#fff" }, mirrorable: true });
export const CURSOR_PEN_HANDLE = buildSvgCursor(CURSOR_PATHS.penHandle, { hotX: 4, hotY: 20, fallback: "pointer", compact: true, strokeWidth: 2.4, outlineWidth: 4.9, mirrorable: true });
export const CURSOR_ZOOM = buildSvgCursor(CURSOR_PATHS.zoom, { hotX: 10, hotY: 10, fallback: "zoom-in", compact: true, mirrorable: true });
export const CURSOR_ZOOM_OUT = buildSvgCursor(CURSOR_PATHS.zoomOut, { hotX: 10, hotY: 10, fallback: "zoom-out", compact: true, mirrorable: true });

export const CURSOR_GRAB = buildSvgCursor(CURSOR_PATHS.grab, { hotX: 12, hotY: 3, fallback: "grab", compact: true, outlineWidth: 4.4, fill: "#000", mirrorable: true });
export const CURSOR_GRABBING = buildSvgCursor(CURSOR_PATHS.grabbing, { hotX: 12, hotY: 8, fallback: "grabbing", compact: true, outlineWidth: 4.4, fill: "#000", mirrorable: true });
export const CURSOR_POINTER = buildSvgCursor(CURSOR_PATHS.pointer, { hotX: 10, hotY: 5, fallback: "pointer", compact: true, outlineWidth: 4.4, fill: "#000", mirrorable: true });

export const CURSOR_EW_RESIZE = buildSvgCursor(CURSOR_PATHS.ewResize, { hotX: 12, hotY: 12, fallback: "ew-resize" });
export const CURSOR_NS_RESIZE = buildSvgCursor(CURSOR_PATHS.nsResize, { hotX: 12, hotY: 12, fallback: "ns-resize" });
export const CURSOR_NWSE_RESIZE = buildSvgCursor(CURSOR_PATHS.nwseResize, { hotX: 12, hotY: 12, fallback: "nwse-resize" });
export const CURSOR_NESW_RESIZE = buildSvgCursor(CURSOR_PATHS.neswResize, { hotX: 12, hotY: 12, fallback: "nesw-resize" });

const rotatedResizeCache = new Map<number, string>();

/**
 * Returns a double-headed resize cursor rotated to the given screen angle in degrees.
 * Normalizes modulo 180° and caches generated SVG data URLs per integer degree.
 */
export function getRotatedResizeCursor(angleDeg: number): string {
  const norm = ((Math.round(angleDeg) % 180) + 180) % 180;
  if (norm === 0) return CURSOR_EW_RESIZE;
  if (norm === 45) return CURSOR_NWSE_RESIZE;
  if (norm === 90) return CURSOR_NS_RESIZE;
  if (norm === 135) return CURSOR_NESW_RESIZE;
  const cached = rotatedResizeCache.get(norm);
  if (cached) return cached;
  const paths = `<g transform="rotate(${norm} 12 12)">${CURSOR_PATHS.ewResize}</g>`;
  const fallback =
    norm < 23 || norm >= 158
      ? "ew-resize"
      : norm < 68
        ? "nwse-resize"
        : norm < 113
          ? "ns-resize"
          : "nesw-resize";
  const cursor = buildSvgCursor(paths, { hotX: 12, hotY: 12, fallback });
  rotatedResizeCache.set(norm, cursor);
  return cursor;
}
export const CURSOR_CROSSHAIR = buildSvgCursor(CURSOR_PATHS.crosshair, { hotX: 12, hotY: 12, fallback: "crosshair" });
export const CURSOR_ROTATE = buildSvgCursor(CURSOR_PATHS.rotate, { hotX: 12, hotY: 12, fallback: "crosshair", strokeWidth: 2, outlineWidth: 4 });
export const CURSOR_DISTORT = buildSvgCursor(CURSOR_PATHS.distort, { hotX: 5, hotY: 4, fallback: "crosshair", strokeWidth: 1.8, outlineWidth: 3.8, fill: "#fff", badge: "select", stateBadge: { cx: 18.5, cy: 18.5, r: 2.25, outlineWidth: 1.3, color: "#fff" } });
export const CURSOR_LAYER_PICK = buildSvgCursor(CURSOR_PATHS.layerPick, { hotX: 10, hotY: 10, fallback: "crosshair", mirrorable: true });
export const CURSOR_NOT_ALLOWED = buildSvgCursor(CURSOR_PATHS.notAllowed, { hotX: 12, hotY: 12, fallback: "not-allowed" });

/**
 * Updates mirrorable `:root` CSS cursor variables for the active handedness.
 * Diagonal resize and timeline left/right cursors are intentionally excluded.
 */
export function updateCursorCssVarsForHandedness(isLeftHanded: boolean): void {
  if (typeof document === "undefined") return;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty(
    "--cursor-grab",
    resolveCursorForHandedness(CURSOR_GRAB, isLeftHanded)
  );
  rootStyle.setProperty(
    "--cursor-grabbing",
    resolveCursorForHandedness(CURSOR_GRABBING, isLeftHanded)
  );
  rootStyle.setProperty(
    "--cursor-pointer",
    resolveCursorForHandedness(CURSOR_POINTER, isLeftHanded)
  );
}

/**
 * Initializes `:root` CSS cursor variables using the calibrated 25x25 cursor set.
 */
export function initCursorCssVars(): void {
  if (typeof document === "undefined") return;
  const rootStyle = document.documentElement.style;
  updateCursorCssVarsForHandedness(false);
  rootStyle.setProperty("--cursor-ew-resize", CURSOR_EW_RESIZE);
  rootStyle.setProperty("--cursor-ns-resize", CURSOR_NS_RESIZE);
  rootStyle.setProperty("--cursor-crosshair", CURSOR_CROSSHAIR);
  rootStyle.setProperty("--cursor-tl-reorder", buildSvgCursor(CURSOR_PATHS.tlReorder, { hotX: 12, hotY: 12, fallback: "ew-resize" }));
  rootStyle.setProperty("--cursor-tl-left", buildSvgCursor(CURSOR_PATHS.tlLeft, { hotX: 12, hotY: 12, fallback: "w-resize" }));
  rootStyle.setProperty("--cursor-tl-right", buildSvgCursor(CURSOR_PATHS.tlRight, { hotX: 12, hotY: 12, fallback: "e-resize" }));
  rootStyle.setProperty("--cursor-tl-pair", buildSvgCursor(CURSOR_PATHS.tlPair, { hotX: 12, hotY: 12, fallback: "col-resize" }));
}
