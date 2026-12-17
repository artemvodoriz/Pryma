import { getIconPaths, type IconId } from "./icons";

/**
 * Unified 24x24 custom Tabler SVG cursors (white glyph with black outline).
 */
export function buildSvgCursor(
  paths: string,
  hotX = 12,
  hotY = 12,
  fallback = "default",
  compact = false
): string {
  const body = compact
    ? `<g transform="translate(2, 2) scale(0.8333)"><g stroke="#000" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">${paths}</g><g stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${paths}</g></g>`
    : `<g stroke="#000" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">${paths}</g><g stroke="#fff" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${paths}</g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none">${body}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hotX} ${hotY}, ${fallback}`;
}

/**
 * Builds a 24x24 tool cursor with bottom-left crosshair hotspot (4, 20),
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
  const glyph = `<g transform="translate(4, 0) scale(0.8333)"><g stroke="#000" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">${paths}</g><g stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${paths}</g></g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><g stroke="#000" stroke-width="2.75" stroke-linecap="round">${crosshair}${badgePath}</g><g stroke="#fff" stroke-width="1.25" stroke-linecap="round">${crosshair}${badgePath}</g>${glyph}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 4 20, crosshair`;
}

/**
 * Builds a centered 24x24 cursor from an IconId.
 */
export function buildIconCursor(
  iconId: IconId,
  hotX = 12,
  hotY = 12,
  fallback = "default",
  compact = false
): string {
  return buildSvgCursor(getIconPaths(iconId), hotX, hotY, fallback, compact);
}

const TABLER_CURSORS = {
  grab: '<path d="M8 13v-7.5a1.5 1.5 0 0 1 3 0v6.5"/><path d="M11 5.5v-2a1.5 1.5 0 1 1 3 0v8.5"/><path d="M14 5.5a1.5 1.5 0 0 1 3 0v6.5"/><path d="M17 7.5a1.5 1.5 0 0 1 3 0v8.5a6 6 0 0 1 -6 6h-2h.208a6 6 0 0 1 -5.012 -2.7a69.74 69.74 0 0 1 -.196 -.3c-.312 -.479 -1.407 -2.388 -3.286 -5.728a1.5 1.5 0 0 1 .536 -2.022a1.867 1.867 0 0 1 2.28 .28l1.47 1.47"/>',
  grabbing: '<path d="M8 11v-3a1.5 1.5 0 0 1 3 0v2"/><path d="M11 8v-1.5a1.5 1.5 0 0 1 3 0v3.5"/><path d="M14 8.5a1.5 1.5 0 0 1 3 0v3.5"/><path d="M17 10a1.5 1.5 0 0 1 3 0v5a6 6 0 0 1 -6 6h-2h.208a6 6 0 0 1 -5.012 -2.7l-2.6 -3.9a1.5 1.5 0 0 1 .536 -2.022a1.867 1.867 0 0 1 2.28 .28l1.588 1.342"/>',
  pointer: '<path d="M8 13v-8.5a1.5 1.5 0 0 1 3 0v7.5"/><path d="M11 11.5v-2a1.5 1.5 0 0 1 3 0v2.5"/><path d="M14 12v-1.5a1.5 1.5 0 0 1 3 0v1.5"/><path d="M17 12v-1a1.5 1.5 0 0 1 3 0v4.5a6 6 0 0 1 -6 6h-2h.208a6 6 0 0 1 -5.012 -2.7a69.74 69.74 0 0 1 -.196 -.3c-.312 -.479 -1.407 -2.388 -3.286 -5.728a1.5 1.5 0 0 1 .536 -2.022a1.867 1.867 0 0 1 2.28 .28l1.47 1.47"/>',
  move: '<path d="M18 9l3 3l-3 3"/><path d="M15 12h6"/><path d="M6 9l-3 3l3 3"/><path d="M3 12h6"/><path d="M9 18l3 3l3 -3"/><path d="M12 15v6"/><path d="M15 6l-3 -3l-3 3"/><path d="M12 3v6"/>',
  ewResize: '<path d="M5 12h14"/><path d="M8 9l-3 3l3 3"/><path d="M16 9l3 3l-3 3"/>',
  nsResize: '<path d="M12 5v14"/><path d="M9 8l3 -3l3 3"/><path d="M9 16l3 3l3 -3"/>',
  nwseResize: '<path d="M7 7l10 10"/><path d="M11 7h-4v4"/><path d="M13 17h4v-4"/>',
  neswResize: '<path d="M17 7l-10 10"/><path d="M13 7h4v4"/><path d="M11 17h-4v-4"/>',
  crosshair: '<path d="M12 5v14M5 12h14"/>',
  rotate: '<path d="M19.95 11a8 8 0 1 0 -.5 4m.5 5v-5h-5"/>',
  layerPick: '<path d="M4 8v-2a2 2 0 0 1 2 -2h2"/><path d="M4 16v2a2 2 0 0 0 2 2h2"/><path d="M16 4h2a2 2 0 0 1 2 2v2"/><path d="M16 20h2a2 2 0 0 0 2 -2v-2"/><path d="M9 12l6 0"/><path d="M12 9l0 6"/>',
  notAllowed: '<path d="M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0 -16 0"/><path d="M6.5 6.5l11 11"/>',
  tlReorder: '<path d="M12 4v16"/><path d="M8 9l-3 3l3 3"/><path d="M16 9l3 3l-3 3"/>',
  tlLeft: '<path d="M6 5v14"/><path d="M19 12h-9"/><path d="M13 8l-4 4l4 4"/>',
  tlRight: '<path d="M18 5v14"/><path d="M5 12h9"/><path d="M11 8l4 4l-4 4"/>',
  tlPair: '<path d="M12 5v14"/><path d="M7 9l-3 3l3 3"/><path d="M17 9l3 3l-3 3"/>',
};

export const CURSOR_GRAB = buildSvgCursor(TABLER_CURSORS.grab, 12, 12, "grab", true);
export const CURSOR_GRABBING = buildSvgCursor(TABLER_CURSORS.grabbing, 12, 12, "grabbing", true);
export const CURSOR_POINTER = buildSvgCursor(TABLER_CURSORS.pointer, 10, 5, "pointer", true);
export const CURSOR_MOVE = buildSvgCursor(TABLER_CURSORS.move, 12, 12, "move");
export const CURSOR_EW_RESIZE = buildSvgCursor(TABLER_CURSORS.ewResize, 12, 12, "ew-resize");
export const CURSOR_NS_RESIZE = buildSvgCursor(TABLER_CURSORS.nsResize, 12, 12, "ns-resize");
export const CURSOR_NWSE_RESIZE = buildSvgCursor(TABLER_CURSORS.nwseResize, 12, 12, "nwse-resize");
export const CURSOR_NESW_RESIZE = buildSvgCursor(TABLER_CURSORS.neswResize, 12, 12, "nesw-resize");
export const CURSOR_CROSSHAIR = buildSvgCursor(TABLER_CURSORS.crosshair, 12, 12, "crosshair");
export const CURSOR_ROTATE = buildSvgCursor(TABLER_CURSORS.rotate, 12, 12, "crosshair");
export const CURSOR_LAYER_PICK = buildSvgCursor(TABLER_CURSORS.layerPick, 12, 12, "crosshair");
export const CURSOR_NOT_ALLOWED = buildSvgCursor(TABLER_CURSORS.notAllowed, 12, 12, "not-allowed");

/**
 * Initializes `:root` CSS cursor variables using the Tabler cursor set.
 */
export function initCursorCssVars(): void {
  if (typeof document === "undefined") return;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--cursor-grab", CURSOR_GRAB);
  rootStyle.setProperty("--cursor-grabbing", CURSOR_GRABBING);
  rootStyle.setProperty("--cursor-ew-resize", CURSOR_EW_RESIZE);
  rootStyle.setProperty("--cursor-ns-resize", CURSOR_NS_RESIZE);
  rootStyle.setProperty("--cursor-crosshair", CURSOR_CROSSHAIR);
  rootStyle.setProperty("--cursor-pointer", CURSOR_POINTER);
  rootStyle.setProperty("--cursor-tl-reorder", buildSvgCursor(TABLER_CURSORS.tlReorder, 12, 12, "ew-resize"));
  rootStyle.setProperty("--cursor-tl-left", buildSvgCursor(TABLER_CURSORS.tlLeft, 12, 12, "w-resize"));
  rootStyle.setProperty("--cursor-tl-right", buildSvgCursor(TABLER_CURSORS.tlRight, 12, 12, "e-resize"));
  rootStyle.setProperty("--cursor-tl-pair", buildSvgCursor(TABLER_CURSORS.tlPair, 12, 12, "col-resize"));
}
