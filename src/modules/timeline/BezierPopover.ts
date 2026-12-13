import {
  createDefaultEaseSide,
  sampleCubicBezierEase,
  type TimelineEaseSide,
  type TimelineEaseType,
} from "../../core";

export interface BezierPopoverOptions {
  anchorX: number;
  anchorY: number;
  title: string;
  outEase: TimelineEaseSide;
  inEase: TimelineEaseSide;
  onChange: (outEase: TimelineEaseSide, inEase: TimelineEaseSide) => void;
  onDelete: () => void;
  onClose: () => void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Floating popover for editing keyframe In/Out ease curves (Linear, Bezier with overshoot, Hold)
 * with interactive SVG control handles and symmetric lock toggle.
 */
export class BezierPopover {
  private el: HTMLElement;
  private outEase: TimelineEaseSide;
  private inEase: TimelineEaseSide;
  private locked = false;

  private svgEl!: SVGSVGElement;
  private curvePathEl!: SVGPathElement;
  private handle1LineEl!: SVGLineElement;
  private handle2LineEl!: SVGLineElement;
  private handle1DotEl!: SVGCircleElement;
  private handle2DotEl!: SVGCircleElement;
  private lockBtn!: HTMLButtonElement;
  private outModeBtns = new Map<TimelineEaseType, HTMLButtonElement>();
  private inModeBtns = new Map<TimelineEaseType, HTMLButtonElement>();
  private readoutEl!: HTMLElement;

  private outsideHandler: (e: PointerEvent) => void;
  private keyHandler: (e: KeyboardEvent) => void;

  constructor(private readonly opts: BezierPopoverOptions) {
    this.outEase = { ...opts.outEase };
    this.inEase = { ...opts.inEase };
    this.locked =
      this.outEase.type === this.inEase.type &&
      Math.abs(this.outEase.x - this.inEase.x) < 0.01 &&
      Math.abs(this.outEase.y - this.inEase.y) < 0.01;

    this.el = document.createElement("div");
    this.el.className = "pryma-bezier-popover";
    this.buildUI();
    document.body.appendChild(this.el);
    this.position(opts.anchorX, opts.anchorY);
    this.renderCurve();

    this.outsideHandler = (e: PointerEvent) => {
      if (e.target instanceof Node && !this.el.contains(e.target)) {
        this.close();
      }
    };
    this.keyHandler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        this.close();
      }
    };
    window.addEventListener("pointerdown", this.outsideHandler, true);
    window.addEventListener("keydown", this.keyHandler);
  }

  close(): void {
    window.removeEventListener("pointerdown", this.outsideHandler, true);
    window.removeEventListener("keydown", this.keyHandler);
    this.el.remove();
    this.opts.onClose();
  }

  private position(x: number, y: number): void {
    const rect = this.el.getBoundingClientRect();
    const left = Math.max(8, Math.min(x - rect.width * 0.5, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(y - rect.height - 10, window.innerHeight - rect.height - 8));
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  }

  private buildUI(): void {
    const header = document.createElement("div");
    header.className = "pryma-bezier-header";

    const titleEl = document.createElement("span");
    titleEl.className = "pryma-bezier-title";
    titleEl.textContent = this.opts.title;

    this.lockBtn = document.createElement("button");
    this.lockBtn.type = "button";
    this.lockBtn.className = "pryma-btn-compact";
    this.lockBtn.textContent = this.locked ? "🔒" : "🔓";
    this.lockBtn.title = "Lock In/Out handles symmetrically";
    this.lockBtn.classList.toggle("is-active", this.locked);
    this.lockBtn.addEventListener("click", () => {
      this.locked = !this.locked;
      this.lockBtn.textContent = this.locked ? "🔒" : "🔓";
      this.lockBtn.classList.toggle("is-active", this.locked);
      if (this.locked) {
        this.inEase = { ...this.outEase };
        this.emitChange();
      }
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "pryma-btn-compact";
    delBtn.textContent = "Del";
    delBtn.title = "Delete Keyframe";
    delBtn.addEventListener("click", () => {
      this.opts.onDelete();
      this.close();
    });

    header.append(titleEl, this.lockBtn, delBtn);

    // SVG Canvas (viewBox 0..140 x 0..120; unit box x:[15..125], y:[95..25])
    this.svgEl = document.createElementNS(SVG_NS, "svg");
    this.svgEl.setAttribute("viewBox", "0 0 140 120");
    this.svgEl.setAttribute("class", "pryma-bezier-svg");

    const box = document.createElementNS(SVG_NS, "rect");
    box.setAttribute("x", "15");
    box.setAttribute("y", "25");
    box.setAttribute("width", "110");
    box.setAttribute("height", "70");
    box.setAttribute("class", "pryma-bezier-box");

    const diag = document.createElementNS(SVG_NS, "line");
    diag.setAttribute("x1", "15");
    diag.setAttribute("y1", "95");
    diag.setAttribute("x2", "125");
    diag.setAttribute("y2", "25");
    diag.setAttribute("class", "pryma-bezier-diag");

    this.handle1LineEl = document.createElementNS(SVG_NS, "line");
    this.handle1LineEl.setAttribute("class", "pryma-bezier-handle-line is-out");

    this.handle2LineEl = document.createElementNS(SVG_NS, "line");
    this.handle2LineEl.setAttribute("class", "pryma-bezier-handle-line is-in");

    this.curvePathEl = document.createElementNS(SVG_NS, "path");
    this.curvePathEl.setAttribute("class", "pryma-bezier-path");

    this.handle1DotEl = document.createElementNS(SVG_NS, "circle");
    this.handle1DotEl.setAttribute("r", "5");
    this.handle1DotEl.setAttribute("class", "pryma-bezier-handle-dot is-out");

    this.handle2DotEl = document.createElementNS(SVG_NS, "circle");
    this.handle2DotEl.setAttribute("r", "5");
    this.handle2DotEl.setAttribute("class", "pryma-bezier-handle-dot is-in");

    this.svgEl.append(
      box,
      diag,
      this.handle1LineEl,
      this.handle2LineEl,
      this.curvePathEl,
      this.handle1DotEl,
      this.handle2DotEl
    );

    this.bindHandleDrag(this.handle1DotEl, "out");
    this.bindHandleDrag(this.handle2DotEl, "in");

    // Mode selectors for Out and In
    const modesRow = document.createElement("div");
    modesRow.className = "pryma-bezier-modes";
    modesRow.append(
      this.buildModeGroup("Out", this.outModeBtns, (t) => {
        this.outEase = createDefaultEaseSide(t);
        if (this.locked) this.inEase = { ...this.outEase };
        this.emitChange();
      }),
      this.buildModeGroup("In", this.inModeBtns, (t) => {
        this.inEase = createDefaultEaseSide(t);
        if (this.locked) this.outEase = { ...this.inEase };
        this.emitChange();
      })
    );

    // Quick presets
    const presetsRow = document.createElement("div");
    presetsRow.className = "pryma-bezier-presets";
    const addPreset = (label: string, outE: TimelineEaseSide, inE: TimelineEaseSide) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = label;
      btn.addEventListener("click", () => {
        this.outEase = { ...outE };
        this.inEase = { ...inE };
        this.emitChange();
      });
      presetsRow.appendChild(btn);
    };
    addPreset("Lin", createDefaultEaseSide("linear"), createDefaultEaseSide("linear"));
    addPreset("Ease", { type: "bezier", x: 0.42, y: 0 }, { type: "bezier", x: 0.42, y: 0 });
    addPreset("Out", { type: "bezier", x: 0.16, y: 0 }, { type: "bezier", x: 0.55, y: 0 });
    addPreset("Over", { type: "bezier", x: 0.35, y: -0.28 }, { type: "bezier", x: 0.35, y: -0.28 });
    addPreset("Hold", createDefaultEaseSide("hold"), createDefaultEaseSide("linear"));

    this.readoutEl = document.createElement("div");
    this.readoutEl.className = "pryma-bezier-readout";

    this.el.append(header, this.svgEl, modesRow, presetsRow, this.readoutEl);
  }

  private buildModeGroup(
    label: string,
    map: Map<TimelineEaseType, HTMLButtonElement>,
    onPick: (t: TimelineEaseType) => void
  ): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "pryma-bezier-mode-group";
    const lbl = document.createElement("span");
    lbl.className = "pryma-bezier-mode-lbl";
    lbl.textContent = label;
    wrap.appendChild(lbl);

    const modes: Array<[TimelineEaseType, string]> = [
      ["linear", "Lin"],
      ["bezier", "Bez"],
      ["hold", "Hold"],
    ];
    for (const [type, text] of modes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = text;
      btn.addEventListener("click", () => onPick(type));
      map.set(type, btn);
      wrap.appendChild(btn);
    }
    return wrap;
  }

  private bindHandleDrag(dot: SVGCircleElement, side: "out" | "in"): void {
    dot.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const onMove = (ev: PointerEvent) => {
        const rect = this.svgEl.getBoundingClientRect();
        const svgX = ((ev.clientX - rect.left) / rect.width) * 140;
        const svgY = ((ev.clientY - rect.top) / rect.height) * 120;
        const normX = Math.max(0.02, Math.min(0.98, (svgX - 15) / 110));
        const normY = Math.max(-0.5, Math.min(1.5, (95 - svgY) / 70));

        if (side === "out") {
          this.outEase = { type: "bezier", x: normX, y: normY };
          if (this.locked) {
            this.inEase = { ...this.outEase };
          }
        } else {
          const inX = Math.max(0.02, Math.min(0.98, 1 - normX));
          const inY = Math.max(-0.5, Math.min(1.5, 1 - normY));
          this.inEase = { type: "bezier", x: inX, y: inY };
          if (this.locked) {
            this.outEase = { ...this.inEase };
          }
        }
        this.emitChange();
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
  }

  private emitChange(): void {
    this.renderCurve();
    this.opts.onChange({ ...this.outEase }, { ...this.inEase });
  }

  private renderCurve(): void {
    const toSvgX = (nx: number) => 15 + nx * 110;
    const toSvgY = (ny: number) => 95 - ny * 70;

    // Sample curve cleanly for all ease types including hold & overshoot
    const pts: string[] = [];
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = sampleCubicBezierEase(t, this.outEase, this.inEase);
      pts.push(`${i === 0 ? "M" : "L"}${toSvgX(t).toFixed(1)},${toSvgY(y).toFixed(1)}`);
    }
    this.curvePathEl.setAttribute("d", pts.join(" "));

    const showOut = this.outEase.type === "bezier";
    const showIn = this.inEase.type === "bezier" && this.outEase.type !== "hold";

    this.handle1DotEl.style.display = showOut ? "" : "none";
    this.handle1LineEl.style.display = showOut ? "" : "none";
    if (showOut) {
      const hx = toSvgX(this.outEase.x);
      const hy = toSvgY(this.outEase.y);
      this.handle1DotEl.setAttribute("cx", String(hx));
      this.handle1DotEl.setAttribute("cy", String(hy));
      this.handle1LineEl.setAttribute("x1", "15");
      this.handle1LineEl.setAttribute("y1", "95");
      this.handle1LineEl.setAttribute("x2", String(hx));
      this.handle1LineEl.setAttribute("y2", String(hy));
    }

    this.handle2DotEl.style.display = showIn ? "" : "none";
    this.handle2LineEl.style.display = showIn ? "" : "none";
    if (showIn) {
      const hx = toSvgX(1 - this.inEase.x);
      const hy = toSvgY(1 - this.inEase.y);
      this.handle2DotEl.setAttribute("cx", String(hx));
      this.handle2DotEl.setAttribute("cy", String(hy));
      this.handle2LineEl.setAttribute("x1", "125");
      this.handle2LineEl.setAttribute("y1", "25");
      this.handle2LineEl.setAttribute("x2", String(hx));
      this.handle2LineEl.setAttribute("y2", String(hy));
    }

    for (const [type, btn] of this.outModeBtns) {
      btn.classList.toggle("is-active", this.outEase.type === type);
    }
    for (const [type, btn] of this.inModeBtns) {
      btn.classList.toggle("is-active", this.inEase.type === type);
    }

    this.readoutEl.textContent = `Out (${this.outEase.x.toFixed(2)}, ${this.outEase.y.toFixed(2)})  In (${this.inEase.x.toFixed(2)}, ${this.inEase.y.toFixed(2)})`;
  }
}
