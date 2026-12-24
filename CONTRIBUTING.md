# Contributing to Pryma

Thank you for helping make **Pryma** better! Whether you are fixing a bug, refining pixel tools, or building a brand-new editor module, please follow these guidelines so the codebase stays fast, decoupled, and pleasant to work in.

---

## 1. License Agreement

Pryma is licensed under **GNU GPL v3.0 (`GPL-3.0-only`)** with the **[Pryma Plugin Exception](LICENSE-EXCEPTION)** (an Additional Permission under Section 7 of GPL-3.0).
By submitting a pull request or contributing code/modules directly to this repository, you agree that your contributions are licensed under **`GPL-3.0-only` together with the Pryma Plugin Exception** (`LICENSE-EXCEPTION`), so Pryma's core stays open source while independent external plugins remain free to use any license.

If you are building an **independent external plugin/module** outside this repository, you may distribute it under **any license of your choice** (including MIT, Apache-2.0, MPL-2.0, or closed-source/commercial terms), as long as it satisfies the conditions in [`LICENSE-EXCEPTION`](LICENSE-EXCEPTION).

---

## 2. Core Architectural Rules

1. **Hub-and-Spoke isolation:** Modules inside `src/modules/<name>/` must **never** import directly from sibling modules (`src/modules/<other>/`). All inter-module communication goes through `PrymaHub` (`hub.events`, `hub.doc`, `hub.history`, `hub.hotkeys`, `hub.ui`).
2. **Type safety:** `npm run typecheck` (`tsc --noEmit`) uses strict TypeScript settings (`strict`, `noUnusedLocals`, `noUnusedParameters`) and must pass with zero errors.
3. **English everywhere in code & docs:** All identifiers, UI strings/tooltips, code comments, JSDoc/TSDoc, commit messages, and documentation (`*.md`) must be written in English.
4. **Performance first:** Avoid unnecessary allocations in pixel loops or `pointermove` handlers. Prefer `dirtyRect` updates and event-driven rendering over polling timers.
5. **Cleanup in `dispose()`:** Every module must cleanly remove its DOM nodes, `EventBus` subscriptions, and global listeners inside `dispose()`.

See **[docs/MODULES.md](docs/MODULES.md)** for the full module authoring guide.

---

## 3. Development Workflow

1. Fork the repository and create a descriptive feature branch:
   ```bash
   git checkout -b feat/my-module-or-fix
   ```
2. Install dependencies and verify checks locally:
   ```bash
   npm install
   npm run typecheck
   npm run build
   ```
3. If your change touches `src-tauri/`, also verify the Rust crate:
   ```bash
   cargo check --manifest-path src-tauri/Cargo.toml
   ```
4. Keep commits focused and descriptive (e.g. `feat(tools): add dither pattern option`, `fix(timeline): clamp zoom scroll offset`).
5. Open a Pull Request using the PR template and describe how you tested your change.

---

## 4. Reporting Bugs & Proposing Modules

- Check existing issues before creating a new one.
- Use the provided GitHub Issue templates for **Bug Reports**, **Feature Requests**, and **Module Proposals**.
- For major architectural changes or new core events (`CoreEventMap`), open a **Module Proposal / Feature Request** issue first so we can align on the API surface before coding.
