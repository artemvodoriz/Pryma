import { getIconPaths, type IconId } from "./icons";
import { PHOSPHOR_PATHS } from "./phosphorPaths";
import type { IconSet } from "./types";

/**
 * Unified 24x24 custom SVG cursors (white glyph with black outline)
 * supporting both Tabler (24x24 stroke) and Phosphor (256x256 fill) presets.
 */
export function buildSvgCursor(
  paths: string,
  hotX = 12,
  hotY = 12,
  fallback = "default",
  compact = false,
  viewBox: 24 | 256 = 24
): string {
  let body: string;
  if (viewBox === 256) {
    const scale = compact ? 0.078125 : 0.09375; // 20/256 or 24/256
    const offset = compact ? 2 : 0;
    body = `<g transform="translate(${offset}, ${offset}) scale(${scale})"><g fill="#000" stroke="#000" stroke-width="38" stroke-linecap="round" stroke-linejoin="round">${paths}</g><g fill="#fff">${paths}</g></g>`;
  } else {
    body = compact
      ? `<g transform="translate(2, 2) scale(0.8333)"><g stroke="#000" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">${paths}</g><g stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${paths}</g></g>`
      : `<g stroke="#000" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">${paths}</g><g stroke="#fff" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${paths}</g>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none">${body}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hotX} ${hotY}, ${fallback}`;
}

/**
 * Builds a 24x24 tool cursor with bottom-left crosshair hotspot (4, 20),
 * optional +/- selection badge, and tool icon from the active preset.
 */
export function buildToolCursorFromIcon(
  iconId: IconId,
  badge?: "add" | "subtract",
  iconSet?: IconSet
): string {
  const { viewBox, paths } = getIconPaths(iconId, iconSet);
  const crosshair = '<path d="M4 17.5v5M1.5 20h5"/>';
  const badgePath =
    badge === "add"
      ? '<path d="M9.5 19.5v4M7.5 21.5h4"/>'
      : badge === "subtract"
        ? '<path d="M7.5 21.5h4"/>'
        : "";
  const glyph =
    viewBox === 256
      ? `<g transform="translate(4, 0) scale(0.078125)"><g fill="#000" stroke="#000" stroke-width="40" stroke-linecap="round" stroke-linejoin="round">${paths}</g><g fill="#fff">${paths}</g></g>`
      : `<g transform="translate(4, 0) scale(0.8333)"><g stroke="#000" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">${paths}</g><g stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${paths}</g></g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><g stroke="#000" stroke-width="2.75" stroke-linecap="round">${crosshair}${badgePath}</g><g stroke="#fff" stroke-width="1.25" stroke-linecap="round">${crosshair}${badgePath}</g>${glyph}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 4 20, crosshair`;
}

/**
 * Builds a centered 24x24 cursor from an IconId in the active preset.
 */
export function buildIconCursor(
  iconId: IconId,
  hotX = 12,
  hotY = 12,
  fallback = "default",
  compact = false,
  iconSet?: IconSet
): string {
  const { viewBox, paths } = getIconPaths(iconId, iconSet);
  return buildSvgCursor(paths, hotX, hotY, fallback, compact, viewBox);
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

export let CURSOR_GRAB = buildSvgCursor(TABLER_CURSORS.grab, 12, 12, "grab", true);
export let CURSOR_GRABBING = buildSvgCursor(TABLER_CURSORS.grabbing, 12, 12, "grabbing", true);
export let CURSOR_POINTER = buildSvgCursor(TABLER_CURSORS.pointer, 10, 5, "pointer", true);
export let CURSOR_MOVE = buildSvgCursor(TABLER_CURSORS.move, 12, 12, "move");
export let CURSOR_EW_RESIZE = buildSvgCursor(TABLER_CURSORS.ewResize, 12, 12, "ew-resize");
export let CURSOR_NS_RESIZE = buildSvgCursor(TABLER_CURSORS.nsResize, 12, 12, "ns-resize");
export let CURSOR_NWSE_RESIZE = buildSvgCursor(TABLER_CURSORS.nwseResize, 12, 12, "nwse-resize");
export let CURSOR_NESW_RESIZE = buildSvgCursor(TABLER_CURSORS.neswResize, 12, 12, "nesw-resize");
export let CURSOR_CROSSHAIR = buildSvgCursor(TABLER_CURSORS.crosshair, 12, 12, "crosshair");
export let CURSOR_ROTATE = buildSvgCursor(TABLER_CURSORS.rotate, 12, 12, "crosshair");
export let CURSOR_LAYER_PICK = buildSvgCursor(TABLER_CURSORS.layerPick, 12, 12, "crosshair");
export let CURSOR_NOT_ALLOWED = buildSvgCursor(TABLER_CURSORS.notAllowed, 12, 12, "not-allowed");

/**
 * Rebuilds all cursor tokens and updates `:root` CSS cursor variables
 * for the selected icon preset ("tabler" | "phosphor").
 */
export function applyCursorPreset(iconSet: IconSet): void {
  if (iconSet === "phosphor") {
    CURSOR_GRAB = buildSvgCursor(PHOSPHOR_PATHS.handGrab, 12, 12, "grab", true, 256);
    CURSOR_GRABBING = buildSvgCursor(PHOSPHOR_PATHS.handGrabbing, 12, 12, "grabbing", true, 256);
    CURSOR_POINTER = buildSvgCursor(PHOSPHOR_PATHS.handPointer, 10, 5, "pointer", true, 256);
    CURSOR_MOVE = buildSvgCursor(PHOSPHOR_PATHS.move, 12, 12, "move", false, 256);
    CURSOR_EW_RESIZE = buildSvgCursor(PHOSPHOR_PATHS.ewResize, 12, 12, "ew-resize", false, 256);
    CURSOR_NS_RESIZE = buildSvgCursor(PHOSPHOR_PATHS.nsResize, 12, 12, "ns-resize", false, 256);
    CURSOR_NWSE_RESIZE = buildSvgCursor(
      `<g transform="rotate(90 128 128)">${PHOSPHOR_PATHS.diagResize}</g>`,
      12,
      12,
      "nwse-resize",
      false,
      256
    );
    CURSOR_NESW_RESIZE = buildSvgCursor(PHOSPHOR_PATHS.diagResize, 12, 12, "nesw-resize", false, 256);
    CURSOR_CROSSHAIR = buildSvgCursor(PHOSPHOR_PATHS.crosshair, 12, 12, "crosshair", false, 256);
    CURSOR_ROTATE = buildSvgCursor(PHOSPHOR_PATHS.rotate, 12, 12, "crosshair", false, 256);
    CURSOR_LAYER_PICK = buildSvgCursor(PHOSPHOR_PATHS.marquee, 12, 12, "crosshair", false, 256);
    CURSOR_NOT_ALLOWED = buildSvgCursor(PHOSPHOR_PATHS.notAllowed, 12, 12, "not-allowed", false, 256);
  } else {
    CURSOR_GRAB = buildSvgCursor(TABLER_CURSORS.grab, 12, 12, "grab", true);
    CURSOR_GRABBING = buildSvgCursor(TABLER_CURSORS.grabbing, 12, 12, "grabbing", true);
    CURSOR_POINTER = buildSvgCursor(TABLER_CURSORS.pointer, 10, 5, "pointer", true);
    CURSOR_MOVE = buildSvgCursor(TABLER_CURSORS.move, 12, 12, "move");
    CURSOR_EW_RESIZE = buildSvgCursor(TABLER_CURSORS.ewResize, 12, 12, "ew-resize");
    CURSOR_NS_RESIZE = buildSvgCursor(TABLER_CURSORS.nsResize, 12, 12, "ns-resize");
    CURSOR_NWSE_RESIZE = buildSvgCursor(TABLER_CURSORS.nwseResize, 12, 12, "nwse-resize");
    CURSOR_NESW_RESIZE = buildSvgCursor(TABLER_CURSORS.neswResize, 12, 12, "nesw-resize");
    CURSOR_CROSSHAIR = buildSvgCursor(TABLER_CURSORS.crosshair, 12, 12, "crosshair");
    CURSOR_ROTATE = buildSvgCursor(TABLER_CURSORS.rotate, 12, 12, "crosshair");
    CURSOR_LAYER_PICK = buildSvgCursor(TABLER_CURSORS.layerPick, 12, 12, "crosshair");
    CURSOR_NOT_ALLOWED = buildSvgCursor(TABLER_CURSORS.notAllowed, 12, 12, "not-allowed");
  }

  if (typeof document !== "undefined") {
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--cursor-grab", CURSOR_GRAB);
    rootStyle.setProperty("--cursor-grabbing", CURSOR_GRABBING);
    rootStyle.setProperty("--cursor-ew-resize", CURSOR_EW_RESIZE);
    rootStyle.setProperty("--cursor-ns-resize", CURSOR_NS_RESIZE);
    rootStyle.setProperty("--cursor-crosshair", CURSOR_CROSSHAIR);
    rootStyle.setProperty("--cursor-pointer", CURSOR_POINTER);

    const tlReorder =
      iconSet === "phosphor"
        ? buildSvgCursor(PHOSPHOR_PATHS.tlReorder, 12, 12, "ew-resize", false, 256)
        : buildSvgCursor(TABLER_CURSORS.tlReorder, 12, 12, "ew-resize");
    const tlLeft =
      iconSet === "phosphor"
        ? buildSvgCursor(PHOSPHOR_PATHS.chevronLeft, 12, 12, "w-resize", false, 256)
        : buildSvgCursor(TABLER_CURSORS.tlLeft, 12, 12, "w-resize");
    const tlRight =
      iconSet === "phosphor"
        ? buildSvgCursor(PHOSPHOR_PATHS.chevronRight, 12, 12, "e-resize", false, 256)
        : buildSvgCursor(TABLER_CURSORS.tlRight, 12, 12, "e-resize");
    const tlPair =
      iconSet === "phosphor"
        ? buildSvgCursor(PHOSPHOR_PATHS.tlSplit, 12, 12, "col-resize", false, 256)
        : buildSvgCursor(TABLER_CURSORS.tlPair, 12, 12, "col-resize");

    rootStyle.setProperty("--cursor-tl-reorder", tlReorder);
    rootStyle.setProperty("--cursor-tl-left", tlLeft);
    rootStyle.setProperty("--cursor-tl-right", tlRight);
    rootStyle.setProperty("--cursor-tl-pair", tlPair);
  }
}
