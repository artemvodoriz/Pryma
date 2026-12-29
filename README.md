# Pryma

A fast, lightweight, modular **pixel-art and frame-by-frame animation editor** built with TypeScript, Vite, and Tauri.

Pryma combines a crisp software pixel pipeline with a compact single-line animation timeline, nested folders, blend/masking effects, non-destructive transform/opacity keyframes, vector shapes, symmetry, sprite/GIF export, and a clean **Hub-and-Spoke** architecture designed for community-built modules.

---

## Key Features

- **Pixel-Crisp Drawing & Vector Tools:** Pencil (`B`, Pixel-Perfect, angle snapping, integer-step lines, temporary `Cmd/Ctrl` Alpha Lock), Eraser (`E`), Airbrush (`A`, 4 shapes, softness, build-up toggle), Paint Bucket (`G`, `Fill | Replace` modes with live preview), Eyedropper (`I` / `Alt`, `Composite` / `Raw Layer`), Move (`V`), Marquee (`M`), Lasso & Polygonal Lasso (`L`), Shapes (`U`), Pen (`P`), Crop (`C`), Symmetry (`S`), Zoom (`Z`), and Hand panning (`Space`).
- **Deep Layer Hierarchy:** Unlimited nested folders and layers, blend modes, clipping/erase/alpha masks, non-destructive `Levels` & `HSB`, Alpha Lock & Layer Lock, non-destructive overscan, multi-selection, OS clipboard image paste (`Cmd/Ctrl+V`), and global canvas layer picking (`Opt+Cmd+Click`).
- **Animator's Timeline:** Compact single-line tracks for animated folders, independent tracks, cel cloning (`Clone Cel`), duration handles, play ranges, variable playback speed (`-5x .. +5x`), reverse play, per-track Onion Skin, and non-destructive `Transform (T)` & `Opacity (O)` keyframes with cubic Bezier easing.
- **Color, Dynamic Palette, Export & Workspace:** Floating Color HUD with adaptive 2D picker (`RGB`, `HSL`, `OKLCH`) and 10-color `.pryma` MRU history, live **Dynamic Fractal Palette** (`mod-dynamic-palette`) floating directly in the viewport with automatic OKLCH ramp linking and `+` midpoint bridges, named `Crop Zones`, animated `GIF` / lossless `WebP` / `PNG Sprite Sheet` / `JPG` / `PNG Frames` export, floating Reference Board (`mod-refboard`), pixel rulers & angled/grid guides (`mod-rulers`), symmetrical **Gallery** footer with tips & support cards, and `Pastel` / `Vivid` / `Acid` UI color schemes.
- **Built-in Signed Updater:** Checks signed GitHub Releases (`latest.json`) silently in the background, shows a non-blocking notification in the bottom-right corner of **Gallery** (`Skip` / `Install`), and displays release notes before installing. Designed with an extensible `hub.registerUpdateProvider(...)` API for future independent module updates.
- **Persistent History & `.pryma` v2 Format:** Unified Undo/Redo (`Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`) backed by `dirtyRect` pixel diffs, deduplicated binary `.pryma` v2 format, multi-tab workspace with Gallery & crash recovery, and exportable/importable settings (`pryma-settings.json`).

---

## Architecture & Built-in Modules

Every editor feature is isolated inside `src/modules/` and communicates only through `PrymaHub` (`src/core/`):

| Module ID | Location | Responsibility |
| --- | --- | --- |
| `mod-viewport` | `src/modules/viewport/` | Software canvas compositor, zoom, pan, custom cursors, overscan view |
| `mod-tools` | `src/modules/tools/` | Drawing, erasing, airbrush, bucket (`Fill \| Replace`), shapes, pen, selection, move |
| `mod-layers` | `src/modules/layers/` | Layer/folder tree, masks, effects, locks, blend modes, clipboard |
| `mod-timeline` | `src/modules/timeline/` | Single-line cels, clones, play ranges, playback, onion skin, `T`/`O` keyframes |
| `mod-color` | `src/modules/color/` | Floating Color HUD, adaptive RGB/HSL/OKLCH picker, MRU swatches |
| `mod-dynamic-palette` | `src/modules/dynamic-palette/` | Live viewport fractal palette with auto OKLCH ramps and midpoint bridges |
| `mod-transform` | `src/modules/transform/` | Free transform, rotation, skew, perspective Distort, Mesh Warp, resampling (`Crisp`/`RotSprite`/`Nearest`/`Bicubic`) |
| `mod-smart-object` | `src/modules/smart-object/` | Embedded & linked Smart Objects (`.pryma`, PNG, WebP, JPG, GIF) with standalone editing |
| `mod-text` | `src/modules/text/` | Pixel text layers with bundled OFL fonts, custom font import, and optional system fonts |
| `mod-crop` | `src/modules/crop/` | Non-destructive canvas crop & dimension controls |
| `mod-crop-zones` | `src/modules/crop-zones/` | Named export crop zones attached to layers and folders |
| `mod-symmetry` | `src/modules/symmetry/` | Multi-source mirror and rotational symmetry |
| `mod-export` | `src/modules/export/` | Animated GIF, lossless WebP, PNG sprite sheets, JPG, and frame sequence export |
| `mod-import` | `src/modules/import/` | Sprite sheet, GIF/WebP, and image sequence importer |
| `mod-psd-import` | `src/modules/psd-import/` | PSD/PSB importer with timeline, split-anim folding, clones, shapes, FX, and Smart Objects |
| `mod-preview` | `src/modules/preview/` | Floating integer-scaled static and animated artwork preview window |
| `mod-rulers` | `src/modules/rulers/` | Pixel rulers, angled guidelines, and grid guideline overlay |
| `mod-refboard` | `src/modules/refboard/` | Floating reference images with opacity, skew, and transform |
| `mod-history` | `src/modules/history/` | Undo/Redo history stack panel |
| `mod-file` | `src/modules/file/` | `.pryma` file save/load, native dialogs, multi-tab menu actions |
| `mod-gallery` | `src/modules/gallery/` | Pinned project gallery tab, drafts, crash recovery, Smart Objects drawer, tips widget, and footer |
| `mod-updater` | `src/modules/updater/` | Signed GitHub Releases updater with Gallery toast, changelog modal, and provider API |
| `mod-debug` | `src/modules/debug/` | Diagnostic EventBus/input log panel (enabled by default during active development) |

Want to build your own module for Pryma? Read the **[Module SDK Guide](docs/MODULES.md)**.

---

## Downloads & Updates

Pre-built binaries for **macOS (Apple Silicon & Intel)**, **Windows (x64)**, and **Linux (x64)** are published on [GitHub Releases](https://github.com/artemvodoriz/Pryma/releases).

> **Note on unsigned early builds:** Pryma does not yet use paid Apple Developer ID / Windows Authenticode certificates.
> - **macOS:** On first launch, if Gatekeeper warns that the app cannot be verified, go to **System Settings -> Privacy & Security -> Open Anyway** (or run `xattr -cr /Applications/Pryma.app`).
> - **Windows:** If SmartScreen displays a warning, click **More info -> Run anyway**.
>
> All in-app updates downloaded via `mod-updater` are still cryptographically verified against Pryma's public Ed25519 signing key (`src-tauri/tauri.conf.json`).

---

## Getting Started (Development)

### Prerequisites

- **Node.js** 20+ and **npm**
- **Rust toolchain** (required only for building/running the Tauri desktop app — see [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/))

### Install & Run

```bash
# Install JavaScript dependencies
npm install

# Run frontend typecheck
npm run typecheck

# Start Vite frontend dev server (browser preview)
npm run dev

# Or launch the full Tauri desktop application
npm run tauri dev
```

### Production Build

```bash
npm run build
npm run tauri build
```

---

## License & Third-Party Notices

Copyright © 2026 Artem Vodoriz.

Pryma is free and open-source software licensed under the **[GNU General Public License v3.0 (GPL-3.0-only)](LICENSE)** with the **[Pryma Plugin Exception](LICENSE-EXCEPTION)**. Third-party attributions (including **Tabler Icons** under MIT) are listed in **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)**.

- **For artists & game developers:** You are completely free to use Pryma to create personal or commercial artwork, sprites, and animations. The GPL covers Pryma's source code, not the artwork you create with it.
- **For plugin & external module authors:** Under the **[Pryma Plugin Exception](LICENSE-EXCEPTION)** (Section 7 of GPL-3.0), independent plugins and external modules that interact with Pryma only through its public API may be licensed under **any license of your choice** — including MIT, Apache-2.0, MPL-2.0, or closed-source / commercial licenses.
- **For forks & core modifications:** Pryma itself, its core engine, its built-in modules, and any modified forks of Pryma must remain open source under **GPL-3.0-only** (together with the Plugin Exception for contributions merged into this repository).
- **Sustaining Pryma via Tips & Sponsorships:** Pryma is sustained by voluntary community tips and sponsorships for ongoing development. You can support the project via **GitHub Sponsors** or **[Ko-fi](https://ko-fi.com/artemvodoriz)** (see [`.github/FUNDING.yml`](.github/FUNDING.yml)).

---

## Contributing

Contributions—whether bug fixes, performance improvements, or brand-new modules—are warmly welcome!
Please read [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md), and [docs/MODULES.md](docs/MODULES.md) before opening a pull request.
