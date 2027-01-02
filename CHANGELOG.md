# Changelog

All notable changes to **Pryma** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.7.0] - 2027-01-02

### English

#### Added
- **Layers search & filters (`Cmd/Ctrl+F`):** filter layers by type, effects, mask, and color.
- **Adaptive Outline:** palette modes, corner styles (`Round`, `Sharp`, `Smart 90°`), and directional lighting.
- **Flip View & canvas actions:** flip the view (`F` / `Shift+F`), flip or rotate the canvas, `Trim Transparent Pixels`, and quick selection flip (`Shift+H` / `Shift+V`).
- **`Custom` timeline range:** a built-in draggable and resizable range synced with `Preview` and `Onion Skin`.
- **Mode badges & `Ctrl+Tab`:** quick toggles for active `Symmetry`, `Tiled`, and `Flip View` modes, plus tab switching with `Ctrl+Tab`.

#### Changed
- **New top bar:** unified titlebar with native OS buttons, active-tab glow, and a horizontal right-panel icon strip.
- **Crop aspect lock:** lock proportions while cropping (`Esc` to revert).
- **Layers & timeline:** clearer separation between active frame and selected layers, and unified layer insertion and undo.

#### Fixed
- `Rulers & Guides` and `Draw Assist` now open above the timeline.
- Fixed notches in shape outlines and a Linux build error.

### Українською

#### Додано
- **Пошук і фільтри шарів (`Cmd/Ctrl+F`):** за типом, ефектами, маскою та кольором.
- **Адаптивний `Outline`:** вибір палітри, стилі кутів (`Round`, `Sharp`, `Smart 90°`) та напрямлене освітлення.
- **`Flip View` і дії з полотном:** віддзеркалення перегляду (`F` / `Shift+F`), фліп і поворот полотна, `Trim Transparent Pixels` та швидкий фліп виділення (`Shift+H` / `Shift+V`).
- **Діапазон `Custom` на таймлайні:** вбудований діапазон, який можна рухати й тягнути за краї; працює з `Preview` та `Onion Skin`.
- **Індикатори режимів і `Ctrl+Tab`:** швидке вимкнення `Symmetry`, `Tiled` і `Flip View`, плюс перемикання вкладок через `Ctrl+Tab`.

#### Змінено
- **Новий верх вікна:** єдина верхня панель із рідними кнопками ОС, підсвічуванням активної вкладки та горизонтальною панеллю іконок праворуч.
- **Фіксація пропорцій у `Crop`:** блокування співвідношення сторін (`Esc` — повернути).
- **Шари й таймлайн:** розділено активний кадр і ручне виділення, уніфіковано додавання й `Undo`.

#### Виправлено
- Панелі `Rulers & Guides` і `Draw Assist` тепер відкриваються поверх таймлайну.
- Виправлено засічки в обводці фігур і помилку збірки на Linux.

## [0.6.1] - 2026-12-30

### Added
- **FX Hub panel:** All layer adjustments, styles, and filters now live in a single non-blocking right-dock panel with a side effects list and drag-and-drop ordering.
- **Draw Mode popover:** Combined `Symmetry` and `Tiled` (`3×3`, `5×5`, `7×7`) into one floating popover next to `Rulers & Guides`.
- **Layer-pick glow & Viewport settings:** `Opt+Cmd+Click` layer picking highlights the selected sprite with a soft color-tinted outline and glow (toggleable in `Settings → Viewport`).

### Changed
- **Dynamic Palette redesign:** Reorganized colors into honeycomb ramps with a right-side accents group, moved the toggle beside the color HUD, and kept the palette clear of viewport panels.
- **Cleaner layer styles:** Layer styles now build independently from the base sprite silhouette, and the FX filter cache is memory-bounded.
- **Rulers & Guides:** Restored the popover name, switched temporarily to `Move` while editing guides, removed `Golden Shimmer`, and improved guide flag spacing.

### Fixed
- **Symmetry transform placement:** `Free Transform` now opens its gizmo in the symmetry sector where the selection was drawn or clicked while still transforming all mirrored copies together.
- **Stability & macOS tablet input:** Hardened the macOS tablet pressure bridge against AppKit exceptions, added recoverable error reporting, and fixed cross-platform build guards.

## [0.6.0] - 2026-12-29

### Added
- **Unified Non-Destructive Layer FX Stack (`src/core/fxOps.ts`, `src/core/fxFilters.ts`, `src/core/fxStyles.ts`, `mod-layers`):** Consolidated layer adjustments, filters, and styles into a single reorderable non-destructive stack with dedicated modals (`GradientMapModal`, `FilterModal`, `StyleModal`, `FxPopover`) and bake support (`bakeAdjustment`). Supports **Adjustments** (`Levels`, `Hue / Saturation`, `Gradient Map`), **Styles** (`Outline`, `Overlay`, `Shadow / Glow`), and **Filters** (`Gaussian Blur`, `Motion Blur`, `Add Noise`, `Posterize`, `Mosaic`).
- **PSD / PSB Import (`mod-psd-import`):** Added a comprehensive PSD/PSB importer (`ag-psd` + custom binary descriptor prescan) preserving hierarchy, blend modes, masks, timeline animation keyframes, split-animation folding (`splitAnimDetector`), clones, vector shapes, FX/styles/filters, and embedded Smart Objects (`lnk2`).
- **Media Import Module (`mod-import`) & Direct Image Open:** Added a dedicated importer for sprite sheets (with automatic grid detection), animated GIF/WebP, and image sequences, plus direct opening of static and animated images via `File → Open`.
- **Pixel Text Module (`mod-text`):** Added editable pixel text layers with bundled OFL fonts (`Fusion Pixel 10/12`, `Press Start 2P`, `Tiny5`), custom font import (`user_fonts.rs`), and optional system font enumeration.
- **Perspective Distort & Mesh Warp (`mod-transform`):** Added non-destructive perspective **Distort** and cubic Bezier **Mesh Warp** modes to `Free Transform` (`Cmd/Ctrl+T`), alongside in-layer paste transform support.
- **Crisp Resampling Mode (`src/core/crispResample.ts`):** Added a new default pixel-art-preserving resampling mode for `Free Transform` and `Smart Objects` that keeps exact palette colors, shaded tones, thin `1px` lines, exterior outlines, and isolated bright/dark `1px` details intact during live dragging and applies a deeper refinement pass on release.
- **Smart Objects (`mod-smart-object` — Embedded & Linked):** Non-destructive Smart Object layers backed by a shared `smartSources` pool serialized into an optional `SMRT` binary trailer in `.pryma` v2.
  - Supports **Embedded** `.pryma` sources (edited in a virtual nested tab with isolated internal Undo/Redo history; saving updates the parent source in one lightweight undoable step) and **Linked** external files (`.pryma`, `.png`, `.webp`, `.jpg`, `.gif`) using portable relative paths, cycle detection, cross-platform animated GIF (`gifDecoder.ts`) and WebP (`decode_webp_frames` in Rust via `image-webp`) decoding, and automatic reload on both in-app saves and external disk changes.
  - **Shared / Synergy Source Groups:** Duplicating or re-linking the same file shares a single `sourceId` with a synced badge in `Layers`, plus `Make Unique`, `Sync Selected to Source`, and `Select All Synced`.
  - **Per-Instance Sampling & Non-Destructive Free Transform (`Cmd/Ctrl+T`):** Each Smart Object instance stores its own `Crisp`, `RotSprite`, `Nearest`, `Bilinear`, or `Bicubic` sampler and affine transform; `Move (V)` updates `smart.x / y` directly, and `Unpack to Folder` reframes layers accurately (preserving and shifting `Export Crop Zones` when only moved/adjusted, and dropping them when transformed via `Free Transform`, while carrying layer effects onto the unpacked folder).
  - **Timeline Integration:** Animated Smart Objects insert as dedicated timeline tracks with `Source Range` binding to internal `Play Ranges`, `Animated | Freeze` playback mode, `1:1 | Sync FPS` timing, and non-destructive left/right clip trimming (`sourceStartFrame`) clamped to the source/range length in `Animated` mode (unlimited in `Freeze` mode).
  - **Inspector, Placement & Menus:** Added the right-dock `Smart Object` flyout inspector, `File → Place Embedded… / Place Linked…`, drag-and-drop placement, `Layers` context menu actions (`Convert to Smart Object`, `Edit Source`, `Replace Embedded…`, `Link to File…`, `Relink…`, `Embed`, `Export & Link…`, `Unpack to Folder`, `Rasterize Smart Object`), and a prompt to choose between opening linked non-`.pryma` images in the external editor or in Pryma.
- **Gallery Smart Objects Drawer:** Project cards in `Gallery` that contain Smart Objects now show a compact toggle button (icon + arrow) beside the file path row that expands a full-width centered drawer beneath the row, displaying smaller pixelated preview mini-cards (`Embedded` violet cube `#a78bfa`, `Linked` yellow cube `#facc15`) you can click to open directly without opening the parent `.pryma` tab (embedded changes write straight back to the parent file on disk when saved).
- **Free Transform Context Menu & `Restore`:** Added a right-click context menu during `Free Transform` with `Flip Horizontal` and `Flip Vertical` for all layers, plus a transform-only `Restore` action (also available in the bottom HUD) for Smart Objects that resets deformations (`scale`, `angle`, `skew`, `flip`, `anchor`, `sampler`) while preserving prior `Move (V)` placement.
- **Runtime Diagnostics & Crash Reports (`src/core/diagnostics.ts`, `src-tauri/src/diagnostics.rs`):** Added lightweight rotating runtime logging, heartbeat tracking, Rust panic backtrace crash reports (`crash-<ts>.log`), and unclean-exit detection to aid troubleshooting.

### Changed
- **Cached Off-Canvas Reveal (`mod-viewport`):** Cached `Show Off-Canvas (50%)` compositing in an offscreen canvas (`needsOffCanvasComposite`) so panning and zooming reuse a single `drawImage` blit without recompositing the layer tree every frame.
- **Smart Object Visual Distinction & Replace Flow:** Standardized the cube icon (`smartObject`) across `Layers` and `Gallery` using violet (`#a78bfa`) for `Embedded` Smart Objects and yellow (`#facc15`) for `Linked` layers (auto-renaming linked layers to the target filename with Undo/Redo support). Renamed `Replace Source...` to `Replace Embedded...` (imports directly without a popup) and added a dedicated `Link to File...` action for embedded Smart Objects.
- **Free Transform HUD & Default Sampler:** Replaced the resampling buttons with a compact dropdown (`Crisp | RotSprite | Nearest | Bilinear | Bicubic`) and standardized **`Crisp`** as the default resampling mode across both regular Free Transform and Smart Objects.
- **Unified In-DOM Select Dropdowns (`createSelectDropdown`):** Replaced all remaining native `<select>` elements across `TransformModule`, `SmartObjectPanelController`, `LayersModule`, `ExportModule`, and `SettingsModal` with a shared Pryma dropdown component using Tabler `chevronDown` icons for consistent dark styling across macOS, Windows, and Linux.
- **Shared Core Resampling (`src/core/resample.ts`):** Moved `RotSprite` / `Bicubic` resampling from `mod-transform` into `src/core/`, added premultiplied-alpha `Bilinear` sampling, and added `resampleSmartBuffer` with off-canvas `overscan` support.
- **Funding & Documentation:** Enabled Buy Me a Coffee funding in `.github/FUNDING.yml` and updated `README.md` to cover all current built-in modules (`mod-smart-object`, `mod-text`, `mod-import`, `mod-psd-import`, `mod-preview`, and `mod-debug`).
- **Debug Module Default:** Kept `mod-debug` enabled by default (`defaultEnabled: true`) during active development.

### Removed
- **Legacy `.pryma` v1 & Web Fallbacks:** Removed `.pryma` v1 (`gzip` + JSON) decoding and `migrateLegacyFx` compatibility shims (only binary `PRYM` v2 is supported during active development), removed browser-only file and WebP export fallbacks, removed unused pass-through wrappers (`smart-object/gifDecoder.ts`, `tools/toolIcons.ts`, `transform/rotSprite.ts`), and cleaned up 8 unused CSS classes from `src/styles/main.css`.

### Fixed
- **Store, Clipboard, Timeline & Tools Reliability:** Added pending fixes across `DocumentStore`, `clipboard`, `TimelineModule`, `ToolsModule`, `LayersModule`, `historySerializer`, `recoveryStore`, `draftStore`, and `tablet_pressure.rs`, and restored the `Layers` context menu.
- **Dropdown Interaction & Layering (`macOS WKWebView` / Modals):** Eliminated the swallowed first canvas click/drag after switching transform resampling modes by moving away from native `<select>` menus, raised dropdown menu stacking above blocking modals (`Settings`), and removed inner scrollbars so long menus such as `Blend Mode` display at full height clamped within the window.
- **Viewport Live Refresh on Layer Updates:** Marked the main canvas compositor dirty on `layer:updated` so Smart Object reloads, replacements, and inspector changes appear immediately inside the canvas without needing to nudge the layer.
- **Gallery Isolation for Embedded Smart Objects:** Prevented virtual nested and standalone Smart Object tabs from creating Gallery cards or IndexedDB drafts.
- **Smart Object 1:1 Resampling & Canvas Crop Alignment:** Bypassed `Scale2x`/sub-pixel voting on unrotated `1:1` ortho frames (preventing odd-dimension distortion after resizing an embedded Smart Object), included source dimensions in `SmartObjectRenderCache` keys, and shifted Smart Object anchors when cropping the parent canvas.

## [0.5.0] - 2026-12-27

### Added
- **Magic Wand Tool (`W`):** Color-based selection tool with `Replace`, `Add` (`Shift`), and `Subtract` (`Alt`) modes, adjustable `Tolerance` (`0–255`), `Contiguous` toggle (with temporary `Cmd/Ctrl` inversion), transparency selection, full support for `Symmetry`, `Tiled Mode`, and `Draw Off-Canvas`, and multi-layer selection using independent per-layer masks across move, transform, delete, copy, crop, and drawing operations.
- **Golden Ratio Composition Guides (`Viewport → Golden`):** Non-destructive composition overlay saved per document (`.pryma`) with five modes: **Golden Spiral**, **Subdivisions**, **Phi Grid**, **Golden Triangles**, and **Rule of Thirds**. Spiral and Subdivisions preserve exact `1 : φ` proportions with true circular quarter-arcs and focus points, while Phi Grid, Triangles (with `90°` perpendiculars), and Thirds adapt accurately to any rectangle. Includes `Fit to Canvas`, orientation/flip controls (`90°`, `Flip H`, `Flip V`), optional `Gold Shimmer` sweep, and **`Edit Frame on Canvas`** mode with arrow nudging (`1px`, or `10px` with `Shift`), `Shift` axis locking (`Cmd/Ctrl+Shift` for `45°`), and isolated local Undo/Redo.
- **Tiled / Seamless Mode (`Viewport → Tiled`):** Real-time tiled canvas preview (`Off`, `X`, `Y`, `X + Y`) with adjustable surrounding tile opacity and optional center-tile border. Seamless wrapping works across drawing brushes, `Bucket Fill` / `Replace`, selections, eyedropper, `Symmetry`, cyclic `Move`, and `Free Transform`.
- **Floating Preview Window (`Cmd/Ctrl + Shift + P`):** Resizable floating preview with `Static` and independent `Anim` playback (following the active timeline `Play Range` or a custom selection), smooth scroll zoom (`25%–3200%`), exact pixel-step `− / +` and `Fit` controls, canvas panning/recentering, and background/border options in its context menu.
- **Selection Context Menu & Quick-Action Bar:** Right-click menu and bottom action bar for `Marquee`, `Lasso`, and `Magic Wand` with `Deselect`, `Invert Selection`, `Copy`, `Paste` into selection (from internal or system clipboard), `Free Transform`, `Copy to Layer`, `Crop to Layer`, and `Delete`.
- **Automated itch.io Publishing:** Added GitHub Actions publishing to itch.io via `butler` alongside GitHub Releases.

### Changed
- **Airbrush Pen Pressure:** Changed Airbrush stylus dynamics to scale **opacity** instead of brush size, keeping the selected size fixed while modulating opacity with pressure.
- **Export Crop Zones:** Added edge resizing in Fixed mode, exact anchor alignment, live numeric input preview, and raised the maximum export scale factor to `100×`.
- **Branding & Gallery:** Updated platform app icons, added the Pryma logo to Gallery, pinned `+ New Canvas` as the first Gallery card, and updated the Airbrush tool icon (attributed in `THIRD_PARTY_NOTICES.md`).

### Fixed
- **Crop Anchors & Symmetry:** Preserved exact anchor symmetry during live width/height edits in `Crop` and shifted symmetry axes together with the canvas when committing a crop.

## [0.4.0] - 2026-12-25

### Added
- **Dynamic Fractal Palette (`mod-dynamic-palette`):** New standalone optional module that scans the active layer or visible composite after each stroke and floats an interactive, transparent OKLab/OKLCH fractal palette directly inside the viewport. Features flat color discs (no sheen) sized by pixel frequency (`8..20px`), clean straight gradient links (`1.5px`), click-through empty space, stroke-time dimming, `LMB` Primary / `RMB` Secondary (or delete draft), `+` on any link to insert a perceptual OKLCH midpoint bridge (`virtual` dashed ring promoting automatically to `used` once painted), draggable cluster pill & pinnable nodes, `Comp | Layer` scope toggle, automatic OKLab clustering above 64 unique colors, and a bottom-left toggle button beside the timeline FAB.
- **Left-Handed Working Mode (`core/`, workspace panels, `mod-rulers`, `mod-tools`):** Added `Working Hand` (`Right-handed` / `Left-handed`, persisted in `pryma:handedness` and `pryma-settings.json`) in `Settings -> General`. Mirrors the entire workspace layout: right dock/icon rail/pinned `Layers`/flyouts/resize handles move to the left; floating tools dock and options pill move to the top-left; `Color HUD` and `ColorPickerModal` mirror to the bottom-left; vertical ruler and corner unit indicator move to the right edge with mirrored ticks/markers/drag-delete zone so `Color HUD` never overlaps the ruler; `Rulers & Guides`, `Timeline`, and `Dynamic Palette` FABs shift cleanly around the right ruler; directional toolbar icons (`is-mirrorable`) and canvas cursors (`mirrorable: true`) flip horizontally; and eyedropper loupe, guide coordinate badges, and layer/refboard drag ghosts flip away from the working hand.
- **Gallery Symmetrical Footer, Tips Widget & Corner Art (`mod-gallery`, `mod-updater`):** Added a fixed-height (`112px`) symmetrical footer in **Gallery** featuring a local Ko-fi support card on the left and the shared `hub.ui.gallerySystemSlot` on the right (`GalleryTipsWidget` showing 52 categorized tips with navigation controls when no update is available, swapped seamlessly for `GalleryUpdateToast` when an update is ready), plus two subtle corner WebP ornaments (`gallery-bg.webp`, `gallery-bg-top-right.webp`).

### Changed
- **Shared Core Color Math (`src/core/colorMath.ts`):** Moved `colorMath.ts` from `src/modules/color/` into `src/core/` and added `rgbToOklab`, `oklabToRgb`, `oklabDistance`, `shortestHueDelta`, and `interpolateOklch` helpers so `mod-color` and `mod-dynamic-palette` share one implementation with zero cross-module imports.
- **Rust Release Profile (`src-tauri/Cargo.toml`):** Added `[profile.release]` optimizations (`opt-level = 3`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, `strip = true`) to shrink release binaries and speed up native encoders.

### Fixed
- **Static Full-Canvas Export (`src/core/exportRenderer.ts`):** Export a single frame instead of duplicating frames when exporting a static full-canvas document.

## [0.3.0] - 2026-12-24

### Added
- **Hybrid Timeline Bezier Editor (`mod-timeline`):** Redesigned `BezierPopover` with a single unified canvas (`312px`) and side controls for both **Node mode** (right-click / `Shift+Click` on a keyframe glyph — split keyframe in the center with `In` on the left, `Out` on the right, and ghost neighbor handles) and **Segment mode** (right-click / `Shift+Click` on the line between keyframes — half-glyphs on the edges with `Lin`, `Ease`, `Out`, `In`, `Over`, and `Hold` presets). Added default-locked angle-preserving rotation in Node mode (no lock in Segment mode), `Shift` angle snapping to horizontal (`0°`), the exact `Linear` diagonal (`atan2(h, w)`), or vertical (`90°`), symmetric vertical handle range (`[-1.5, 1.5]`) in Node mode, outgoing-only `Hold` enforcement (legacy incoming `hold` falls back to `linear`), and isolated local Undo/Redo (`Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z` / `Cmd/Ctrl+Y`, and macOS menu actions) while the popover is open.
- **Split Shape Keyframe Glyphs (`mod-timeline`):** Keyframe nodes now render as larger single-color `16×16` SVG glyphs matching each side's interpolation method — half-diamond (`linear`), half-circle (`bezier`), and half-square on the right (`hold`).

### Changed
- **Trackpad & Mouse Wheel Navigation (`mod-viewport`, macOS native bridge):** Trackpad two-finger swipes now pan the canvas in both axes and pinch gestures (`ctrlKey`) perform smooth exponential zoom anchored to the cursor, while notched mouse wheel scrolling continues to zoom in crisp steps (and middle-click drag continues to pan). On macOS, scroll device detection uses `NSEvent.hasPreciseScrollingDeltas()` via the existing AppKit monitor (`window.__prymaScroll`); other platforms fall back to a `WheelEvent` heuristic.
- **Release Workflow:** Restored `includeUpdaterJson: true` in `.github/workflows/release.yml` to match the active `tauri-apps/tauri-action@v0` inputs without warnings.

### Fixed
- **Timeline Playback Hover Flicker & Live Bezier Updates (`mod-timeline`):** Added a lightweight `renderPlayheadOnly()` path during playback so timeline DOM nodes are not rebuilt on every tick (eliminating white hover flashing on long cels), synced `row.track` immediately on Bezier edits for instant glyph updates, and replaced nested CSS filters with clean SVG strokes to prevent hovered nodes from disappearing in `WKWebView`.
- **Animated `fx` Badge in `Layers` (`mod-layers`):** The `fx` indicator now also appears when a layer or folder has any non-default animated `Levels` or `Hue / Saturation` keyframes on the timeline, regardless of the current frame.
- **Shapes, Timeline & Crop Bounds (`mod-tools`, `mod-viewport`, `mod-crop-zones`):** Synced vector shapes with timeline playback/transforms and fixed export crop zone bounds handling.

## [0.2.0] - 2026-12-24

### Added
- **Pen Pressure Sizing (`mod-tools`, `mod-viewport`, macOS native bridge):** Optional per-tool `Pressure` toggle for `Pencil (B)`, `Eraser (E)`, and `Airbrush (A)` (in both the tool options bar and brush right-click menu), parity-preserving dynamic brush scaling (`odd` / `even`), live canvas cursor preview without mutating the `Size` field, `pryma-settings.json` backup support, and a native macOS AppKit `NSEvent` tablet pressure bridge (`src-tauri/src/tablet_pressure.rs`) for `WKWebView`.
- **Lossless WebP & JPG Export (`mod-export`):** Added native Rust lossless `WebP` encoding (`src-tauri/src/webp_encoder.rs` using `image-webp`) and `JPG` export alongside `GIF`, `PNG Sprite Sheet`, and `PNG Frames`, with Layers-style crop zone selection.
- **Crop Zones Copy/Paste & Drag Transfer (`mod-crop-zones`, `mod-layers`):** Added copy/paste support for export crop zones, drag-and-drop transfer between nodes (`Alt/Option + drag` to copy), and drag-to-trash deletion in the `Layers` footer.

### Changed
- **Layers Dock UX (`RightDockManager`):** The `Layers` panel now always opens pinned to the right edge (never as a flyout) and can be toggled on/off by clicking its icon. Its button always remains visible in the icon rail — at the top when collapsed and at the far right when open — keeping the toggle anchored in the top-right corner.
- **Full-Height Flyout Panels:** Right-dock flyout popovers now expand over the timeline dock to maximize vertical space and reduce unnecessary scrolling.
- **Timeline Empty Hint:** Updated the empty timeline hint from `Animate Folder` to `Add to Timeline`.
- **Licensing & Docs:** Added `LICENSE-EXCEPTION` (GPL-3.0-only Pryma Plugin Exception allowing external plugins under any license), updated sponsorship/tip wording across repository docs, and updated CI release workflows (`uploadUpdaterJson`, `macos-15`).

## [0.1.0] - 2026-12-24

Initial public open-source release under **GNU GPL v3.0 (`GPL-3.0-only`)**.

### Added
- **Core Hub-and-Spoke Architecture (`src/core/`):** Decoupled `EventBus`, `DocumentStore`, `CommandManager` (unified `dirtyRect` Undo/Redo), `HotkeysRegistry`, and `ModuleRegistry` configured via `pryma.modules.json`.
- **Drawing & Vector Tools (`mod-tools`):** Pencil (`B`, Pixel-Perfect, `Shift`-lines, `Shift+Cmd/Ctrl` integer-step lines, temporary `Cmd/Ctrl` Alpha Lock), Eraser (`E`), Airbrush (`A`, 4 shapes, softness, build-up toggle, temporary `Cmd/Ctrl` Alpha Lock), Paint Bucket (`G`, `Fill | Replace` modes with live preview), Eyedropper (`I` / `Alt`, `Composite` / `Raw Layer`), Marquee (`M`), Lasso & Polygonal Lasso (`L`), Move (`V`), Shapes (`U`), and Pen (`P`) with non-destructive Bezier/boolean vector layers.
- **Layer Stack & Effects (`mod-layers`):** Unlimited nested folders, blend modes, clipping/erase/alpha masks, non-destructive `Levels` (`Cmd/Ctrl+L`) and `HSB` (`Cmd/Ctrl+U`), Alpha Lock, Layer Lock, solo visibility, and 14-color tagging.
- **Animation Timeline (`mod-timeline`):** Single-line animated folder tracks, cel cloning, duration handles, play ranges, variable playback speed (`-5x .. +5x`), reverse play, `Transform (T)` and `Opacity (O)` keyframes with cubic Bezier easing, and per-track Onion Skin.
- **Transform, Crop & Symmetry:** Non-destructive `Free Transform` (`Cmd/Ctrl+T`) with `RotSprite`, `Nearest`, and `Bicubic` resampling; non-destructive `Crop` (`C`) with `layer.overscan`; multi-source mirror and rotational `Symmetry` (`S`).
- **Color, Rulers, Reference Board & Gallery:** Floating Color HUD with `RGB / HSL / OKLCH` modal picker and 10-color `.pryma` MRU swatches; pixel rulers, angled guides, and Grid Guideline; floating Reference Board (`mod-refboard`); pinned Gallery tab with crash-recovery snapshots.
- **Export (`mod-export`, `mod-crop-zones`):** Named export crop zones, animated `GIF` (transparency or custom background color), `PNG Sprite Sheet` (`Auto` / `Custom` grid), and `PNG Frames` sequences.
- **Built-in Updater (`mod-updater`):** Core module checking signed GitHub Releases (`latest.json`) with an extensible `hub.registerUpdateProvider(...)` API for future per-module updates, a non-blocking bottom-right Gallery notification (`Skip` / `Install`), and a safe Markdown changelog modal.
- **Settings, About & Licensing:** `Settings` modal (`General`, `Animation`, `Hotkeys`, `Modules`, `About`), `pryma-settings.json` backup/migration, `mod-debug` disabled by default, `THIRD_PARTY_NOTICES.md` (including Tabler Icons MIT attribution), and full `GPL-3.0-only` licensing metadata.
- **Binary `.pryma` v2 Format & Tauri v2 Shell:** Deduplicated pixel blobs with `trimBox` + `Sub` filter + `deflate`, direct raw binary IPC, and cross-platform builds for macOS (`arm64` / `x64`), Windows (`x64`), and Linux (`x64`).
