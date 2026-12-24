# Changelog

All notable changes to **Pryma** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
