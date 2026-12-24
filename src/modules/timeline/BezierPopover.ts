import {
  createDefaultEaseSide,
  sampleCubicBezierEase,
  setIcon,
  type TimelineEaseSide,
  type TimelineEaseType,
} from "../../core";

export interface BezierNodePopoverOptions {
  mode: "node";
  anchorX: number;
  anchorY: number;
  title: string;
  /** Incoming ease arriving at this keyframe from the previous keyframe */
  inEase: TimelineEaseSide;
  /** Outgoing ease leaving this keyframe toward the next keyframe */
  outEase: TimelineEaseSide;
  hasPrev: boolean;
  prevOutEase?: TimelineEaseSide;
  hasNext: boolean;
  nextInEase?: TimelineEaseSide;
  onChange: (outEase: TimelineEaseSide, inEase: TimelineEaseSide) => void;
  onDelete: () => void;
  onClose: () => void;
}

export interface BezierSegmentPopoverOptions {
  mode: "segment";
  anchorX: number;
  anchorY: number;
  title: string;
  /** Outgoing ease from the start keyframe (left handle P1) */
  outEase: TimelineEaseSide;
  /** Incoming ease into the end keyframe (right handle P2) */
  inEase: TimelineEaseSide;
  onChange: (outEase: TimelineEaseSide, inEase: TimelineEaseSide) => void;
  onClose: () => void;
}

export type BezierPopoverOptions =
  | BezierNodePopoverOptions
  | BezierSegmentPopoverOptions;

const SVG_NS = "http://www.w3.org/2000/svg";

// Shared single-canvas geometry for both Node and Segment modes
const VB_W = 184;
const VB_H = 120;
const FULL_BOX = { x: 18, y: 24, w: 148, h: 72 };
const NODE_CX = FULL_BOX.x + FULL_BOX.w * 0.5; // 92
const NODE_CY = FULL_BOX.y + FULL_BOX.h * 0.5; // 60
const NODE_IN_BOX = { x: FULL_BOX.x, y: NODE_CY, w: FULL_BOX.w * 0.5, h: FULL_BOX.h * 0.5 };
const NODE_OUT_BOX = { x: NODE_CX, y: FULL_BOX.y, w: FULL_BOX.w * 0.5, h: FULL_BOX.h * 0.5 };

interface CurveBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface BezierHistorySnapshot {
  outEase: TimelineEaseSide;
  inEase: TimelineEaseSide;
  locked: boolean;
}

function easeSidesEqual(a: TimelineEaseSide, b: TimelineEaseSide): boolean {
  return (
    a.type === b.type &&
    Math.abs(a.x - b.x) < 1e-4 &&
    Math.abs(a.y - b.y) < 1e-4
  );
}

function snapshotsEqual(a: BezierHistorySnapshot, b: BezierHistorySnapshot): boolean {
  return (
    a.locked === b.locked &&
    easeSidesEqual(a.outEase, b.outEase) &&
    easeSidesEqual(a.inEase, b.inEase)
  );
}

function normalizeInEase(ease: TimelineEaseSide): TimelineEaseSide {
  // Hold is outgoing-only; fall back legacy incoming hold to linear
  if (ease.type === "hold") {
    return createDefaultEaseSide("linear");
  }
  return { ...ease };
}

function clampHandleX(nx: number): number {
  return Math.max(0.02, Math.min(0.98, nx));
}

function clampHandleY(ny: number, minY: number, maxY: number): number {
  return Math.max(minY, Math.min(maxY, ny));
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
  }
  return el;
}

/**
 * Builds the path `d` for either the left (incoming) or right (outgoing) half of a
 * split keyframe glyph centered at `(cx, cy)`:
 * - linear -> diamond half
 * - bezier -> circle half
 * - hold   -> square half (outgoing only)
 */
function halfDiamondPath(
  side: "left" | "right",
  cx: number,
  cy: number,
  r: number,
  type: TimelineEaseType
): string {
  if (side === "left") {
    if (type === "bezier") {
      return `M${cx},${cy - r} A${r},${r} 0 0 0 ${cx},${cy + r} Z`;
    }
    return `M${cx - r},${cy} L${cx},${cy - r} L${cx},${cy + r} Z`;
  }
  if (type === "hold") {
    const h = r * 0.9;
    return `M${cx},${cy - h} L${cx + h},${cy - h} L${cx + h},${cy + h} L${cx},${cy + h} Z`;
  }
  if (type === "bezier") {
    return `M${cx},${cy - r} A${r},${r} 0 0 1 ${cx},${cy + r} Z`;
  }
  return `M${cx},${cy - r} L${cx + r},${cy} L${cx},${cy + r} Z`;
}

function sideColor(side: "in" | "out", type: TimelineEaseType): string {
  if (type === "hold") return "#f87171";
  if (type === "bezier") return side === "in" ? "#fbbf24" : "#60a5fa";
  return "rgba(255, 255, 255, 0.72)";
}

/**
 * Visually unified hybrid Bezier popover:
 * - Single shared layout: `[Left controls] | [Unified curve SVG] | [Right controls]`
 * - `node` mode (AE-style): split diamond in the center; left column edits incoming
 *   `In` (`Prev -> K`), right column edits outgoing `Out` (`K -> Next`).
 * - `segment` mode (Spine/Figma-style): half-diamonds at the left & right edges;
 *   left column edits `Out` (`K0 ->`), right column edits `In` (`-> K1`), plus presets.
 *
 * Node mode links sides by default; re-locking preserves the current broken angle and
 * handle lengths (rotating both together). Segment mode has no lock (sides belong to different keyframes).
 * `Hold` is strictly outgoing-only, and holding `Shift` snaps handle angles to horizontal (0°),
 * the linear diagonal, or vertical (90°).
 */
export class BezierPopover {
  private el: HTMLElement;
  private outEase: TimelineEaseSide;
  private inEase: TimelineEaseSide;
  private locked = false;

  private lockBtn?: HTMLButtonElement;
  private outModeBtns = new Map<TimelineEaseType, HTMLButtonElement>();
  private inModeBtns = new Map<TimelineEaseType, HTMLButtonElement>();
  private leftReadoutEl!: HTMLElement;
  private rightReadoutEl!: HTMLElement;

  private svgEl!: SVGSVGElement;

  // Node mode SVG elements
  private inCurvePathEl?: SVGPathElement;
  private outCurvePathEl?: SVGPathElement;
  private inHandleLineEl?: SVGLineElement;
  private inHandleDotEl?: SVGCircleElement;
  private outHandleLineEl?: SVGLineElement;
  private outHandleDotEl?: SVGCircleElement;
  private inGhostLineEl?: SVGLineElement;
  private inGhostDotEl?: SVGCircleElement;
  private outGhostLineEl?: SVGLineElement;
  private outGhostDotEl?: SVGCircleElement;
  private centerLeftHalfEl?: SVGPathElement;
  private centerRightHalfEl?: SVGPathElement;

  // Segment mode SVG elements
  private segCurvePathEl?: SVGPathElement;
  private segOutLineEl?: SVGLineElement;
  private segInLineEl?: SVGLineElement;
  private segOutDotEl?: SVGCircleElement;
  private segInDotEl?: SVGCircleElement;
  private segStartHalfEl?: SVGPathElement;
  private segEndHalfEl?: SVGPathElement;

  private activeDragCleanup: (() => void) | null = null;
  private localHistory: BezierHistorySnapshot[] = [];
  private localHistoryIndex = 0;
  private lastUndoRedoAt = 0;
  private outsideHandler: (e: PointerEvent) => void;
  private keyHandler: (e: KeyboardEvent) => void;

  constructor(private readonly opts: BezierPopoverOptions) {
    this.outEase = { ...opts.outEase };
    this.inEase = normalizeInEase(opts.inEase);
    // Node mode links In/Out handles by default; segment mode keeps them independent
    this.locked = opts.mode === "node";
    this.localHistory = [this.captureSnapshot()];
    this.localHistoryIndex = 0;

    this.el = document.createElement("div");
    this.el.className = `pryma-bezier-popover is-${opts.mode}`;
    this.buildUI();
    document.body.appendChild(this.el);
    this.position(opts.anchorX, opts.anchorY);
    this.render();

    this.outsideHandler = (e: PointerEvent) => {
      if (e.target instanceof Node && !this.el.contains(e.target)) {
        this.close();
      }
    };
    this.keyHandler = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z" && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        if (performance.now() - this.lastUndoRedoAt < 80) return;
        this.lastUndoRedoAt = performance.now();
        if (e.shiftKey) {
          this.redo();
        } else {
          this.undo();
        }
        return;
      }
      if (mod && e.key.toLowerCase() === "y" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        if (performance.now() - this.lastUndoRedoAt < 80) return;
        this.lastUndoRedoAt = performance.now();
        this.redo();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    };
    window.addEventListener("pointerdown", this.outsideHandler, true);
    window.addEventListener("keydown", this.keyHandler, true);
  }

  /** Reverts the last isolated edit made while this popover is open. */
  undo(): boolean {
    if (this.activeDragCleanup || this.localHistoryIndex <= 0) return false;
    this.localHistoryIndex -= 1;
    this.applySnapshot(this.localHistory[this.localHistoryIndex]);
    return true;
  }

  /** Re-applies the next isolated edit made while this popover is open. */
  redo(): boolean {
    if (
      this.activeDragCleanup ||
      this.localHistoryIndex >= this.localHistory.length - 1
    ) {
      return false;
    }
    this.localHistoryIndex += 1;
    this.applySnapshot(this.localHistory[this.localHistoryIndex]);
    return true;
  }

  /** Entry point for native menu-action Undo/Redo with debounce against keydown. */
  handleMenuUndoRedo(action: "edit-undo" | "edit-redo"): void {
    if (performance.now() - this.lastUndoRedoAt < 80) return;
    this.lastUndoRedoAt = performance.now();
    if (action === "edit-undo") {
      this.undo();
    } else {
      this.redo();
    }
  }

  close(): void {
    this.activeDragCleanup?.();
    this.activeDragCleanup = null;
    window.removeEventListener("pointerdown", this.outsideHandler, true);
    window.removeEventListener("keydown", this.keyHandler, true);
    this.el.remove();
    this.opts.onClose();
  }

  private captureSnapshot(): BezierHistorySnapshot {
    return {
      outEase: { ...this.outEase },
      inEase: { ...this.inEase },
      locked: this.locked,
    };
  }

  private pushSnapshot(): void {
    const snap = this.captureSnapshot();
    const cur = this.localHistory[this.localHistoryIndex];
    if (cur && snapshotsEqual(cur, snap)) return;
    this.localHistory.length = this.localHistoryIndex + 1;
    this.localHistory.push(snap);
    this.localHistoryIndex = this.localHistory.length - 1;
  }

  private applySnapshot(snap: BezierHistorySnapshot): void {
    this.outEase = { ...snap.outEase };
    this.inEase = normalizeInEase(snap.inEase);
    this.locked = this.opts.mode === "node" ? snap.locked : false;
    if (this.lockBtn) {
      this.lockBtn.classList.toggle("is-active", this.locked);
    }
    this.emitChange();
  }

  private position(x: number, y: number): void {
    const rect = this.el.getBoundingClientRect();
    const left = Math.max(
      8,
      Math.min(x - rect.width * 0.5, window.innerWidth - rect.width - 8)
    );
    const top = Math.max(
      8,
      Math.min(y - rect.height - 10, window.innerHeight - rect.height - 8)
    );
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  }

  private buildUI(): void {
    // Shared header
    const header = document.createElement("div");
    header.className = "pryma-bezier-header";

    const titleEl = document.createElement("span");
    titleEl.className = "pryma-bezier-title";
    titleEl.textContent = this.opts.title;

    header.append(titleEl);

    if (this.opts.mode === "node") {
      const nodeOpts = this.opts;
      this.lockBtn = document.createElement("button");
      this.lockBtn.type = "button";
      this.lockBtn.className = "pryma-icon-btn pryma-bezier-lock-btn";
      setIcon(this.lockBtn, "lock");
      this.lockBtn.title = "Link In/Out handles (preserves angle offset; Hold stays Out-only)";
      this.lockBtn.classList.toggle("is-active", this.locked);
      this.lockBtn.addEventListener("click", () => {
        this.locked = !this.locked;
        this.lockBtn!.classList.toggle("is-active", this.locked);
        // Do not snap handles into a straight line on re-lock; keep their current positions/angles
        this.pushSnapshot();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "pryma-btn-compact";
      delBtn.textContent = "Del";
      delBtn.title = "Delete Keyframe";
      delBtn.addEventListener("click", () => {
        nodeOpts.onDelete();
        this.close();
      });
      header.append(this.lockBtn, delBtn);
    }

    // Shared 3-column body: [Left controls] | [SVG canvas] | [Right controls]
    const body = document.createElement("div");
    body.className = "pryma-bezier-body";

    const isNode = this.opts.mode === "node";

    const leftCol = isNode
      ? this.buildSideColumn("In", "in", [
          ["linear", "Lin"],
          ["bezier", "Bez"],
        ], this.inModeBtns, (t) => this.applyInMode(t))
      : this.buildSideColumn("Out", "out", [
          ["linear", "Lin"],
          ["bezier", "Bez"],
          ["hold", "Hold"],
        ], this.outModeBtns, (t) => this.applyOutMode(t));

    const rightCol = isNode
      ? this.buildSideColumn("Out", "out", [
          ["linear", "Lin"],
          ["bezier", "Bez"],
          ["hold", "Hold"],
        ], this.outModeBtns, (t) => this.applyOutMode(t))
      : this.buildSideColumn("In", "in", [
          ["linear", "Lin"],
          ["bezier", "Bez"],
        ], this.inModeBtns, (t) => this.applyInMode(t));

    this.leftReadoutEl = leftCol.readoutEl;
    this.rightReadoutEl = rightCol.readoutEl;

    this.svgEl = createSvgEl("svg", {
      viewBox: `0 0 ${VB_W} ${VB_H}`,
      class: "pryma-bezier-svg",
    });

    if (this.opts.mode === "node") {
      this.buildNodeSvg(this.opts);
    } else {
      this.buildSegmentSvg();
    }

    body.append(leftCol.el, this.svgEl, rightCol.el);
    this.el.append(header, body);

    if (this.opts.mode === "segment") {
      this.el.appendChild(this.buildPresetsRow());
    }
  }

  private buildSideColumn(
    label: string,
    side: "in" | "out",
    modes: Array<[TimelineEaseType, string]>,
    map: Map<TimelineEaseType, HTMLButtonElement>,
    onPick: (t: TimelineEaseType) => void
  ): { el: HTMLElement; readoutEl: HTMLElement } {
    const col = document.createElement("div");
    col.className = `pryma-bezier-side-col is-${side}`;

    const lbl = document.createElement("span");
    lbl.className = `pryma-bezier-side-lbl is-${side}`;
    lbl.textContent = label;
    col.appendChild(lbl);

    const btns = document.createElement("div");
    btns.className = "pryma-bezier-side-btns";
    for (const [type, text] of modes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact pryma-bezier-side-btn";
      btn.textContent = text;
      btn.addEventListener("click", () => onPick(type));
      map.set(type, btn);
      btns.appendChild(btn);
    }
    col.appendChild(btns);

    const readoutEl = document.createElement("div");
    readoutEl.className = `pryma-bezier-readout is-${side}`;
    col.appendChild(readoutEl);

    return { el: col, readoutEl };
  }

  private buildNodeSvg(opts: BezierNodePopoverOptions): void {
    const box = createSvgEl("rect", {
      x: FULL_BOX.x,
      y: FULL_BOX.y,
      width: FULL_BOX.w,
      height: FULL_BOX.h,
      class: "pryma-bezier-box",
    });
    const diag = createSvgEl("line", {
      x1: FULL_BOX.x,
      y1: FULL_BOX.y + FULL_BOX.h,
      x2: FULL_BOX.x + FULL_BOX.w,
      y2: FULL_BOX.y,
      class: "pryma-bezier-diag",
    });
    // Subtle vertical & horizontal guides through the center keyframe
    const vGuide = createSvgEl("line", {
      x1: NODE_CX,
      y1: FULL_BOX.y,
      x2: NODE_CX,
      y2: FULL_BOX.y + FULL_BOX.h,
      class: "pryma-bezier-center-guide",
    });
    const hGuide = createSvgEl("line", {
      x1: FULL_BOX.x,
      y1: NODE_CY,
      x2: FULL_BOX.x + FULL_BOX.w,
      y2: NODE_CY,
      class: "pryma-bezier-center-guide",
    });

    this.inGhostLineEl = createSvgEl("line", {
      class: "pryma-bezier-handle-line is-ghost",
    });
    this.inGhostDotEl = createSvgEl("circle", {
      r: 2.75,
      class: "pryma-bezier-handle-dot is-ghost",
    });
    this.outGhostLineEl = createSvgEl("line", {
      class: "pryma-bezier-handle-line is-ghost",
    });
    this.outGhostDotEl = createSvgEl("circle", {
      r: 2.75,
      class: "pryma-bezier-handle-dot is-ghost",
    });

    this.inHandleLineEl = createSvgEl("line", {
      class: "pryma-bezier-handle-line is-in",
    });
    this.outHandleLineEl = createSvgEl("line", {
      class: "pryma-bezier-handle-line is-out",
    });

    this.inCurvePathEl = createSvgEl("path", {
      class: `pryma-bezier-path is-in${opts.hasPrev ? "" : " is-dim"}`,
    });
    this.outCurvePathEl = createSvgEl("path", {
      class: `pryma-bezier-path is-out${opts.hasNext ? "" : " is-dim"}`,
    });

    const prevAnchor = createSvgEl("circle", {
      cx: FULL_BOX.x,
      cy: FULL_BOX.y + FULL_BOX.h,
      r: 2.5,
      class: `pryma-bezier-anchor is-neighbor${opts.hasPrev ? "" : " is-dim"}`,
    });
    const nextAnchor = createSvgEl("circle", {
      cx: FULL_BOX.x + FULL_BOX.w,
      cy: FULL_BOX.y,
      r: 2.5,
      class: `pryma-bezier-anchor is-neighbor${opts.hasNext ? "" : " is-dim"}`,
    });

    // Center split diamond representing this keyframe
    this.centerLeftHalfEl = createSvgEl("path", {
      class: "pryma-bezier-key-half",
    });
    this.centerRightHalfEl = createSvgEl("path", {
      class: "pryma-bezier-key-half",
    });
    const centerSplit = createSvgEl("line", {
      x1: NODE_CX,
      y1: NODE_CY - 7.5,
      x2: NODE_CX,
      y2: NODE_CY + 7.5,
      stroke: "rgba(0,0,0,0.5)",
      "stroke-width": "0.9",
    });

    this.inHandleDotEl = createSvgEl("circle", {
      r: 4.5,
      class: "pryma-bezier-handle-dot is-in",
    });
    this.outHandleDotEl = createSvgEl("circle", {
      r: 4.5,
      class: "pryma-bezier-handle-dot is-out",
    });

    this.svgEl.append(
      box,
      diag,
      vGuide,
      hGuide,
      this.inGhostLineEl,
      this.inGhostDotEl,
      this.outGhostLineEl,
      this.outGhostDotEl,
      this.inHandleLineEl,
      this.outHandleLineEl,
      this.inCurvePathEl,
      this.outCurvePathEl,
      prevAnchor,
      nextAnchor,
      this.centerLeftHalfEl,
      this.centerRightHalfEl,
      centerSplit,
      this.inHandleDotEl,
      this.outHandleDotEl
    );

    this.bindHandleDrag(this.inHandleDotEl, NODE_IN_BOX, "in");
    this.bindHandleDrag(this.outHandleDotEl, NODE_OUT_BOX, "out");
  }

  private buildSegmentSvg(): void {
    const box = createSvgEl("rect", {
      x: FULL_BOX.x,
      y: FULL_BOX.y,
      width: FULL_BOX.w,
      height: FULL_BOX.h,
      class: "pryma-bezier-box",
    });
    const diag = createSvgEl("line", {
      x1: FULL_BOX.x,
      y1: FULL_BOX.y + FULL_BOX.h,
      x2: FULL_BOX.x + FULL_BOX.w,
      y2: FULL_BOX.y,
      class: "pryma-bezier-diag",
    });

    this.segOutLineEl = createSvgEl("line", {
      class: "pryma-bezier-handle-line is-out",
    });
    this.segInLineEl = createSvgEl("line", {
      class: "pryma-bezier-handle-line is-in",
    });
    this.segCurvePathEl = createSvgEl("path", {
      class: "pryma-bezier-path",
    });

    // Half-diamonds on left (Start K0 Out) and right (End K1 In) edges
    this.segStartHalfEl = createSvgEl("path", {
      class: "pryma-bezier-key-half",
    });
    this.segEndHalfEl = createSvgEl("path", {
      class: "pryma-bezier-key-half",
    });

    this.segOutDotEl = createSvgEl("circle", {
      r: 4.5,
      class: "pryma-bezier-handle-dot is-out",
    });
    this.segInDotEl = createSvgEl("circle", {
      r: 4.5,
      class: "pryma-bezier-handle-dot is-in",
    });

    this.svgEl.append(
      box,
      diag,
      this.segOutLineEl,
      this.segInLineEl,
      this.segCurvePathEl,
      this.segStartHalfEl,
      this.segEndHalfEl,
      this.segOutDotEl,
      this.segInDotEl
    );

    this.bindHandleDrag(this.segOutDotEl, FULL_BOX, "out");
    this.bindHandleDrag(this.segInDotEl, FULL_BOX, "in");
  }

  private buildPresetsRow(): HTMLElement {
    const row = document.createElement("div");
    row.className = "pryma-bezier-presets";
    const addPreset = (
      label: string,
      outE: TimelineEaseSide,
      inE: TimelineEaseSide,
      title: string
    ) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = label;
      btn.title = title;
      btn.addEventListener("click", () => {
        this.outEase = { ...outE };
        this.inEase = normalizeInEase(inE);
        this.emitChange();
        this.pushSnapshot();
      });
      row.appendChild(btn);
    };
    addPreset(
      "Lin",
      createDefaultEaseSide("linear"),
      createDefaultEaseSide("linear"),
      "Linear constant speed"
    );
    addPreset(
      "Ease",
      { type: "bezier", x: 0.42, y: 0 },
      { type: "bezier", x: 0.42, y: 0 },
      "Smooth ease out and in"
    );
    addPreset(
      "Out",
      { type: "bezier", x: 0.16, y: 0 },
      { type: "bezier", x: 0.55, y: 0 },
      "Fast start, slow landing"
    );
    addPreset(
      "In",
      { type: "bezier", x: 0.55, y: 0 },
      { type: "bezier", x: 0.16, y: 0 },
      "Slow start, fast finish"
    );
    addPreset(
      "Over",
      { type: "bezier", x: 0.35, y: -0.28 },
      { type: "bezier", x: 0.35, y: -0.28 },
      "Anticipation and overshoot"
    );
    addPreset(
      "Hold",
      createDefaultEaseSide("hold"),
      createDefaultEaseSide("linear"),
      "Hold start value until next keyframe"
    );
    return row;
  }

  private applyOutMode(t: TimelineEaseType): void {
    this.outEase = createDefaultEaseSide(t);
    if (this.locked && t !== "hold") {
      this.inEase = { ...this.outEase };
    }
    this.emitChange();
    this.pushSnapshot();
  }

  private applyInMode(t: TimelineEaseType): void {
    const nextType = t === "hold" ? "linear" : t;
    this.inEase = createDefaultEaseSide(nextType);
    if (this.locked && this.outEase.type !== "hold") {
      this.outEase = { ...this.inEase };
    }
    this.emitChange();
    this.pushSnapshot();
  }

  private easeToVisualVec(
    side: "out" | "in",
    ease: TimelineEaseSide,
    box: CurveBox
  ): { x: number; y: number } {
    return side === "out"
      ? { x: ease.x * box.w, y: -ease.y * box.h }
      : { x: -ease.x * box.w, y: ease.y * box.h };
  }

  private visualVecToEase(
    side: "out" | "in",
    vec: { x: number; y: number },
    box: CurveBox,
    minY: number,
    maxY: number
  ): TimelineEaseSide {
    const x = side === "out" ? vec.x / box.w : -vec.x / box.w;
    const y = side === "out" ? -vec.y / box.h : vec.y / box.h;
    return {
      type: "bezier",
      x: clampHandleX(x),
      y: clampHandleY(y, minY, maxY),
    };
  }

  private bindHandleDrag(
    dot: SVGCircleElement,
    box: CurveBox,
    side: "out" | "in"
  ): void {
    dot.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      this.activeDragCleanup?.();

      const oppSide: "out" | "in" = side === "out" ? "in" : "out";
      const oppBox: CurveBox =
        this.opts.mode === "node"
          ? oppSide === "in"
            ? NODE_IN_BOX
            : NODE_OUT_BOX
          : FULL_BOX;
      const origDraggedEase = side === "out" ? { ...this.outEase } : { ...this.inEase };
      const origOppEase = oppSide === "out" ? { ...this.outEase } : { ...this.inEase };
      const origDraggedVec = this.easeToVisualVec(side, origDraggedEase, box);
      const origOppVec = this.easeToVisualVec(oppSide, origOppEase, oppBox);
      const hasOrigDraggedDir = Math.hypot(origDraggedVec.x, origDraggedVec.y) > 1e-4;
      const origDraggedAngle = hasOrigDraggedDir
        ? Math.atan2(origDraggedVec.y, origDraggedVec.x)
        : 0;

      const onMove = (ev: PointerEvent) => {
        const rect = this.svgEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        let svgX = ((ev.clientX - rect.left) / rect.width) * VB_W;
        let svgY = ((ev.clientY - rect.top) / rect.height) * VB_H;

        // Snap handle angle to horizontal (0°), the exact linear diagonal, or vertical (90°) when holding Shift
        if (ev.shiftKey) {
          const ax = side === "out" ? box.x : box.x + box.w;
          const ay = side === "out" ? box.y + box.h : box.y;
          const dx = svgX - ax;
          const dy = svgY - ay;
          const dist = Math.hypot(dx, dy);
          if (dist > 1e-4) {
            const angle = Math.atan2(dy, dx);
            const diag = Math.atan2(box.h, box.w);
            const candidates = [
              0,
              -diag,
              -Math.PI / 2,
              -Math.PI + diag,
              Math.PI,
              Math.PI - diag,
              Math.PI / 2,
              diag,
            ];
            let bestAngle = candidates[0];
            let bestDiff = Infinity;
            for (const c of candidates) {
              const diff = Math.abs(Math.atan2(Math.sin(angle - c), Math.cos(angle - c)));
              if (diff < bestDiff) {
                bestDiff = diff;
                bestAngle = c;
              }
            }
            svgX = ax + Math.cos(bestAngle) * dist;
            svgY = ay + Math.sin(bestAngle) * dist;
          }
        }

        // Compute raw normalized coords first so `in` handles are not double-clamped before `1 - raw`.
        // In node mode use symmetric [-1.5, 1.5] around the center keyframe (full SVG vertical range).
        const rawNormX = (svgX - box.x) / box.w;
        const rawNormY = (box.y + box.h - svgY) / box.h;
        const minY = this.opts.mode === "node" ? -1.5 : -0.5;
        const maxY = 1.5;

        const nextDraggedEase: TimelineEaseSide =
          side === "out"
            ? {
                type: "bezier",
                x: clampHandleX(rawNormX),
                y: clampHandleY(rawNormY, minY, maxY),
              }
            : {
                type: "bezier",
                x: clampHandleX(1 - rawNormX),
                y: clampHandleY(1 - rawNormY, minY, maxY),
              };

        if (side === "out") {
          this.outEase = nextDraggedEase;
        } else {
          this.inEase = nextDraggedEase;
        }

        // When locked, rotate the opposite Bezier handle by the same angular delta
        // around its anchor so both its length and any broken angle offset are preserved.
        if (this.locked && origOppEase.type === "bezier" && hasOrigDraggedDir) {
          const newDraggedVec = this.easeToVisualVec(side, nextDraggedEase, box);
          if (Math.hypot(newDraggedVec.x, newDraggedVec.y) > 1e-4) {
            const deltaAngle = Math.atan2(newDraggedVec.y, newDraggedVec.x) - origDraggedAngle;
            const cos = Math.cos(deltaAngle);
            const sin = Math.sin(deltaAngle);
            const rotVec = {
              x: origOppVec.x * cos - origOppVec.y * sin,
              y: origOppVec.x * sin + origOppVec.y * cos,
            };
            const nextOppEase = this.visualVecToEase(oppSide, rotVec, oppBox, minY, maxY);
            if (oppSide === "out") {
              this.outEase = nextOppEase;
            } else {
              this.inEase = nextOppEase;
            }
          }
        }
        this.emitChange();
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        if (this.activeDragCleanup === onUp) {
          this.activeDragCleanup = null;
        }
        this.pushSnapshot();
      };

      this.activeDragCleanup = onUp;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
  }

  private emitChange(): void {
    this.render();
    this.opts.onChange({ ...this.outEase }, { ...this.inEase });
  }

  private buildCurvePath(
    box: CurveBox,
    outEase: TimelineEaseSide,
    inEase: TimelineEaseSide
  ): string {
    const toX = (nx: number) => box.x + nx * box.w;
    const toY = (ny: number) => box.y + box.h - ny * box.h;

    if (outEase.type === "hold") {
      const y0 = toY(0).toFixed(1);
      const y1 = toY(1).toFixed(1);
      const x0 = toX(0).toFixed(1);
      const x1 = toX(1).toFixed(1);
      return `M${x0},${y0} L${x1},${y0} M${x1},${y0} L${x1},${y1}`;
    }

    const pts: string[] = [];
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = sampleCubicBezierEase(t, outEase, inEase);
      pts.push(
        `${i === 0 ? "M" : "L"}${toX(t).toFixed(1)},${toY(y).toFixed(1)}`
      );
    }
    return pts.join(" ");
  }

  private renderHandle(
    box: CurveBox,
    side: "out" | "in",
    ease: TimelineEaseSide,
    lineEl: SVGLineElement,
    dotEl: SVGCircleElement,
    visible: boolean
  ): void {
    lineEl.style.display = visible ? "" : "none";
    dotEl.style.display = visible ? "" : "none";
    if (!visible) return;

    const toX = (nx: number) => box.x + nx * box.w;
    const toY = (ny: number) => box.y + box.h - ny * box.h;

    const ax = side === "out" ? box.x : box.x + box.w;
    const ay = side === "out" ? box.y + box.h : box.y;
    const hx = side === "out" ? toX(ease.x) : toX(1 - ease.x);
    const hy = side === "out" ? toY(ease.y) : toY(1 - ease.y);

    lineEl.setAttribute("x1", String(ax));
    lineEl.setAttribute("y1", String(ay));
    lineEl.setAttribute("x2", String(hx));
    lineEl.setAttribute("y2", String(hy));
    dotEl.setAttribute("cx", String(hx));
    dotEl.setAttribute("cy", String(hy));
  }

  private formatReadout(ease: TimelineEaseSide): string {
    if (ease.type === "bezier") {
      return `${ease.x.toFixed(2)}\n${ease.y.toFixed(2)}`;
    }
    return ease.type === "hold" ? "Hold" : "Lin";
  }

  private render(): void {
    if (this.opts.mode === "node") {
      this.renderNode(this.opts);
      this.leftReadoutEl.textContent = this.formatReadout(this.inEase);
      this.rightReadoutEl.textContent = this.formatReadout(this.outEase);
    } else {
      this.renderSegment();
      this.leftReadoutEl.textContent = this.formatReadout(this.outEase);
      this.rightReadoutEl.textContent = this.formatReadout(this.inEase);
    }

    for (const [type, btn] of this.outModeBtns) {
      btn.classList.toggle("is-active", this.outEase.type === type);
    }
    for (const [type, btn] of this.inModeBtns) {
      btn.classList.toggle("is-active", this.inEase.type === type);
    }
  }

  private renderNode(opts: BezierNodePopoverOptions): void {
    const prevOut =
      opts.hasPrev && opts.prevOutEase
        ? opts.prevOutEase
        : createDefaultEaseSide("linear");
    const nextIn =
      opts.hasNext && opts.nextInEase
        ? normalizeInEase(opts.nextInEase)
        : createDefaultEaseSide("linear");

    this.inCurvePathEl!.setAttribute(
      "d",
      this.buildCurvePath(NODE_IN_BOX, prevOut, this.inEase)
    );
    this.inCurvePathEl!.classList.toggle("is-hold", prevOut.type === "hold");

    this.outCurvePathEl!.setAttribute(
      "d",
      this.buildCurvePath(NODE_OUT_BOX, this.outEase, nextIn)
    );
    this.outCurvePathEl!.classList.toggle("is-hold", this.outEase.type === "hold");

    this.renderHandle(
      NODE_IN_BOX,
      "out",
      prevOut,
      this.inGhostLineEl!,
      this.inGhostDotEl!,
      opts.hasPrev && prevOut.type === "bezier"
    );
    this.renderHandle(
      NODE_IN_BOX,
      "in",
      this.inEase,
      this.inHandleLineEl!,
      this.inHandleDotEl!,
      this.inEase.type === "bezier" && prevOut.type !== "hold"
    );
    this.renderHandle(
      NODE_OUT_BOX,
      "out",
      this.outEase,
      this.outHandleLineEl!,
      this.outHandleDotEl!,
      this.outEase.type === "bezier"
    );
    this.renderHandle(
      NODE_OUT_BOX,
      "in",
      nextIn,
      this.outGhostLineEl!,
      this.outGhostDotEl!,
      opts.hasNext && nextIn.type === "bezier" && this.outEase.type !== "hold"
    );

    // Split diamond in the exact center matching the timeline keyframe
    this.centerLeftHalfEl!.setAttribute(
      "d",
      halfDiamondPath("left", NODE_CX, NODE_CY, 7.5, this.inEase.type)
    );
    this.centerLeftHalfEl!.setAttribute("fill", sideColor("in", this.inEase.type));
    this.centerRightHalfEl!.setAttribute(
      "d",
      halfDiamondPath("right", NODE_CX, NODE_CY, 7.5, this.outEase.type)
    );
    this.centerRightHalfEl!.setAttribute("fill", sideColor("out", this.outEase.type));
  }

  private renderSegment(): void {
    this.segCurvePathEl!.setAttribute(
      "d",
      this.buildCurvePath(FULL_BOX, this.outEase, this.inEase)
    );
    this.segCurvePathEl!.classList.toggle("is-hold", this.outEase.type === "hold");

    this.renderHandle(
      FULL_BOX,
      "out",
      this.outEase,
      this.segOutLineEl!,
      this.segOutDotEl!,
      this.outEase.type === "bezier"
    );
    this.renderHandle(
      FULL_BOX,
      "in",
      this.inEase,
      this.segInLineEl!,
      this.segInDotEl!,
      this.inEase.type === "bezier" && this.outEase.type !== "hold"
    );

    // Half-diamonds on the left (Start K0 Out) and right (End K1 In) edges
    this.segStartHalfEl!.setAttribute(
      "d",
      halfDiamondPath("right", FULL_BOX.x, FULL_BOX.y + FULL_BOX.h, 7.5, this.outEase.type)
    );
    this.segStartHalfEl!.setAttribute("fill", sideColor("out", this.outEase.type));
    this.segEndHalfEl!.setAttribute(
      "d",
      halfDiamondPath("left", FULL_BOX.x + FULL_BOX.w, FULL_BOX.y, 7.5, this.inEase.type)
    );
    this.segEndHalfEl!.setAttribute("fill", sideColor("in", this.inEase.type));
  }
}
