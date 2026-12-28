# Third-Party Notices

Pryma is free and open-source software licensed under the **GNU General Public License v3.0 (`GPL-3.0-only`)** with the **[Pryma Plugin Exception](LICENSE-EXCEPTION)**. See [`LICENSE`](LICENSE) for the full GPL text and [`LICENSE-EXCEPTION`](LICENSE-EXCEPTION) for the additional permission allowing independent plugins under any license.

This project incorporates or relies on the following third-party open-source software and assets. All of them are used under licenses compatible with `GPL-3.0-only`.

---

## Tabler Icons (UI Icons & Cursor Glyphs)

- **Source:** https://github.com/tabler/tabler-icons
- **License:** MIT License
- **Usage:** SVG icon path definitions and cursor glyphs in `src/core/icons.ts`, `src/core/cursors.ts`, and `src/styles/main.css`.

```text
MIT License

Copyright (c) 2020-2026 Paweł Kuna

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## SVG Repo — Painting Airbrush Icon

- **Source:** https://www.svgrepo.com/svg/48077/painting-airbrush/
- **License:** SVG Repo License (https://www.svgrepo.com/page/licensing/)
- **Usage:** Airbrush tool icon and cursor glyph in `src/core/icons.ts` and `src/core/cursors.ts`.

---

## Bundled Pixel Fonts (`public/fonts/`)

All bundled pixel fonts are licensed under the **SIL Open Font License 1.1 (`OFL-1.1`)**, with full license texts preserved under `public/fonts/licenses/`.

| Font | Author / Upstream | Scripts | License |
| --- | --- | --- | --- |
| **Fusion Pixel 10 & 12 Proportional** | TakWolf ([fusion-pixel-font](https://github.com/TakWolf/fusion-pixel-font)) — includes Ark Pixel, Cubic 11, Galmuri, Boutique Bitmap 9x9 | Latin, Cyrillic, Greek, Hiragana, Katakana, Hangul, CJK | `SIL OFL 1.1` |
| **Press Start 2P** | CodeMan38 ([google/fonts](https://github.com/google/fonts/tree/main/ofl/pressstart2p)) | Latin, Cyrillic, Ukrainian, Greek | `SIL OFL 1.1` |
| **Tiny5** | Stefan Schmidt / Gissio ([Gissio/font_Tiny5](https://github.com/Gissio/font_Tiny5)) | Latin, Cyrillic, Ukrainian, Greek | `SIL OFL 1.1` |

---

## Direct JavaScript Dependencies

| Package | License | Role |
| --- | --- | --- |
| `@tauri-apps/api` | `Apache-2.0 OR MIT` | Tauri frontend IPC bridge |
| `@tauri-apps/plugin-dialog` | `MIT OR Apache-2.0` | Native open/save file dialogs |
| `@tauri-apps/plugin-updater` | `MIT OR Apache-2.0` | Signed GitHub Releases update checking and installation |
| `@tauri-apps/cli` (dev) | `Apache-2.0 OR MIT` | Tauri CLI bundler and signer |
| `typescript` (dev) | `Apache-2.0` | TypeScript compiler |
| `vite` (dev) | `MIT` | Frontend build tool and dev server |

---

## Direct Rust Dependencies

| Crate | License | Role |
| --- | --- | --- |
| `tauri` | `Apache-2.0 OR MIT` | Cross-platform desktop shell and WebView runtime |
| `tauri-build` (build) | `Apache-2.0 OR MIT` | Tauri build-time codegen |
| `tauri-plugin-dialog` | `Apache-2.0 OR MIT` | Native OS dialogs plugin |
| `tauri-plugin-log` | `Apache-2.0 OR MIT` | Debug logging plugin |
| `tauri-plugin-updater` | `Apache-2.0 OR MIT` | Signed update verification and installation plugin |
| `serde` / `serde_json` | `MIT OR Apache-2.0` | Serialization |
| `image-webp` | `MIT OR Apache-2.0` | Pure-Rust lossless VP8L WebP encoder |
| `log` | `MIT OR Apache-2.0` | Logging facade |

Transitive Rust dependencies are locked in [`src-tauri/Cargo.lock`](src-tauri/Cargo.lock) and use GPL-3.0-compatible licenses (primarily `MIT`, `Apache-2.0`, `BSD-3-Clause`, `Zlib`, `MPL-2.0`, `Unicode-3.0`, `Unlicense`, `CC0-1.0`, and `0BSD`).

---

## Full License Texts Reference

- **MIT License:** https://opensource.org/licenses/MIT
- **Apache License 2.0:** https://www.apache.org/licenses/LICENSE-2.0
- **Mozilla Public License 2.0:** https://www.mozilla.org/en-US/MPL/2.0/
- **BSD 3-Clause License:** https://opensource.org/licenses/BSD-3-Clause
- **Zlib License:** https://opensource.org/licenses/Zlib
- **Unicode License v3:** https://www.unicode.org/license.txt
