import {
  clamp,
  packedToHex,
  setIcon,
  type PackedColor,
  type PrymaHub,
  type PrymaModule,
} from "../../core";
import {
  buildFractalPaletteGraph,
  computeBridgeColor,
  extractColorFrequencies,
  type PaletteEdge,
  type PaletteGraph,
  type PaletteNode,
  type PaletteScanScope,
  type VirtualPaletteColor,
} from "./paletteGraph";

const SVG_NS = "http://www.w3.org/2000/svg";
const STORAGE_PREFS_KEY = "pryma:dynamic-palette-prefs";
const REFRESH_DEBOUNCE_MS = 140;
const DRAG_THRESHOLD_PX = 4;

interface SavedPrefs {
  visible: boolean;
  scope: PaletteScanScope;
  /** Optional anchored center position within the viewport host (px). */
  anchorX: number | null;
  anchorY: number | null;
}

interface DocPaletteMemory {
  virtualColors: Map<PackedColor, VirtualPaletteColor>;
  pinnedPositions: Map<PackedColor, { x: number; y: number }>;
  lastPositions: Map<PackedColor, { x: number; y: number }>;
}

interface AnimatedPos {
  x: number;
  y: number;
  r: number;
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
 * Computes a clean straight radial segment between two concentric nodes so
 * hue ramps align calmly without wiggly crossing curves.
 */
function computeLinePath(
  ax: number,
  ay: number,
  bx: number,
  by: number
): { d: string; mx: number; my: number } {
  return {
    d: `M ${ax.toFixed(1)} ${ay.toFixed(1)} L ${bx.toFixed(1)} ${by.toFixed(1)}`,
    mx: (ax + bx) * 0.5,
    my: (ay + by) * 0.5,
  };
}

/**
 * Live Dynamic Palette module: automatically analyzes the artwork, discovers
 * OKLCH color ramps, sizes nodes by pixel frequency, and floats an interactive
 * fractal constellation directly inside the viewport.
 */
export class DynamicPaletteModule implements PrymaModule {
  readonly id = "mod-dynamic-palette";

  private hub!: PrymaHub;
  private fabBtn!: HTMLButtonElement;
  private overlayEl!: HTMLDivElement;
  private svgEl!: SVGSVGElement;
  private defsEl!: SVGDefsElement;
  private edgesLayerEl!: SVGGElement;
  private nodesLayerEl!: SVGGElement;
  private edgeAddLayerEl!: SVGGElement;
  private pillEl!: HTMLDivElement;
  private scopeBtn!: HTMLButtonElement;
  private countBadgeEl!: HTMLSpanElement;
  private resetBtn!: HTMLButtonElement;
  private tooltipEl!: HTMLDivElement;

  private prefs: SavedPrefs = {
    visible: true,
    scope: "composite",
    anchorX: null,
    anchorY: null,
  };

  private readonly docMemory = new Map<string, DocPaletteMemory>();
  private readonly animatedPos = new Map<PackedColor, AnimatedPos>();
  private readonly nodeEls = new Map<
    PackedColor,
    {
      group: SVGGElement;
      primaryRing: SVGCircleElement;
      secondaryRing: SVGCircleElement;
      circle: SVGCircleElement;
    }
  >();
  private readonly edgeEls = new Map<
    string,
    {
      hit: SVGPathElement;
      line: SVGPathElement;
      grad: SVGLinearGradientElement;
      stopA: SVGStopElement;
      stopB: SVGStopElement;
      seed: number;
      from: PackedColor;
      to: PackedColor;
      midColor: PackedColor;
    }
  >();
  private addBtnGroup: SVGGElement | null = null;
  private addBtnCircle: SVGCircleElement | null = null;
  private hoveredEdgeId: string | null = null;

  private currentGraph: PaletteGraph | null = null;
  private scanScratch: Uint32Array | undefined;
  private refreshTimer: number | null = null;
  private animRaf = 0;
  private isPlayingTimeline = false;
  private isDrawingStroke = false;
  private needsRefreshAfterStroke = false;
  private activeDocId: string | null = null;

  private clusterCenterX = 160;
  private clusterCenterY = 0;
  private hasInitializedPosition = false;

  private draggingCluster: {
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null = null;

  private draggingNode: {
    pointerId: number;
    color: PackedColor;
    startX: number;
    startY: number;
    originNodeX: number;
    originNodeY: number;
    moved: boolean;
  } | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.loadPrefs();
    this.mountUI();
    this.bindEvents();
    this.syncVisibilityUI();
    this.scheduleRefresh(0);
  }

  dispose(): void {
    if (this.refreshTimer !== null) {
      window.clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.animRaf) {
      cancelAnimationFrame(this.animRaf);
      this.animRaf = 0;
    }
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.fabBtn?.remove();
    this.overlayEl?.remove();
    this.nodeEls.clear();
    this.edgeEls.clear();
    this.animatedPos.clear();
    this.docMemory.clear();
  }

  private getDocMemory(docId: string): DocPaletteMemory {
    let mem = this.docMemory.get(docId);
    if (!mem) {
      mem = {
        virtualColors: new Map(),
        pinnedPositions: new Map(),
        lastPositions: new Map(),
      };
      this.docMemory.set(docId, mem);
    }
    return mem;
  }

  private mountUI(): void {
    // Bottom-left toggle FAB aligned beside the Timeline FAB.
    this.fabBtn = document.createElement("button");
    this.fabBtn.type = "button";
    this.fabBtn.className = "pryma-ruler-fab pryma-dp-fab";
    this.fabBtn.title = "Toggle Dynamic Palette";
    setIcon(this.fabBtn, "dynamicPalette", { size: 18, strokeWidth: 1.75 });
    this.fabBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.fabBtn.addEventListener("click", () => {
      this.prefs.visible = !this.prefs.visible;
      this.savePrefs();
      this.syncVisibilityUI();
      if (this.prefs.visible) {
        this.scheduleRefresh(0);
      }
    });

    // Transparent floating overlay hosting the fractal SVG constellation.
    this.overlayEl = document.createElement("div");
    this.overlayEl.className = "pryma-dp-overlay";

    this.svgEl = createSvgEl("svg", {
      class: "pryma-dp-svg",
      overflow: "visible",
    });
    this.defsEl = createSvgEl("defs");
    this.edgesLayerEl = createSvgEl("g", { class: "pryma-dp-edges" });
    this.nodesLayerEl = createSvgEl("g", { class: "pryma-dp-nodes" });
    this.edgeAddLayerEl = createSvgEl("g", { class: "pryma-dp-edge-add" });
    this.svgEl.append(
      this.defsEl,
      this.edgesLayerEl,
      this.nodesLayerEl,
      this.edgeAddLayerEl
    );

    // Compact hover-friendly floating control pill anchored below the cluster.
    this.pillEl = document.createElement("div");
    this.pillEl.className = "pryma-dp-pill";
    this.pillEl.title = "Drag to move Dynamic Palette";
    this.pillEl.addEventListener("pointerdown", (e) => this.onClusterPointerDown(e));
    this.pillEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    const grip = document.createElement("span");
    grip.className = "pryma-dp-grip";
    grip.textContent = "⋮⋮";

    this.scopeBtn = document.createElement("button");
    this.scopeBtn.type = "button";
    this.scopeBtn.className = "pryma-dp-scope-btn";
    this.scopeBtn.title = "Switch scan scope: Composite / Active Layer";
    this.scopeBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.scopeBtn.addEventListener("click", () => {
      this.prefs.scope = this.prefs.scope === "composite" ? "layer" : "composite";
      this.savePrefs();
      this.syncScopeLabel();
      this.scheduleRefresh(0);
    });

    this.countBadgeEl = document.createElement("span");
    this.countBadgeEl.className = "pryma-dp-count";
    this.countBadgeEl.textContent = "0";

    this.resetBtn = document.createElement("button");
    this.resetBtn.type = "button";
    this.resetBtn.className = "pryma-dp-reset-btn";
    this.resetBtn.title = "Reset auto layout";
    setIcon(this.resetBtn, "undo", { size: 12, strokeWidth: 2 });
    this.resetBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.resetBtn.addEventListener("click", () => this.resetLayout());

    this.pillEl.append(grip, this.scopeBtn, this.countBadgeEl, this.resetBtn);

    this.tooltipEl = document.createElement("div");
    this.tooltipEl.className = "pryma-dp-tooltip";

    this.overlayEl.append(this.svgEl, this.pillEl, this.tooltipEl);

    this.hub.ui.viewport.append(this.fabBtn, this.overlayEl);

    this.syncScopeLabel();
    this.ensureAddButton();

    this.resizeObserver = new ResizeObserver(() => {
      this.clampClusterToViewport();
      this.applyOverlayPosition();
    });
    this.resizeObserver.observe(this.hub.ui.viewport);
  }

  private ensureAddButton(): void {
    const g = createSvgEl("g", { class: "pryma-dp-add-btn" });
    const bg = createSvgEl("circle", { r: 9 });
    const lineH = createSvgEl("line", { x1: -3.5, y1: 0, x2: 3.5, y2: 0 });
    const lineV = createSvgEl("line", { x1: 0, y1: -3.5, x2: 0, y2: 3.5 });
    g.append(bg, lineH, lineV);

    g.addEventListener("pointerenter", () => {
      if (this.hoveredEdgeId) {
        g.classList.add("is-visible");
      }
    });
    g.addEventListener("pointerleave", () => {
      this.hideEdgeAddButton();
    });
    g.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (e.button === 0 && this.hoveredEdgeId) {
        this.insertBridgeOnEdge(this.hoveredEdgeId);
      }
    });

    this.edgeAddLayerEl.appendChild(g);
    this.addBtnGroup = g;
    this.addBtnCircle = bg;
  }

  private bindEvents(): void {
    const schedule = (delay = REFRESH_DEBOUNCE_MS) => this.scheduleRefresh(delay);

    this.unsubscribers.push(
      this.hub.events.on("document:created", () => {
        this.activeDocId = null;
        this.animatedPos.clear();
        this.clearSvgGraph();
        schedule(0);
      }),
      this.hub.events.on("tabs:changed", () => {
        this.activeDocId = null;
        this.animatedPos.clear();
        this.clearSvgGraph();
        this.syncVisibilityUI();
        schedule(0);
      }),
      this.hub.events.on("document:dirty", () => {
        if (this.isPlayingTimeline) return;
        if (this.isDrawingStroke) {
          this.needsRefreshAfterStroke = true;
          return;
        }
        schedule();
      }),
      this.hub.events.on("history:changed", () => schedule(40)),
      this.hub.events.on("layer:selected", () => {
        if (this.prefs.scope === "layer") schedule(20);
      }),
      this.hub.events.on("layer:updated", () => schedule(60)),
      this.hub.events.on("layer:added", () => schedule(60)),
      this.hub.events.on("layer:removed", () => schedule(60)),
      this.hub.events.on("layer:reordered", () => schedule(60)),
      this.hub.events.on("timeline:frame-changed", () => {
        if (!this.isPlayingTimeline && this.prefs.scope === "composite") schedule(80);
      }),
      this.hub.events.on("timeline:playback-changed", ({ playing }) => {
        this.isPlayingTimeline = playing;
        if (!playing) schedule(0);
      }),
      this.hub.events.on("color:changed", () => this.syncActiveColorRings()),
      this.hub.events.on("viewport:pointerdown", () => {
        this.isDrawingStroke = true;
        this.overlayEl.classList.add("is-drawing");
        this.hideTooltip();
        this.hideEdgeAddButton();
      }),
      this.hub.events.on("viewport:pointerup", () => {
        if (this.isDrawingStroke) {
          this.isDrawingStroke = false;
          this.overlayEl.classList.remove("is-drawing");
          if (this.needsRefreshAfterStroke) {
            this.needsRefreshAfterStroke = false;
            schedule(40);
          }
        }
      })
    );

    const onPointerMove = (e: PointerEvent) => {
      if (this.draggingCluster && e.pointerId === this.draggingCluster.pointerId) {
        const dx = e.clientX - this.draggingCluster.startX;
        const dy = e.clientY - this.draggingCluster.startY;
        this.clusterCenterX = this.draggingCluster.originX + dx;
        this.clusterCenterY = this.draggingCluster.originY + dy;
        this.clampClusterToViewport();
        this.applyOverlayPosition();
      } else if (this.draggingNode && e.pointerId === this.draggingNode.pointerId) {
        const dx = e.clientX - this.draggingNode.startX;
        const dy = e.clientY - this.draggingNode.startY;
        if (!this.draggingNode.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
          this.draggingNode.moved = true;
        }
        if (this.draggingNode.moved) {
          const nx = this.draggingNode.originNodeX + dx;
          const ny = this.draggingNode.originNodeY + dy;
          const node = this.currentGraph?.nodes.find(
            (n) => n.color === this.draggingNode?.color
          );
          if (node) {
            node.x = nx;
            node.y = ny;
            node.pinned = true;
          }
          const anim = this.animatedPos.get(this.draggingNode.color);
          if (anim) {
            anim.x = nx;
            anim.y = ny;
          }
          if (this.activeDocId) {
            const mem = this.getDocMemory(this.activeDocId);
            mem.pinnedPositions.set(this.draggingNode.color, { x: nx, y: ny });
            mem.lastPositions.set(this.draggingNode.color, { x: nx, y: ny });
          }
          this.updateSvgPositions();
          this.hideTooltip();
        }
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (this.draggingCluster && e.pointerId === this.draggingCluster.pointerId) {
        this.draggingCluster = null;
        this.prefs.anchorX = this.clusterCenterX;
        this.prefs.anchorY = this.clusterCenterY;
        this.savePrefs();
        this.pillEl.classList.remove("is-dragging");
      }
      if (this.draggingNode && e.pointerId === this.draggingNode.pointerId) {
        const drag = this.draggingNode;
        this.draggingNode = null;
        if (!drag.moved) {
          this.handleNodeClick(drag.color);
        }
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    this.unsubscribers.push(() => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    });
  }

  private onClusterPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    this.draggingCluster = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: this.clusterCenterX,
      originY: this.clusterCenterY,
    };
    this.pillEl.classList.add("is-dragging");
  }

  private handleNodeClick(color: PackedColor): void {
    this.hub.doc.setPrimaryColor(color);
    this.syncActiveColorRings();
  }

  private handleNodeRightClick(color: PackedColor): void {
    if (!this.activeDocId) return;
    const mem = this.getDocMemory(this.activeDocId);
    if (mem.virtualColors.has(color)) {
      mem.virtualColors.delete(color);
      mem.pinnedPositions.delete(color);
      this.hideTooltip();
      this.scheduleRefresh(0);
    } else {
      this.hub.doc.setSecondaryColor(color);
      this.syncActiveColorRings();
    }
  }

  private insertBridgeOnEdge(edgeId: string): void {
    if (!this.activeDocId || !this.currentGraph) return;
    const edge = this.currentGraph.edges.find((e) => e.id === edgeId);
    if (!edge) return;

    const mem = this.getDocMemory(this.activeDocId);
    const bridgeColor = computeBridgeColor(edge.from, edge.to);

    // If the exact midpoint already exists, simply select it.
    const existing = this.currentGraph.nodes.find((n) => n.color === bridgeColor);
    if (existing) {
      this.hub.doc.setPrimaryColor(bridgeColor);
      this.syncActiveColorRings();
      this.hideEdgeAddButton();
      return;
    }

    const fromPos = this.animatedPos.get(edge.from);
    const toPos = this.animatedPos.get(edge.to);
    if (fromPos && toPos) {
      const mx = (fromPos.x + toPos.x) * 0.5;
      const my = (fromPos.y + toPos.y) * 0.5;
      // Seed at the exact click position so the node blossoms out smoothly.
      this.animatedPos.set(bridgeColor, { x: mx, y: my, r: 4 });
      mem.lastPositions.set(bridgeColor, { x: mx, y: my });
    }

    mem.virtualColors.set(bridgeColor, {
      color: bridgeColor,
      links: [edge.from, edge.to],
    });

    this.hideEdgeAddButton();
    this.hub.doc.setPrimaryColor(bridgeColor);
    this.scheduleRefresh(0);
  }

  private resetLayout(): void {
    if (!this.activeDocId) return;
    const mem = this.getDocMemory(this.activeDocId);
    mem.pinnedPositions.clear();
    mem.lastPositions.clear();
    this.prefs.anchorX = null;
    this.prefs.anchorY = null;
    this.hasInitializedPosition = false;
    this.savePrefs();
    this.scheduleRefresh(0);
  }

  private syncScopeLabel(): void {
    this.scopeBtn.textContent = this.prefs.scope === "composite" ? "Comp" : "Layer";
  }

  private syncVisibilityUI(): void {
    const hasDoc = this.hub.doc.hasActiveDocument();
    const show = this.prefs.visible && hasDoc;
    this.fabBtn.classList.toggle("is-active", this.prefs.visible);
    this.overlayEl.classList.toggle("is-hidden", !show);
    if (!show) {
      this.hideTooltip();
      this.hideEdgeAddButton();
    }
  }

  private scheduleRefresh(delay = REFRESH_DEBOUNCE_MS): void {
    if (this.refreshTimer !== null) {
      window.clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      this.refreshGraph();
    }, delay);
  }

  private refreshGraph(): void {
    if (!this.prefs.visible || !this.hub.doc.hasActiveDocument()) {
      this.syncVisibilityUI();
      return;
    }

    const state = this.hub.doc.getState();
    this.activeDocId = state.id;
    const mem = this.getDocMemory(state.id);

    const needed = state.width * state.height;
    if (!this.scanScratch || this.scanScratch.length !== needed) {
      this.scanScratch = new Uint32Array(needed);
    }

    const scan = extractColorFrequencies(state, this.prefs.scope, this.scanScratch);
    const graph = buildFractalPaletteGraph(
      scan,
      mem.virtualColors,
      mem.pinnedPositions,
      mem.lastPositions
    );

    // Promote virtual bridges to real colors the moment they appear on the canvas.
    for (const promoted of graph.promotedColors) {
      mem.virtualColors.delete(promoted);
    }

    for (const node of graph.nodes) {
      mem.lastPositions.set(node.color, { x: node.x, y: node.y });
      if (!this.animatedPos.has(node.color)) {
        this.animatedPos.set(node.color, { x: node.x, y: node.y, r: node.radius * 0.5 });
      }
    }

    this.currentGraph = graph;
    this.overlayEl.classList.toggle("is-empty", graph.nodes.length === 0);

    if (graph.clustered) {
      this.countBadgeEl.textContent = `${graph.nodes.length}/${graph.totalUniqueColors}`;
      this.countBadgeEl.title = `Showing ${graph.nodes.length} clustered tones out of ${graph.totalUniqueColors} unique colors`;
    } else {
      const usedCount = graph.nodes.filter((n) => n.kind === "used").length;
      const draftCount = graph.nodes.length - usedCount;
      this.countBadgeEl.textContent =
        draftCount > 0 ? `${usedCount}+${draftCount}` : String(usedCount);
      this.countBadgeEl.title =
        draftCount > 0
          ? `${usedCount} canvas colors, ${draftCount} draft bridges`
          : `${usedCount} canvas colors`;
    }

    if (!this.hasInitializedPosition) {
      this.initClusterPosition();
      this.hasInitializedPosition = true;
    }

    this.reconcileSvgDom(graph);
    this.syncActiveColorRings();
    this.clampClusterToViewport();
    this.applyOverlayPosition();
    this.startTransitionLoop();
    this.syncVisibilityUI();
  }

  private initClusterPosition(): void {
    const rect = this.hub.ui.viewport.getBoundingClientRect();
    const w = rect.width || 800;
    const h = rect.height || 600;
    if (this.prefs.anchorX !== null && this.prefs.anchorY !== null) {
      this.clusterCenterX = this.prefs.anchorX;
      this.clusterCenterY = this.prefs.anchorY;
    } else {
      // Float naturally on the lower-left pasteboard side, away from Color HUD & Tools.
      this.clusterCenterX = clamp(w * 0.16, 130, 210);
      this.clusterCenterY = clamp(h * 0.62, 180, h - 130);
    }
    this.clampClusterToViewport();
  }

  private clampClusterToViewport(): void {
    const rect = this.hub.ui.viewport.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const padX = 88;
    const padTop = 74;
    const padBottom = 64;
    this.clusterCenterX = clamp(
      this.clusterCenterX,
      padX,
      Math.max(padX, rect.width - padX)
    );
    this.clusterCenterY = clamp(
      this.clusterCenterY,
      padTop,
      Math.max(padTop, rect.height - padBottom)
    );
  }

  private applyOverlayPosition(): void {
    this.overlayEl.style.left = `${Math.round(this.clusterCenterX)}px`;
    this.overlayEl.style.top = `${Math.round(this.clusterCenterY)}px`;

    // Keep the compact pill tucked right underneath the lowest ball.
    const bottomY = this.currentGraph ? this.currentGraph.bounds.maxY + 14 : 40;
    this.pillEl.style.top = `${Math.round(clamp(bottomY, 26, 220))}px`;
  }

  private clearSvgGraph(): void {
    this.defsEl.innerHTML = "";
    this.edgesLayerEl.innerHTML = "";
    this.nodesLayerEl.innerHTML = "";
    this.nodeEls.clear();
    this.edgeEls.clear();
    this.hideEdgeAddButton();
    this.hideTooltip();
  }

  private reconcileSvgDom(graph: PaletteGraph): void {
    // 1. Edges
    const nextEdgeIds = new Set(graph.edges.map((e) => e.id));
    for (const [id, entry] of this.edgeEls) {
      if (!nextEdgeIds.has(id)) {
        entry.hit.remove();
        entry.line.remove();
        entry.grad.remove();
        this.edgeEls.delete(id);
      }
    }

    graph.edges.forEach((edge: PaletteEdge, index: number) => {
      let entry = this.edgeEls.get(edge.id);
      const fromHex = packedToHex(edge.from);
      const toHex = packedToHex(edge.to);
      if (!entry) {
        const gradId = `pryma-dp-grad-${edge.from.toString(16)}-${edge.to.toString(16)}`;
        const grad = createSvgEl("linearGradient", {
          id: gradId,
          gradientUnits: "userSpaceOnUse",
        });
        const stopA = createSvgEl("stop", {
          offset: "0%",
          "stop-color": fromHex,
          "stop-opacity": 0.9,
        });
        const stopB = createSvgEl("stop", {
          offset: "100%",
          "stop-color": toHex,
          "stop-opacity": 0.9,
        });
        grad.append(stopA, stopB);
        this.defsEl.appendChild(grad);

        const line = createSvgEl("path", {
          class: edge.kind === "manual" ? "pryma-dp-edge is-manual" : "pryma-dp-edge",
          stroke: `url(#${gradId})`,
        });

        const hit = createSvgEl("path", { class: "pryma-dp-edge-hit" });
        hit.addEventListener("pointerenter", () => this.showEdgeAddButton(edge.id));
        hit.addEventListener("pointerleave", (e) => {
          const related = e.relatedTarget as Element | null;
          if (related && this.addBtnGroup?.contains(related)) return;
          this.hideEdgeAddButton();
        });
        hit.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          if (e.button === 0) {
            this.insertBridgeOnEdge(edge.id);
          }
        });

        this.edgesLayerEl.append(line, hit);
        entry = {
          hit,
          line,
          grad,
          stopA,
          stopB,
          seed: index,
          from: edge.from,
          to: edge.to,
          midColor: edge.midColor,
        };
        this.edgeEls.set(edge.id, entry);
      } else {
        entry.seed = index;
        entry.midColor = edge.midColor;
        entry.line.classList.toggle("is-manual", edge.kind === "manual");
      }
    });

    // 2. Nodes
    const nextColors = new Set(graph.nodes.map((n) => n.color));
    for (const [color, entry] of this.nodeEls) {
      if (!nextColors.has(color)) {
        entry.group.remove();
        this.nodeEls.delete(color);
        this.animatedPos.delete(color);
      }
    }

    for (const node of graph.nodes) {
      let entry = this.nodeEls.get(node.color);
      if (!entry) {
        const group = createSvgEl("g", { class: "pryma-dp-node" });
        const secondaryRing = createSvgEl("circle", {
          class: "pryma-dp-ring pryma-dp-ring-secondary",
        });
        const primaryRing = createSvgEl("circle", {
          class: "pryma-dp-ring pryma-dp-ring-primary",
        });
        const circle = createSvgEl("circle", {
          class: "pryma-dp-circle",
          fill: node.hex,
        });
        group.append(secondaryRing, primaryRing, circle);

        group.addEventListener("pointerenter", () => {
          group.classList.add("is-hovered");
          const liveNode = this.currentGraph?.nodes.find((n) => n.color === node.color);
          if (liveNode) this.showTooltip(liveNode);
        });
        group.addEventListener("pointerleave", () => {
          group.classList.remove("is-hovered");
          this.hideTooltip();
        });
        group.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          e.preventDefault();
          if (e.button === 2) {
            this.handleNodeRightClick(node.color);
            return;
          }
          if (e.button !== 0) return;
          const liveNode = this.currentGraph?.nodes.find((n) => n.color === node.color);
          if (!liveNode) return;
          this.draggingNode = {
            pointerId: e.pointerId,
            color: node.color,
            startX: e.clientX,
            startY: e.clientY,
            originNodeX: liveNode.x,
            originNodeY: liveNode.y,
            moved: false,
          };
        });
        group.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
        });

        this.nodesLayerEl.appendChild(group);
        entry = { group, primaryRing, secondaryRing, circle };
        this.nodeEls.set(node.color, entry);
      }
      entry.group.classList.toggle("is-virtual", node.kind === "virtual");
      entry.group.classList.toggle("is-pinned", node.pinned);
      entry.circle.setAttribute("fill", node.hex);
    }

    this.updateSvgPositions();
  }

  private syncActiveColorRings(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const { primaryColor, secondaryColor } = this.hub.doc.getState();
    const pOpaque = (primaryColor | 0xff000000) >>> 0;
    const sOpaque = (secondaryColor | 0xff000000) >>> 0;

    for (const [color, entry] of this.nodeEls) {
      entry.group.classList.toggle("is-primary", color === pOpaque);
      entry.group.classList.toggle(
        "is-secondary",
        color === sOpaque && color !== pOpaque
      );
    }
  }

  private startTransitionLoop(): void {
    if (this.animRaf) return;
    const step = () => {
      this.animRaf = 0;
      if (!this.currentGraph) return;

      let moving = false;
      const lerp = 0.24;

      for (const node of this.currentGraph.nodes) {
        let cur = this.animatedPos.get(node.color);
        if (!cur) {
          cur = { x: node.x, y: node.y, r: node.radius };
          this.animatedPos.set(node.color, cur);
        }
        const dx = node.x - cur.x;
        const dy = node.y - cur.y;
        const dr = node.radius - cur.r;
        if (Math.abs(dx) > 0.2 || Math.abs(dy) > 0.2 || Math.abs(dr) > 0.1) {
          cur.x += dx * lerp;
          cur.y += dy * lerp;
          cur.r += dr * lerp;
          moving = true;
        } else {
          cur.x = node.x;
          cur.y = node.y;
          cur.r = node.radius;
        }
      }

      this.updateSvgPositions();
      if (moving) {
        this.animRaf = requestAnimationFrame(step);
      }
    };
    this.animRaf = requestAnimationFrame(step);
  }

  private updateSvgPositions(): void {
    if (!this.currentGraph) return;

    for (const node of this.currentGraph.nodes) {
      const entry = this.nodeEls.get(node.color);
      const pos = this.animatedPos.get(node.color);
      if (!entry || !pos) continue;
      entry.group.setAttribute(
        "transform",
        `translate(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)})`
      );
      entry.circle.setAttribute("r", pos.r.toFixed(1));
      entry.primaryRing.setAttribute("r", (pos.r + 3.2).toFixed(1));
      entry.secondaryRing.setAttribute("r", (pos.r + 2.8).toFixed(1));
    }

    for (const [id, entry] of this.edgeEls) {
      const a = this.animatedPos.get(entry.from);
      const b = this.animatedPos.get(entry.to);
      if (!a || !b) continue;
      entry.grad.setAttribute("x1", a.x.toFixed(1));
      entry.grad.setAttribute("y1", a.y.toFixed(1));
      entry.grad.setAttribute("x2", b.x.toFixed(1));
      entry.grad.setAttribute("y2", b.y.toFixed(1));

      const seg = computeLinePath(a.x, a.y, b.x, b.y);
      entry.line.setAttribute("d", seg.d);
      entry.hit.setAttribute("d", seg.d);

      if (this.hoveredEdgeId === id && this.addBtnGroup) {
        this.addBtnGroup.setAttribute(
          "transform",
          `translate(${seg.mx.toFixed(1)}, ${seg.my.toFixed(1)})`
        );
      }
    }
  }

  private showEdgeAddButton(edgeId: string): void {
    if (this.isDrawingStroke || this.draggingNode || this.draggingCluster) return;
    const entry = this.edgeEls.get(edgeId);
    if (!entry || !this.addBtnGroup || !this.addBtnCircle) return;
    const a = this.animatedPos.get(entry.from);
    const b = this.animatedPos.get(entry.to);
    if (!a || !b) return;

    this.hoveredEdgeId = edgeId;
    entry.line.classList.add("is-hovered");

    const seg = computeLinePath(a.x, a.y, b.x, b.y);
    this.addBtnGroup.setAttribute(
      "transform",
      `translate(${seg.mx.toFixed(1)}, ${seg.my.toFixed(1)})`
    );
    this.addBtnCircle.setAttribute("fill", packedToHex(entry.midColor));
    this.addBtnGroup.classList.add("is-visible");
  }

  private hideEdgeAddButton(): void {
    if (this.hoveredEdgeId) {
      this.edgeEls.get(this.hoveredEdgeId)?.line.classList.remove("is-hovered");
      this.hoveredEdgeId = null;
    }
    this.addBtnGroup?.classList.remove("is-visible");
  }

  private showTooltip(node: PaletteNode): void {
    if (this.draggingNode || this.draggingCluster) return;
    const pos = this.animatedPos.get(node.color);
    if (!pos) return;
    if (node.kind === "virtual") {
      this.tooltipEl.textContent = `Draft ${node.hex} · RMB remove`;
    } else {
      const pct = node.share * 100;
      const pctText = pct < 1 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
      this.tooltipEl.textContent = `${node.hex} · ${pctText}`;
    }
    this.tooltipEl.style.left = `${Math.round(pos.x)}px`;
    this.tooltipEl.style.top = `${Math.round(pos.y - pos.r - 10)}px`;
    this.tooltipEl.classList.add("is-visible");
  }

  private hideTooltip(): void {
    this.tooltipEl.classList.remove("is-visible");
  }

  private loadPrefs(): void {
    try {
      const raw = localStorage.getItem(STORAGE_PREFS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<SavedPrefs>;
      if (typeof parsed.visible === "boolean") this.prefs.visible = parsed.visible;
      if (parsed.scope === "composite" || parsed.scope === "layer") {
        this.prefs.scope = parsed.scope;
      }
      if (typeof parsed.anchorX === "number" && Number.isFinite(parsed.anchorX)) {
        this.prefs.anchorX = parsed.anchorX;
      }
      if (typeof parsed.anchorY === "number" && Number.isFinite(parsed.anchorY)) {
        this.prefs.anchorY = parsed.anchorY;
      }
    } catch {
      // Ignore storage errors
    }
  }

  private savePrefs(): void {
    try {
      localStorage.setItem(STORAGE_PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      // Ignore storage errors
    }
  }
}
