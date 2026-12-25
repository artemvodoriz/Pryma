export type TipCategory = "Timeline" | "Tools" | "Panels" | "Settings";

export interface GalleryTip {
  category: TipCategory;
  title: string;
  body: string;
}

/**
 * Curated Pryma tips shown in the right-hand Gallery footer block whenever no
 * updates are available. Ordered with unique Pryma features first per category.
 */
export const GALLERY_TIPS: readonly GalleryTip[] = [
  // Timeline (1-13)
  {
    category: "Timeline",
    title: "Single-Line Animated Folders",
    body: "All cels and clones inside an animated folder sit on one compact timeline row with no staircases.",
  },
  {
    category: "Timeline",
    title: "Independent Track Layers",
    body: "Set any layer's role to Track for parallel backgrounds or overlays on its own single-row lane at its exact Z-depth.",
  },
  {
    category: "Timeline",
    title: "Clone Cels",
    body: "Clones share pixels with their original layer while keeping independent timing, selection, and order in Layers.",
  },
  {
    category: "Timeline",
    title: "Hybrid Bezier Curves",
    body: "Right-click or Shift+Click a keyframe diamond for node mode (AE style), or a connecting line for segment mode (Spine/Figma presets).",
  },
  {
    category: "Timeline",
    title: "Angle Lock & Shift Snap",
    body: "In node mode, the lock preserves a broken angle while rotating both handles. Hold Shift to snap to 0°, Linear, or 90°.",
  },
  {
    category: "Timeline",
    title: "Isolated Curve History",
    body: "While the Bezier popover is open, Cmd/Ctrl+Z operates locally and commits a single global Undo step when closed.",
  },
  {
    category: "Timeline",
    title: "Per-Track Onion Skin",
    body: "Right-click a track's eye icon to toggle Onion Skin for that track alone; the eye switches to a star icon.",
  },
  {
    category: "Timeline",
    title: "Looping Play Ranges",
    body: "Drag across the empty strip above the ruler to create a range—frame stepping (, / .) and Onion Skin loop inside it.",
  },
  {
    category: "Timeline",
    title: "Non-Destructive Movement Keys",
    body: "Once a track has at least one Movement (M) keyframe, Move (V) writes offsets into the keyframe instead of shifting pixels.",
  },
  {
    category: "Timeline",
    title: "Unified Opacity Control",
    body: "For folders and Track layers, Opacity in Layers and the O channel in Timeline stay synced with no double multiplication.",
  },
  {
    category: "Timeline",
    title: "Three Cel Selection Colors",
    body: "Blue is draw-active under the playhead, white is selected off-frame, and bright cyan is both selected and editable right now.",
  },
  {
    category: "Timeline",
    title: "Linear Multi-Selection",
    body: "Shift+Click in the timeline selects a contiguous range top-to-bottom and left-to-right matching the Layers panel order.",
  },
  {
    category: "Timeline",
    title: "Playback & Frame Navigation",
    body: "Tap Space to play/stop and hold Space to pan. Use , and . to step backward and forward one frame.",
  },

  // Tools (14-30)
  {
    category: "Tools",
    title: "Spring-Loaded Tools",
    body: "Tap a tool hotkey to switch permanently, or hold (> 250 ms or with a canvas action) to switch temporarily until release.",
  },
  {
    category: "Tools",
    title: "Non-Destructive Off-Canvas",
    body: "Paste, Move (V), and Free Transform (Cmd/Ctrl+T) always preserve pixels outside the canvas in overscan—nothing gets clipped.",
  },
  {
    category: "Tools",
    title: "Tracing Paper Multi-Layer Drawing",
    body: "Pencil (B), Eraser (E), Airbrush (A), and Bucket (G) draw across all selected layers active under the playhead (never folders).",
  },
  {
    category: "Tools",
    title: "One-Stroke Alpha Lock",
    body: "Hold Cmd/Ctrl (without Shift or Alt) while painting with Pencil (B) or Airbrush (A) to lock alpha for that stroke only.",
  },
  {
    category: "Tools",
    title: "Parity-Safe Pressure Size",
    body: "Toggle Pressure on Pencil, Eraser, or Airbrush: even sizes step evenly and odd sizes step oddly so stamps never shift by 0.5px.",
  },
  {
    category: "Tools",
    title: "Replace Color Mode",
    body: "Switch Bucket (G) from Fill to Replace to swap exact RGB matches across the layer with live preview while preserving alpha.",
  },
  {
    category: "Tools",
    title: "Symmetrical Free Transform",
    body: "With Symmetry active, Cmd/Ctrl+T transforms each sector's own pixels in mirror rather than copying the first sector over others.",
  },
  {
    category: "Tools",
    title: "Transform History & Sampling",
    body: "Free Transform (Cmd/Ctrl+T) keeps its own local Undo/Redo stack and supports RotSprite, Nearest, and Bicubic sampling.",
  },
  {
    category: "Tools",
    title: "Global Layer Pick",
    body: "Hold Opt/Alt + Cmd/Ctrl and click the canvas from any tool to select the topmost visible opaque layer under the cursor.",
  },
  {
    category: "Tools",
    title: "Dual-Mode Eyedropper",
    body: "While drawing, hold Opt/Alt to sample Composite color (with effects & references), or Shift + Opt/Alt for Raw Layer pixels.",
  },
  {
    category: "Tools",
    title: "Exact Diagonal Grid Guidelines",
    body: "In 1:1, 2:1, and 3:1 modes, tile width auto-snaps to multiples of 2, 4, or 6 so every intersection hits an exact pixel corner.",
  },
  {
    category: "Tools",
    title: "Quick Guide Deletion",
    body: "Drag any guide—including angled ones—by its line or flag onto the top or left ruler to remove it.",
  },
  {
    category: "Tools",
    title: "Non-Destructive Vector Shapes",
    body: "Shapes (U) and Pen (P) use a boolean stack with permanent Pixel-Snap to pixel centers so contours stay crisp with zero blur.",
  },
  {
    category: "Tools",
    title: "Pen Segment Drag & Delete",
    body: "Drag a line segment in Pen (P) to move both endpoints without warping it, or Alt+Click a node or segment to delete it.",
  },
  {
    category: "Tools",
    title: "Instant Bucket Mode Invert",
    body: "Hold Cmd/Ctrl while clicking with Bucket (G) to invert Contiguous ↔ All matching pixels on the fly.",
  },
  {
    category: "Tools",
    title: "Selection Modifiers (M / L)",
    body: "Hold Cmd/Ctrl with Lasso (L) to flip between freehand and polygonal modes. Shift adds, Alt subtracts, Cmd/Ctrl+D deselects.",
  },
  {
    category: "Tools",
    title: "Quick Zoom & Color Keys",
    body: "Hold Z and type digits (e.g. 200 → 200%) for exact zoom. Use [ / ] for brush size, X to swap colors, and D to reset to B/W.",
  },

  // Panels (31-45)
  {
    category: "Panels",
    title: "Dynamic Export Crop Zones",
    body: "Crop Zones attach directly to layers or folders (no helper layers) and Auto mode tracks content across all frames plus overscan.",
  },
  {
    category: "Panels",
    title: "Multiple-of-4 Sizing",
    body: "Crop Zones snap width and height up to multiples of 4 by default—ideal for Unity sprites and textures without clipping.",
  },
  {
    category: "Panels",
    title: "Drag Crop Zones in Layers",
    body: "Drag a Crop Zone badge onto another layer or folder to move it (Alt/Option copies), or drop it on the footer trash icon to delete.",
  },
  {
    category: "Panels",
    title: "Multi-Format Isolated Export",
    body: "Export each Crop Zone isolated as GIF, lossless animated WebP, Sprite Sheet, or JPG, plus optional PNG Frames in a subfolder.",
  },
  {
    category: "Panels",
    title: "Smart Sprite Sheet Grid",
    body: "Auto mode picks the Cols × Rows grid closest to a true pixel square based on frame dimensions and spacing.",
  },
  {
    category: "Panels",
    title: "Independent Symmetry (S)",
    body: "Ten exact integer Mirror and Rotate presets—separate from guides—with Cross-Segment and Segment-Clipped modes.",
  },
  {
    category: "Panels",
    title: "Optimized RefBoard",
    body: "Pasted references auto-resize to 1000px WebP, and the Composite eyedropper samples straight from them even off-canvas.",
  },
  {
    category: "Panels",
    title: "System Clipboard Paste",
    body: "Cmd/Ctrl+V after copying in Photoshop or a browser pastes centered with full overscan and launches Free Transform.",
  },
  {
    category: "Panels",
    title: "Blend Mode & Mask Controls",
    body: "Two dropdowns above Layers control blend mode (including Pass Through for folders) and mask mode (Clipping, Erase, Reveal).",
  },
  {
    category: "Panels",
    title: "Non-Destructive Levels & HSB",
    body: "Levels (Cmd/Ctrl+L) and HSB (Cmd/Ctrl+U) apply to layers and folders, animate via L/H sub-tracks, and include Bake.",
  },
  {
    category: "Panels",
    title: "Reopen Last Adjustments",
    body: "Press Opt/Alt + Cmd/Ctrl + L (or U) to reopen Levels or HSB preloaded with your last applied settings.",
  },
  {
    category: "Panels",
    title: "Layer Eye Shortcuts",
    body: "Alt+Click a layer's eye to Solo it temporarily, or Cmd/Ctrl+Click the eye to select all opaque pixels in that node.",
  },
  {
    category: "Panels",
    title: "Fast Layer Structuring",
    body: "Opt/Alt+drag duplicates a layer or folder directly into place. Cmd/Ctrl+G groups selected nodes and Cmd/Ctrl+E merges them.",
  },
  {
    category: "Panels",
    title: "Docked ColorPickerModal",
    body: "Opens beside the color HUD with 10 recent document colors saved in .pryma, OKLCH/HSL/RGB sliders, and local Undo.",
  },
  {
    category: "Panels",
    title: "Clean Previews & Crash Recovery",
    body: "Saved .pryma thumbnails in Gallery only update on save, while unsaved edits are protected by automatic Recovery snapshots.",
  },

  // Settings (46-52)
  {
    category: "Settings",
    title: "Portable Settings Backup",
    body: "Use Settings → General → Settings Backup & Migration to export and import all preferences via pryma-settings.json.",
  },
  {
    category: "Settings",
    title: "Global UI Color Schemes",
    body: "Switch between Pastel, Vivid, and Acid in Settings → General → Color Scheme to recolor tabs, layers, ranges, and guides instantly.",
  },
  {
    category: "Settings",
    title: "Working Hand Mode",
    body: "Toggle Right-handed / Left-handed in Settings → General to flip the eyedropper loupe, guide badge, and copy-drag pill sides.",
  },
  {
    category: "Settings",
    title: "Onion Skin Preferences",
    body: "Configure Onion Skin length (1 / 2 / 3 frames) and color pair (Red/Blue, Green/Orange, Yellow/Purple) in Settings → Animation.",
  },
  {
    category: "Settings",
    title: "Modular Architecture",
    body: "Enable or disable optional modules (such as mod-debug) in Settings → Modules; core and module updates check silently.",
  },
  {
    category: "Settings",
    title: "Compact .pryma v2 Format",
    body: "Project files deduplicate identical pixel blobs and compress with trimBox + Sub + deflate, keeping saved history small.",
  },
  {
    category: "Settings",
    title: "Smart Mouse & Trackpad Scroll",
    body: "Two-finger trackpad swipes pan and pinches zoom, while standard mouse wheel scrolls zoom the canvas directly.",
  },
];

/**
 * Returns a Fisher-Yates shuffled index order for iterating without repeats.
 */
export function createShuffledOrder(length: number): number[] {
  const order = Array.from({ length }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = order[i];
    order[i] = order[j];
    order[j] = tmp;
  }
  return order;
}
