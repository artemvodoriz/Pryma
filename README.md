# Pryma

A fast, lightweight, modular **pixel-art and frame-by-frame animation editor** built with TypeScript, Vite, and Tauri.

Pryma combines a crisp software pixel pipeline with a compact single-line animation timeline, nested folders, blend/masking effects, non-destructive transform/opacity keyframes, and a clean **Hub-and-Spoke** architecture designed for community-built modules.

---

## Key Features

- **Pixel-Crisp Drawing & Selection Tools:** Pencil (with Pixel-Perfect mode and angle snapping), Eraser, Airbrush, Paint Bucket, Eyedropper (`I` / `Alt`), Move (`V`), Marquee (`M`), Lasso & Polygonal Lasso (`L`), Crop (`C`), Zoom (`Z`), and Canvas/Hand panning (`Space`).
- **Deep Layer Hierarchy:** Unlimited nested folders and layers, blend modes, clipping/erase/alpha masks, non-destructive overscan, multi-selection, OS clipboard image paste (`Cmd/Ctrl+V`), and global canvas layer picking (`Opt+Cmd+Click`).
- **Animator's Tool Timeline:** Compact single-line tracks for animated folders, independent tracks, cel cloning (`Clone Cel`), duration/boundary handles, play ranges (`None` + custom tabs), variable playback speed (`-5x .. +5x`), reverse play, and non-destructive `Movement (M)` & `Opacity (O)` keyframes with cubic Bezier easing.
- **Color & Reference Workspace:** Adaptive 2D Color picker (`RGB`, `HSL`, `OKLCH`), recent colors, floating Reference Board (`mod-refboard`) above canvas and pasteboard, pixel rulers & guides (`mod-rulers`), and customizable `Pastel` / `Vivid` / `Acid` UI color schemes.
- **Persistent History & `.pryma` Project Format:** Unified Undo/Redo (`Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`) backed by `dirtyRect` pixel diffs, multi-tab workspace with Gallery, and exportable/importable app settings (`pryma-settings.json`).

---

## Architecture & Built-in Modules

Every editor feature is isolated inside `src/modules/` and communicates only through `PrymaHub` (`src/core/`):

| Module ID | Location | Responsibility |
| --- | --- | --- |
| `mod-viewport` | `src/modules/viewport/` | Software canvas compositor, zoom, pan, custom cursors, overscan view |
| `mod-tools` | `src/modules/tools/` | Drawing, erasing, airbrush, bucket, selection tools, move |
| `mod-layers` | `src/modules/layers/` | Layer/folder tree, masks, blend modes, clone rows, clipboard |
| `mod-timeline` | `src/modules/timeline/` | Single-line cels, clones, play ranges, playback, `M`/`O` keyframes & Bezier |
| `mod-color` | `src/modules/color/` | Adaptive RGB/HSL/OKLCH picker, sliders, MRU swatches |
| `mod-transform` | `src/modules/transform/` | Free transform, rotation, skew, resampling (`Nearest`/`Bilinear`/`Bicubic`) |
| `mod-crop` | `src/modules/crop/` | Non-destructive canvas crop & dimension controls |
| `mod-rulers` | `src/modules/rulers/` | Pixel rulers, snap guidelines, and pixel grid overlays |
| `mod-refboard` | `src/modules/refboard/` | Floating reference images with opacity, skew, and transform |
| `mod-history` | `src/modules/history/` | Undo/Redo history stack panel |
| `mod-file` | `src/modules/file/` | `.pryma` file save/load, native dialogs, multi-tab menu actions |
| `mod-gallery` | `src/modules/gallery/` | Pinned project gallery tab and draft management |

Want to build your own module for Pryma? Read the **[Module SDK Guide](docs/MODULES.md)**.

---

## Getting Started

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

## License & Donations

Pryma is free and open-source software licensed under the **[GNU General Public License v3.0 (GPL-3.0-only)](LICENSE)**.

- **For artists & game developers:** You are completely free to use Pryma to create personal or commercial artwork, sprites, and animations. The GPL covers Pryma's source code, not the artwork you create with it.
- **For module authors & forks:** Any module integrated into or distributed with Pryma must also be open source under **GPL-3.0-only**. Closed-source or proprietary paid modules are not permitted.
- **Sustaining Pryma via Donations:** Pryma is funded purely by voluntary community donations. If Pryma helps your workflow or game project, consider supporting ongoing development through the links in [`.github/FUNDING.yml`](.github/FUNDING.yml) (coming soon on GitHub Sponsors / Ko-fi). Module authors are likewise encouraged to sustain their open-source modules through voluntary donations.

---

## Contributing

Contributions—whether bug fixes, performance improvements, or brand-new modules—are warmly welcome!
Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/MODULES.md](docs/MODULES.md) before opening a pull request.
