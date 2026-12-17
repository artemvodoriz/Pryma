import { PHOSPHOR_PATHS } from "./phosphorPaths";
import type { IconSet } from "./types";

interface IconEntry {
  tabler: string;
  phosphor: string;
  /** Default stroke-width for Tabler (omitted when CSS controls it). */
  tablerStroke?: number;
  /** True when the Tabler glyph is pure fill (like play/stop). */
  tablerFillOnly?: boolean;
  /** Optional SVG transform on Tabler paths (e.g. mirrored play-back). */
  tablerTransform?: string;
  /** Optional SVG transform on Phosphor paths (e.g. mirrored play-back). */
  phosphorTransform?: string;
}

const ICON_DEFS = {
  // Tools
  pencil: {
    tabler:
      '<path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4" /><path d="M13.5 6.5l4 4" />',
    phosphor: PHOSPHOR_PATHS.pencil,
  },
  eraser: {
    tabler:
      '<path d="M19 20h-10.5l-4.21 -4.3a1 1 0 0 1 0 -1.41l10 -10a1 1 0 0 1 1.41 0l5 5a1 1 0 0 1 0 1.41l-9.2 9.3" /><path d="M18 13.3l-6.3 -6.3" />',
    phosphor: PHOSPHOR_PATHS.eraser,
  },
  airbrush: {
    tabler:
      '<g transform="translate(24, 0) scale(-1, 1)"><path d="M4 10h8v10a1 1 0 0 1 -1 1h-6a1 1 0 0 1 -1 -1v-10z" /><path d="M6 10v-2a1 1 0 0 1 1 -1h2a1 1 0 0 1 1 1v2" /><path d="M15 7h.01" /><path d="M18 9h.01" /><path d="M18 5h.01" /><path d="M21 11h.01" /><path d="M21 7h.01" /><path d="M21 3h.01" /></g>',
    phosphor: PHOSPHOR_PATHS.airbrush,
  },
  bucket: {
    tabler:
      '<path d="M5 16l1.465 1.638a2 2 0 1 1 -3.015 .099l1.55 -1.737" /><path d="M13.737 9.737c2.299 -2.3 3.23 -5.095 2.081 -6.245c-1.15 -1.15 -3.945 -.217 -6.244 2.082c-2.3 2.299 -3.231 5.095 -2.082 6.244c1.15 1.15 3.946 .218 6.245 -2.081" /><path d="M7.492 11.818c.362 .362 .768 .676 1.208 .934l6.895 4.047c1.078 .557 2.255 -.075 3.692 -1.512c1.437 -1.437 2.07 -2.614 1.512 -3.692c-.372 -.718 -1.72 -3.017 -4.047 -6.895a6.015 6.015 0 0 0 -.934 -1.208" />',
    phosphor: PHOSPHOR_PATHS.bucket,
  },
  bucketRoller: {
    tabler:
      '<path d="M5 5a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2l0 -2" /><path d="M19 6h1a2 2 0 0 1 2 2a5 5 0 0 1 -5 5l-5 0v2" /><path d="M10 16a1 1 0 0 1 1 -1h2a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1l0 -4" />',
    phosphor: PHOSPHOR_PATHS.bucketRoller,
  },
  eyedropper: {
    tabler:
      '<path d="M11 7l6 6" /><path d="M4 16l11.7 -11.7a1 1 0 0 1 1.4 0l2.6 2.6a1 1 0 0 1 0 1.4l-11.7 11.7h-4v-4" />',
    phosphor: PHOSPHOR_PATHS.eyedropper,
  },
  move: {
    tabler:
      '<path d="M18 9l3 3l-3 3" /><path d="M15 12h6" /><path d="M6 9l-3 3l3 3" /><path d="M3 12h6" /><path d="M9 18l3 3l3 -3" /><path d="M12 15v6" /><path d="M15 6l-3 -3l-3 3" /><path d="M12 3v6" />',
    phosphor: PHOSPHOR_PATHS.move,
  },
  marquee: {
    tabler:
      '<path d="M4 6a2 2 0 0 1 2 -2m3 0h1.5m3 0h1.5m3 0a2 2 0 0 1 2 2m0 3v1.5m0 3v1.5m0 3a2 2 0 0 1 -2 2m-3 0h-1.5m-3 0h-1.5m-3 0a2 2 0 0 1 -2 -2m0 -3v-1.5m0 -3v-1.5m0 -3" />',
    phosphor: PHOSPHOR_PATHS.marquee,
  },
  lasso: {
    tabler:
      '<path d="M4.028 13.252c-.657 -.972 -1.028 -2.078 -1.028 -3.252c0 -3.866 4.03 -7 9 -7s9 3.134 9 7s-4.03 7 -9 7c-1.913 0 -3.686 -.464 -5.144 -1.255" /><path d="M3 15a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" /><path d="M5 17c0 1.42 .316 2.805 1 4" />',
    phosphor: PHOSPHOR_PATHS.lasso,
  },
  lassoPoly: {
    tabler:
      '<path d="M4 17l4 -11l11 3l-5 11z" /><path d="M3 17a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" />',
    phosphor: PHOSPHOR_PATHS.lassoPoly,
  },
  crop: {
    tabler:
      '<path d="M8 5v10a1 1 0 0 0 1 1h10" /><path d="M5 8h10a1 1 0 0 1 1 1v10" />',
    phosphor: PHOSPHOR_PATHS.crop,
  },
  zoom: {
    tabler:
      '<path d="M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0" /><path d="M7 10l6 0" /><path d="M10 7l0 6" /><path d="M21 21l-6 -6" />',
    phosphor: PHOSPHOR_PATHS.zoom,
  },

  // Visibility & Layers
  eyeOpen: {
    tabler:
      '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6"/>',
    phosphor: PHOSPHOR_PATHS.eyeOpen,
  },
  eyeClosed: {
    tabler:
      '<path d="M21 9c-2.4 2.667 -5.4 4 -9 4c-3.6 0 -6.6 -1.333 -9 -4"/><path d="M3 15l2.5 -3.8"/><path d="M21 14.976l-2.492 -3.776"/><path d="M9 17l.5 -4"/><path d="M15 17l-.5 -4"/>',
    phosphor: PHOSPHOR_PATHS.eyeClosed,
  },
  eyeSlash: {
    tabler:
      '<path d="M10.585 10.587a2 2 0 0 0 2.829 2.828" /><path d="M16.681 16.673a8.717 8.717 0 0 1 -4.681 1.327c-3.6 0 -6.6 -2 -9 -6c1.272 -2.12 2.712 -3.678 4.32 -4.674m2.86 -1.146a9.055 9.055 0 0 1 1.82 -.18c3.6 0 6.6 2 9 6c-.666 1.11 -1.379 2.067 -2.138 2.87" /><path d="M3 3l18 18" />',
    phosphor: PHOSPHOR_PATHS.eyeSlash,
  },
  eyeOnion: {
    tabler:
      '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12h.01"/><path d="M3 12h.01"/><path d="M5 15h.01"/><path d="M5 9h.01"/><path d="M19 15h.01"/><path d="M12 18h.01"/><path d="M12 6h.01"/><path d="M8 17h.01"/><path d="M8 7h.01"/><path d="M16 17h.01"/><path d="M16 7h.01"/><path d="M19 9h.01"/>',
    phosphor: PHOSPHOR_PATHS.eyeOnion,
  },
  eyeEdit: {
    tabler:
      '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M11.192 17.966c-3.242 -.28 -5.972 -2.269 -8.192 -5.966c2.4 -4 5.4 -6 9 -6c3.326 0 6.14 1.707 8.442 5.122"/><path d="M18.42 15.61a2.1 2.1 0 0 1 2.97 2.97l-3.39 3.42h-3v-3l3.42 -3.39"/>',
    phosphor: PHOSPHOR_PATHS.eyeEdit,
  },
  eyeTimelineOnion: {
    tabler:
      '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0" /><path d="M11.669 17.994q -5.18 -.18 -8.669 -5.994q 3.6 -6 9 -6t 9 6" /><path d="M19 22.5a4.75 4.75 0 0 1 3.5 -3.5a4.75 4.75 0 0 1 -3.5 -3.5a4.75 4.75 0 0 1 -3.5 3.5a4.75 4.75 0 0 1 3.5 3.5" />',
    phosphor: PHOSPHOR_PATHS.eyeOnion,
  },
  eyeDotted: {
    tabler:
      '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12h.01"/><path d="M3 12h.01"/><path d="M5 15h.01"/><path d="M5 9h.01"/><path d="M19 15h.01"/><path d="M12 18h.01"/><path d="M12 6h.01"/><path d="M8 17h.01"/><path d="M8 7h.01"/><path d="M16 17h.01"/><path d="M16 7h.01"/><path d="M19 9h.01"/>',
    phosphor: PHOSPHOR_PATHS.eyeDotted,
  },
  lock: {
    tabler:
      '<path d="M5 13a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-6z"/><path d="M11 16a1 1 0 1 0 2 0a1 1 0 0 0 -2 0"/><path d="M8 11v-4a4 4 0 1 1 8 0v4"/>',
    phosphor: PHOSPHOR_PATHS.lock,
    tablerStroke: 2,
  },
  alphaLock: {
    tabler:
      '<path d="M4 4h4v4h-4z" fill="currentColor" stroke="none"/><path d="M12 4h4v4h-4z" fill="currentColor" stroke="none"/><path d="M8 8h4v4h-4z" fill="currentColor" stroke="none"/><path d="M16 8h4v4h-4z" fill="currentColor" stroke="none"/><path d="M4 12h4v4h-4z" fill="currentColor" stroke="none"/><path d="M12 12h4v4h-4z" fill="currentColor" stroke="none"/><path d="M8 16h4v4h-4z" fill="currentColor" stroke="none"/><path d="M16 16h4v4h-4z" fill="currentColor" stroke="none"/>',
    phosphor: PHOSPHOR_PATHS.alphaLock,
    tablerFillOnly: true,
  },
  folder: {
    tabler:
      '<path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2"/>',
    phosphor: PHOSPHOR_PATHS.folder,
  },
  folderOpen: {
    tabler:
      '<path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2"/><path d="M9.5 12l2.5 2.5l2.5 -2.5"/>',
    phosphor: PHOSPHOR_PATHS.folderOpen,
  },
  folderPlus: {
    tabler:
      '<path d="M12 19h-7a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2h4l3 3h7a2 2 0 0 1 2 2v3.5"/><path d="M16 19h6"/><path d="M19 16v6"/>',
    phosphor: PHOSPHOR_PATHS.folderPlus,
  },
  plusSquare: {
    tabler:
      '<path d="M9 12h6"/><path d="M12 9v6"/><path d="M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z"/>',
    phosphor: PHOSPHOR_PATHS.plusSquare,
  },
  trash: {
    tabler:
      '<path d="M4 7l16 0"/><path d="M10 11l0 6"/><path d="M14 11l0 6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12"/><path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"/>',
    phosphor: PHOSPHOR_PATHS.trash,
  },
  layersPanel: {
    tabler:
      '<path d="M12 4l-8 4l8 4l8 -4l-8 -4"/><path d="M4 12l8 4l8 -4"/><path d="M4 16l8 4l8 -4"/>',
    phosphor: PHOSPHOR_PATHS.layers,
  },
  maskArrow: {
    tabler: '<path d="M6 6h6a3 3 0 0 1 3 3v10l-4 -4m8 0l-4 4"/>',
    phosphor: PHOSPHOR_PATHS.mask,
  },
  maskFrame: {
    tabler: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3.5"/>',
    phosphor: PHOSPHOR_PATHS.mask,
  },
  warning: {
    tabler:
      '<path d="M12 9v4"/><path d="M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0z"/><path d="M12 16h.01"/>',
    phosphor: PHOSPHOR_PATHS.warning,
  },

  // Navigation & Playback
  chevronUp: {
    tabler: '<path d="M6 15l6 -6l6 6"/>',
    phosphor: PHOSPHOR_PATHS.chevronUp,
    tablerStroke: 1.75,
  },
  chevronDown: {
    tabler: '<path d="M6 9l6 6l6 -6"/>',
    phosphor: PHOSPHOR_PATHS.chevronDown,
    tablerStroke: 1.75,
  },
  chevronLeft: {
    tabler: '<path d="M15 6l-6 6l6 6"/>',
    phosphor: PHOSPHOR_PATHS.chevronLeft,
    tablerStroke: 2,
  },
  chevronRight: {
    tabler: '<path d="M9 6l6 6l-6 6"/>',
    phosphor: PHOSPHOR_PATHS.chevronRight,
    tablerStroke: 2,
  },
  skipStart: {
    tabler: '<path d="M20 5v14l-12 -7z"/><path d="M4 5l0 14"/>',
    phosphor: PHOSPHOR_PATHS.skipStart,
    tablerStroke: 2,
  },
  skipEnd: {
    tabler: '<path d="M4 5v14l12 -7z"/><path d="M20 5l0 14"/>',
    phosphor: PHOSPHOR_PATHS.skipEnd,
    tablerStroke: 2,
  },
  play: {
    tabler: '<path d="M7 5v14l11 -7z"/>',
    phosphor: PHOSPHOR_PATHS.play,
    tablerFillOnly: true,
  },
  playBack: {
    tabler: '<path d="M17 5v14l-11 -7z"/>',
    phosphor: PHOSPHOR_PATHS.play,
    tablerFillOnly: true,
    phosphorTransform: "translate(256, 0) scale(-1, 1)",
  },
  stop: {
    tabler: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
    phosphor: PHOSPHOR_PATHS.stop,
    tablerFillOnly: true,
  },

  // Timeline & Keyframes
  timelineFab: {
    tabler:
      '<path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M8 4l0 16"/><path d="M16 4l0 16"/><path d="M4 8l4 0"/><path d="M4 16l4 0"/><path d="M4 12l16 0"/><path d="M16 8l4 0"/><path d="M16 16l4 0"/>',
    phosphor: PHOSPHOR_PATHS.timelineFab,
    tablerStroke: 1.75,
  },
  opacityKey: {
    tabler:
      '<circle cx="12" cy="12" r="8" stroke-width="2"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor" stroke="none"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" fill-opacity="0.25" stroke="none"/>',
    phosphor: PHOSPHOR_PATHS.opacityKey,
  },
  levelsKey: {
    tabler:
      '<path d="M4 18v-5"/><path d="M9 18v-9"/><path d="M14 18v-12"/><path d="M19 18v-7"/><path d="M3 18h18"/>',
    phosphor: PHOSPHOR_PATHS.levelsKey,
    tablerStroke: 2,
  },
  hsbKey: {
    tabler:
      '<circle cx="12" cy="8" r="4"/><circle cx="8.5" cy="15" r="4"/><circle cx="15.5" cy="15" r="4"/>',
    phosphor: PHOSPHOR_PATHS.hsbKey,
    tablerStroke: 2,
  },

  // Common UI & Panels
  link: {
    tabler:
      '<path d="M9 15l6 -6"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464"/><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/>',
    phosphor: PHOSPHOR_PATHS.link,
    tablerStroke: 1.75,
  },
  unlink: {
    tabler:
      '<path d="M9 15l3 -3m2 -2l1 -1"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464"/><path d="M3 3l18 18"/><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/>',
    phosphor: PHOSPHOR_PATHS.unlink,
    tablerStroke: 1.75,
  },
  palette: {
    tabler:
      '<path d="M12 21a9 9 0 0 1 0 -18c4.97 0 9 3.582 9 8c0 1.06 -.474 2.078 -1.318 2.828c-.844 .75 -1.989 1.172 -3.182 1.172h-2.5a2 2 0 0 0 -1 3.75a1.3 1.3 0 0 1 -1 2.25"/><path d="M8.5 10.5m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M12.5 7.5m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M16.5 10.5m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/>',
    phosphor: PHOSPHOR_PATHS.palette,
  },
  historyPanel: {
    tabler: '<path d="M12 8l0 4l2 2"/><path d="M3.05 11a9 9 0 1 1 .5 4m-.5 5v-5h5"/>',
    phosphor: PHOSPHOR_PATHS.history,
  },
  refboardPanel: {
    tabler:
      '<path d="M15 8h.01" /><path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12z" /><path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5" /><path d="M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3" />',
    phosphor: PHOSPHOR_PATHS.image,
    tablerStroke: 1.75,
  },
  edit: {
    tabler:
      '<path d="M7 7h-1a2 2 0 0 0 -2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2 -2v-1" /><path d="M20.385 6.585a2.1 2.1 0 0 0 -2.97 -2.97l-8.415 8.385v3h3l8.385 -8.415z" />',
    phosphor: PHOSPHOR_PATHS.eyeEdit,
    tablerStroke: 1.75,
  },
  ruler: {
    tabler:
      '<path d="M17 3l4 4l-14 14l-4 -4l14 -14" /><path d="M16 7l-1.5 -1.5" /><path d="M13 10l-1.5 -1.5" /><path d="M10 13l-1.5 -1.5" /><path d="M7 16l-1.5 -1.5" />',
    phosphor: PHOSPHOR_PATHS.ruler,
    tablerStroke: 1.75,
  },
  save: {
    tabler:
      '<path d="M6 4h10l4 4v10a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2"/><path d="M12 14m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M14 4l0 4l-6 0l0 -4"/>',
    phosphor: PHOSPHOR_PATHS.save,
    tablerStroke: 2,
  },
  flipH: {
    tabler:
      '<path d="M7 16l-4 -4l4 -4"/><path d="M17 8l4 4l-4 4"/><path d="M3 12h18"/>',
    phosphor: PHOSPHOR_PATHS.flipH,
    tablerStroke: 1.8,
  },
  flipV: {
    tabler:
      '<path d="M8 7l4 -4l4 4"/><path d="M16 17l-4 4l-4 -4"/><path d="M12 3v18"/>',
    phosphor: PHOSPHOR_PATHS.flipV,
    tablerStroke: 1.8,
  },
  dockCollapse: {
    tabler:
      '<path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M15 4v16"/><path d="M9 10l2 2l-2 2"/>',
    phosphor: PHOSPHOR_PATHS.dockCollapse,
  },
  dockExpand: {
    tabler:
      '<path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M15 4v16"/><path d="M11 10l-2 2l2 2"/>',
    phosphor: PHOSPHOR_PATHS.dockExpand,
  },
} satisfies Record<string, IconEntry>;

export type IconId = keyof typeof ICON_DEFS;

let activeIconSet: IconSet = "tabler";

export function getActiveIconSet(): IconSet {
  return activeIconSet;
}

export function setActiveIconSet(iconSet: IconSet): void {
  activeIconSet = iconSet;
}

export function getIconPaths(
  id: IconId,
  set: IconSet = activeIconSet
): { viewBox: 24 | 256; paths: string } {
  const entry = ICON_DEFS[id] as IconEntry;
  if (set === "phosphor") {
    const inner = entry.phosphorTransform
      ? `<g transform="${entry.phosphorTransform}">${entry.phosphor}</g>`
      : entry.phosphor;
    return { viewBox: 256, paths: inner };
  }
  const inner = entry.tablerTransform
    ? `<g transform="${entry.tablerTransform}">${entry.tabler}</g>`
    : entry.tabler;
  return { viewBox: 24, paths: inner };
}

export function getIconSvg(
  id: IconId,
  options?: { size?: number; strokeWidth?: number; set?: IconSet }
): string {
  const entry = ICON_DEFS[id] as IconEntry;
  const set = options?.set ?? activeIconSet;
  const sizeAttr =
    options?.size !== undefined
      ? ` width="${options.size}" height="${options.size}"`
      : "";

  if (set === "phosphor") {
    const inner = entry.phosphorTransform
      ? `<g transform="${entry.phosphorTransform}">${entry.phosphor}</g>`
      : entry.phosphor;
    return `<svg xmlns="http://www.w3.org/2000/svg"${sizeAttr} viewBox="0 0 256 256" fill="currentColor">${inner}</svg>`;
  }

  const inner = entry.tablerTransform
    ? `<g transform="${entry.tablerTransform}">${entry.tabler}</g>`
    : entry.tabler;
  if (entry.tablerFillOnly) {
    return `<svg xmlns="http://www.w3.org/2000/svg"${sizeAttr} viewBox="0 0 24 24" fill="currentColor">${inner}</svg>`;
  }
  const sw = options?.strokeWidth ?? entry.tablerStroke;
  const swAttr = sw !== undefined ? ` stroke-width="${sw}"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg"${sizeAttr} viewBox="0 0 24 24" fill="none" stroke="currentColor"${swAttr} stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
}

/**
 * Sets an icon on an element and binds metadata so all mounted icons update
 * in batch whenever the active icon preset changes.
 */
export function setIcon(
  el: HTMLElement,
  id: IconId,
  options?: { size?: number; strokeWidth?: number }
): void {
  el.dataset.prymaIcon = id;
  if (options?.size !== undefined) {
    el.dataset.prymaIconSize = String(options.size);
  } else {
    delete el.dataset.prymaIconSize;
  }
  if (options?.strokeWidth !== undefined) {
    el.dataset.prymaIconStroke = String(options.strokeWidth);
  } else {
    delete el.dataset.prymaIconStroke;
  }
  el.innerHTML = getIconSvg(id, options);
}

/**
 * Batch-updates every mounted element bound via `setIcon` in the document.
 */
export function refreshMountedIcons(): void {
  const nodes = document.querySelectorAll<HTMLElement>("[data-pryma-icon]");
  for (const el of nodes) {
    const id = el.dataset.prymaIcon as IconId | undefined;
    if (!id || !(id in ICON_DEFS)) continue;
    const sizeRaw = el.dataset.prymaIconSize;
    const strokeRaw = el.dataset.prymaIconStroke;
    el.innerHTML = getIconSvg(id, {
      size: sizeRaw !== undefined ? Number(sizeRaw) : undefined,
      strokeWidth: strokeRaw !== undefined ? Number(strokeRaw) : undefined,
    });
  }
}
