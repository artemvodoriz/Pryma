# Changelog

All notable changes to **Pryma** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
