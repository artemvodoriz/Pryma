import {
  clamp,
  setIcon,
  type PackedColor,
  type PrymaHub,
  type PrymaModule,
} from "../../core";
import {
  extractColorFrequencies,
  type PaletteScanScope,
} from "./paletteGraph";
import {
  buildHexScene,
  getHexPolygonPoints,
  HEX_DRAW_RADIUS,
  type HexScene,
  type HexTile,
} from "./paletteHex";

const SVG_NS = "http://www.w3.org/2000/svg";
const STORAGE_PREFS_KEY = "pryma:dynamic-palette-prefs";
const REFRESH_DEBOUNCE_MS = 140;

interface SavedPrefs {
  visible: boolean;
  scope: PaletteScanScope;
  anchorX: number | null;
  anchorY: number | null;
}

interface AnimatedPos {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface TileDom {
  group: SVGGElement;
  poly: SVGPolygonElement;
  activeBack: SVGPolygonElement;
  activeFront: SVGPolygonElement;
  secondaryRing: SVGPolygonElement;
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
 * Compact Hexagonal Dynamic Palette module.
 * Packs artwork colors edge-to-edge into crisp geometric hex tiles with stable
 * color-family borders, tonal seam markers, and read-only hover adjacency X-ray.
 */
export class DynamicPaletteModule implements PrymaModule {
  readonly id = "mod-dynamic-palette";

  private hub!: PrymaHub;
  private fabBtn!: HTMLButtonElement;
  private overlayEl!: HTMLDivElement;
  private svgEl!: SVGSVGElement;
  private tilesLayerEl!: SVGGElement;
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

  private currentScene: HexScene | null = null;
  private readonly animated = new Map<PackedColor, AnimatedPos>();
  private readonly tileEls = new Map<PackedColor, TileDom>();
  private readonly tileData = new Map<PackedColor, HexTile>();

  private refreshTimer: number | null = null;
  private animRaf = 0;
  private isPlayingTimeline = false;
  private isDrawingStroke = false;
  private needsRefreshAfterStroke = false;

  private primaryOpaque: PackedColor | null = null;
  private secondaryOpaque: PackedColor | null = null;
  private hoveredColor: PackedColor | null = null;

  private clusterCenterX = 140;
  private clusterCenterY = 0;
  private hasInitializedPosition = false;

  private draggingCluster: {
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private classObserver: MutationObserver | null = null;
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
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.classObserver?.disconnect();
    this.classObserver = null;
    this.fabBtn?.remove();
    this.overlayEl?.remove();
    this.tileEls.clear();
    this.tileData.clear();
    this.animated.clear();
  }

  private mountUI(): void {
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
      if (this.prefs.visible) this.scheduleRefresh(0);
    });

    this.overlayEl = document.createElement("div");
    this.overlayEl.className = "pryma-dp-overlay";

    this.svgEl = createSvgEl("svg", {
      class: "pryma-dp-svg",
      overflow: "visible",
    });
    this.tilesLayerEl = createSvgEl("g", { class: "pryma-dp-tiles" });
    this.svgEl.append(this.tilesLayerEl);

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
    this.scopeBtn.title = "Switch scan scope: All Frames / Active Layer";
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
    this.resetBtn.title = "Reset position";
    setIcon(this.resetBtn, "undo", { size: 12, strokeWidth: 2 });
    this.resetBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.resetBtn.addEventListener("click", () => this.resetPosition());

    this.pillEl.append(grip, this.scopeBtn, this.countBadgeEl, this.resetBtn);

    this.tooltipEl = document.createElement("div");
    this.tooltipEl.className = "pryma-dp-tooltip";

    this.overlayEl.append(this.svgEl, this.pillEl, this.tooltipEl);
    this.hub.ui.viewport.append(this.fabBtn, this.overlayEl);

    this.syncScopeLabel();

    this.resizeObserver = new ResizeObserver(() => {
      this.reanchorAndClamp();
    });
    this.resizeObserver.observe(this.hub.ui.viewport);

    this.classObserver = new MutationObserver(() => {
      this.reanchorAndClamp();
    });
    this.classObserver.observe(this.hub.ui.viewport, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  private bindEvents(): void {
    const schedule = (delay = REFRESH_DEBOUNCE_MS) => this.scheduleRefresh(delay);

    this.unsubscribers.push(
      this.hub.events.on("document:created", () => {
        this.animated.clear();
        this.clearSvg();
        schedule(0);
      }),
      this.hub.events.on("tabs:changed", () => {
        this.animated.clear();
        this.clearSvg();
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
      this.hub.events.on("timeline:playback-changed", ({ playing }) => {
        this.isPlayingTimeline = playing;
        if (!playing) schedule(0);
      }),
      this.hub.events.on("color:changed", () => this.syncActiveColors()),
      this.hub.events.on("settings:handedness-changed", () => {
        requestAnimationFrame(() => this.reanchorAndClamp());
      }),
      this.hub.events.on("tool:changed", () => {
        requestAnimationFrame(() => this.reanchorAndClamp());
      }),
      this.hub.events.on("viewport:pointerdown", () => {
        this.isDrawingStroke = true;
        this.overlayEl.classList.add("is-drawing");
        this.clearHover();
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

  private resetPosition(): void {
    this.prefs.anchorX = null;
    this.prefs.anchorY = null;
    this.hasInitializedPosition = false;
    this.savePrefs();
    this.initClusterPosition();
    this.hasInitializedPosition = true;
    this.applyOverlayPosition();
  }

  private syncScopeLabel(): void {
    this.scopeBtn.textContent = this.prefs.scope === "composite" ? "All" : "Layer";
  }

  private syncVisibilityUI(): void {
    const show = this.prefs.visible && this.hub.doc.hasActiveDocument();
    this.fabBtn.classList.toggle("is-active", this.prefs.visible);
    this.overlayEl.classList.toggle("is-hidden", !show);
    if (!show) this.clearHover();
  }

  private scheduleRefresh(delay = REFRESH_DEBOUNCE_MS): void {
    if (this.refreshTimer !== null) {
      window.clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      this.refreshPalette();
    }, delay);
  }

  private refreshPalette(): void {
    if (!this.prefs.visible || !this.hub.doc.hasActiveDocument()) {
      this.syncVisibilityUI();
      return;
    }

    const state = this.hub.doc.getState();
    const scan = extractColorFrequencies(state, this.prefs.scope);
    const scene = buildHexScene(scan);
    this.currentScene = scene;

    this.tileData.clear();
    for (const t of scene.tiles) {
      this.tileData.set(t.color, t);
      if (!this.animated.has(t.color)) {
        this.animated.set(t.color, { x: t.x, y: t.y, vx: 0, vy: 0 });
      }
    }

    this.overlayEl.classList.toggle("is-empty", scene.tiles.length === 0);
    if (scan.clustered) {
      this.countBadgeEl.textContent = `${scene.tiles.length}/${scan.totalUniqueColors}`;
      this.countBadgeEl.title = `Showing ${scene.tiles.length} clustered tones out of ${scan.totalUniqueColors} unique colors`;
    } else {
      this.countBadgeEl.textContent = String(scene.tiles.length);
      this.countBadgeEl.title = `${scene.tiles.length} canvas colors`;
    }

    if (!this.hasInitializedPosition) {
      this.initClusterPosition();
      this.hasInitializedPosition = true;
    } else {
      this.reanchorToPrefs();
      this.clampClusterToViewport();
    }

    this.reconcileTiles(scene);
    this.syncActiveColors();
    this.applyOverlayPosition();
    this.startAnimLoop();
    this.syncVisibilityUI();
  }

  private clearSvg(): void {
    this.tilesLayerEl.innerHTML = "";
    this.tileEls.clear();
    this.tileData.clear();
    this.clearHover();
  }

  private reconcileTiles(scene: HexScene): void {
    const nextColors = new Set(scene.tiles.map((t) => t.color));
    for (const [color, dom] of this.tileEls) {
      if (!nextColors.has(color)) {
        dom.group.remove();
        this.tileEls.delete(color);
        this.animated.delete(color);
      }
    }

    const basePts = getHexPolygonPoints(HEX_DRAW_RADIUS);
    const activeBackPts = getHexPolygonPoints(HEX_DRAW_RADIUS + 1.8);
    const activeFrontPts = getHexPolygonPoints(HEX_DRAW_RADIUS + 0.8);
    const secondaryPts = getHexPolygonPoints(HEX_DRAW_RADIUS + 2.2);

    for (const tile of scene.tiles) {
      let dom = this.tileEls.get(tile.color);
      if (!dom) {
        const group = createSvgEl("g", { class: "pryma-dp-hex-tile" });
        const poly = createSvgEl("polygon", {
          class: "pryma-dp-hex-fill",
          points: basePts,
          fill: tile.hex,
        });
        const secondaryRing = createSvgEl("polygon", {
          class: "pryma-dp-hex-secondary-ring",
          points: secondaryPts,
        });
        const activeBack = createSvgEl("polygon", {
          class: "pryma-dp-hex-active-back",
          points: activeBackPts,
        });
        const activeFront = createSvgEl("polygon", {
          class: "pryma-dp-hex-active-front",
          points: activeFrontPts,
        });
        group.append(poly, secondaryRing, activeBack, activeFront);

        group.addEventListener("pointerenter", () => this.applyHover(tile.color));
        group.addEventListener("pointerleave", () => this.clearHover());
        group.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          e.preventDefault();
          if (e.button === 2) {
            this.hub.doc.setSecondaryColor(tile.color);
            this.syncActiveColors();
          } else if (e.button === 0) {
            this.hub.doc.setPrimaryColor(tile.color);
            this.syncActiveColors();
          }
        });
        group.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
        });

        this.tilesLayerEl.appendChild(group);
        dom = { group, poly, activeBack, activeFront, secondaryRing };
        this.tileEls.set(tile.color, dom);
      } else {
        dom.poly.setAttribute("fill", tile.hex);
      }
    }

    this.updateTileTransforms();
  }

  private updateTileTransforms(): void {
    if (!this.currentScene) return;
    for (const tile of this.currentScene.tiles) {
      const dom = this.tileEls.get(tile.color);
      const pos = this.animated.get(tile.color);
      if (!dom || !pos) continue;
      dom.group.setAttribute(
        "transform",
        `translate(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)})`
      );
    }
  }

  private raiseTileOrder(): void {
    if (!this.currentScene) return;
    if (this.secondaryOpaque !== null) {
      const dom = this.tileEls.get(this.secondaryOpaque);
      if (dom) this.tilesLayerEl.appendChild(dom.group);
    }
    if (this.primaryOpaque !== null) {
      const dom = this.tileEls.get(this.primaryOpaque);
      if (dom) this.tilesLayerEl.appendChild(dom.group);
    }
    if (this.hoveredColor !== null) {
      const dom = this.tileEls.get(this.hoveredColor);
      if (dom) this.tilesLayerEl.appendChild(dom.group);
    }
  }

  private syncActiveColors(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const { primaryColor, secondaryColor } = this.hub.doc.getState();
    this.primaryOpaque = (primaryColor | 0xff000000) >>> 0;
    this.secondaryOpaque = (secondaryColor | 0xff000000) >>> 0;

    for (const [color, dom] of this.tileEls) {
      dom.group.classList.toggle("is-primary", color === this.primaryOpaque);
      dom.group.classList.toggle(
        "is-secondary",
        color === this.secondaryOpaque && color !== this.primaryOpaque
      );
    }
    this.raiseTileOrder();
  }

  private applyHover(color: PackedColor): void {
    const tile = this.tileData.get(color);
    if (!tile) return;
    this.hoveredColor = color;
    this.tileEls.get(color)?.group.classList.add("is-hovered");
    this.raiseTileOrder();

    const pos = this.animated.get(color);
    if (pos) {
      const pct = tile.share * 100;
      const pctText = pct < 1 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
      this.tooltipEl.textContent = `${tile.hex} · ${pctText}`;
      this.tooltipEl.style.left = `${Math.round(pos.x)}px`;
      this.tooltipEl.style.top = `${Math.round(pos.y - HEX_DRAW_RADIUS - 8)}px`;
      this.tooltipEl.classList.add("is-visible");
    }
  }

  private clearHover(): void {
    if (this.hoveredColor !== null) {
      this.tileEls.get(this.hoveredColor)?.group.classList.remove("is-hovered");
      this.hoveredColor = null;
    }
    this.tooltipEl.classList.remove("is-visible");
  }

  private startAnimLoop(): void {
    if (this.animRaf) return;
    const step = () => {
      this.animRaf = 0;
      if (!this.currentScene) return;

      let moving = false;
      const stiffness = 0.25;
      const damping = 0.64;

      for (const tile of this.currentScene.tiles) {
        let pos = this.animated.get(tile.color);
        if (!pos) {
          pos = { x: tile.x, y: tile.y, vx: 0, vy: 0 };
          this.animated.set(tile.color, pos);
        }
        const dx = tile.x - pos.x;
        const dy = tile.y - pos.y;
        const active =
          Math.abs(dx) > 0.15 ||
          Math.abs(dy) > 0.15 ||
          Math.abs(pos.vx) > 0.15 ||
          Math.abs(pos.vy) > 0.15;
        if (active) {
          pos.vx = (pos.vx + dx * stiffness) * damping;
          pos.vy = (pos.vy + dy * stiffness) * damping;
          pos.x += pos.vx;
          pos.y += pos.vy;
          moving = true;
        } else {
          pos.x = tile.x;
          pos.y = tile.y;
          pos.vx = 0;
          pos.vy = 0;
        }
      }

      this.updateTileTransforms();
      if (moving) {
        this.animRaf = requestAnimationFrame(step);
      }
    };
    this.animRaf = requestAnimationFrame(step);
  }

  private initClusterPosition(): void {
    const rect = this.hub.ui.viewport.getBoundingClientRect();
    const w = rect.width || 800;
    const h = rect.height || 600;
    if (this.prefs.anchorX !== null && this.prefs.anchorY !== null) {
      this.clusterCenterX = this.prefs.anchorX;
      this.clusterCenterY = this.prefs.anchorY;
    } else {
      this.clusterCenterX = clamp(w * 0.14, 108, 175);
      this.clusterCenterY = clamp(h * 0.65, 180, h - 130);
    }
    this.clampClusterToViewport();
  }

  private getPillMetrics(): { pillTop: number; pillHalfW: number; pillH: number } {
    const halfH = this.currentScene ? this.currentScene.halfHeight : 44;
    const pillTop = Math.round(clamp(halfH + 10, 34, 240));
    const pillHalfW = (this.pillEl?.offsetWidth || 120) * 0.5;
    const pillH = this.pillEl?.offsetHeight || 22;
    return { pillTop, pillHalfW, pillH };
  }

  private reanchorToPrefs(): void {
    if (this.draggingCluster) return;
    if (this.prefs.anchorX !== null && this.prefs.anchorY !== null) {
      this.clusterCenterX = this.prefs.anchorX;
      this.clusterCenterY = this.prefs.anchorY;
    }
  }

  private reanchorAndClamp(): void {
    if (!this.hasInitializedPosition) return;
    this.reanchorToPrefs();
    this.clampClusterToViewport();
    this.applyOverlayPosition();
  }

  private clampClusterToViewport(): void {
    const vp = this.hub.ui.viewport;
    const vpRect = vp.getBoundingClientRect();
    if (vpRect.width <= 0 || vpRect.height <= 0) return;

    const gap = 8;
    const isLeftHanded = this.hub.handedness === "left";
    const rulerSize = vp.classList.contains("pryma-has-rulers") ? 18 : 0;

    const halfW = this.currentScene ? this.currentScene.halfWidth : 52;
    const halfH = this.currentScene ? this.currentScene.halfHeight : 44;
    const { pillTop, pillHalfW, pillH } = this.getPillMetrics();
    const extX = Math.max(halfW, pillHalfW);
    const topExt = halfH;
    const botExt = pillTop + pillH;

    // 1. Compute full-height safe bounds excluding rulers and the vertical tools dock
    let safeLeft = (isLeftHanded ? 0 : rulerSize) + gap;
    let safeRight = vpRect.width - (isLeftHanded ? rulerSize : 0) - gap;
    const safeTop = rulerSize + gap;
    const safeBottom = vpRect.height - gap;

    const toolsDock = vp.querySelector<HTMLElement>(".pryma-tools-dock");
    if (toolsDock) {
      const tr = toolsDock.getBoundingClientRect();
      if (tr.width > 0 && tr.height > 0) {
        if (isLeftHanded) {
          safeLeft = Math.max(safeLeft, tr.right - vpRect.left + gap);
        } else {
          safeRight = Math.min(safeRight, tr.left - vpRect.left - gap);
        }
      }
    }

    const clampAxis = (val: number, min: number, max: number): number =>
      min <= max ? clamp(val, min, max) : (min + max) * 0.5;

    let cx = clampAxis(this.clusterCenterX, safeLeft + extX, safeRight - extX);
    let cy = clampAxis(this.clusterCenterY, safeTop + topExt, safeBottom - botExt);

    // 2. Push away from permanent floating viewport buttons, options pill, and color HUD
    const obstacleSelectors = [
      ".pryma-ruler-fab",
      ".pryma-draw-mode-fab",
      ".pryma-timeline-fab",
      ".pryma-preview-fab",
      ".pryma-dp-fab",
      ".pryma-viewport-color-hud",
      ".pryma-tool-options-pill",
    ];
    const obstacles: Array<{ l: number; t: number; r: number; b: number }> = [];
    const seen = new Set<Element>();
    for (const sel of obstacleSelectors) {
      vp.querySelectorAll<HTMLElement>(sel).forEach((el) => {
        if (seen.has(el)) return;
        seen.add(el);
        const er = el.getBoundingClientRect();
        if (er.width <= 0 || er.height <= 0) return;
        obstacles.push({
          l: er.left - vpRect.left - gap,
          t: er.top - vpRect.top - gap,
          r: er.right - vpRect.left + gap,
          b: er.bottom - vpRect.top + gap,
        });
      });
    }

    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (const ob of obstacles) {
        const pl = cx - extX;
        const pr = cx + extX;
        const pt = cy - topExt;
        const pb = cy + botExt;
        if (pr <= ob.l || pl >= ob.r || pb <= ob.t || pt >= ob.b) continue;

        const candidates: Array<{ nx: number; ny: number; dist: number }> = [];
        const pushLeft = ob.l - extX;
        if (pushLeft >= safeLeft + extX) {
          candidates.push({ nx: pushLeft, ny: cy, dist: Math.abs(pushLeft - cx) });
        }
        const pushRight = ob.r + extX;
        if (pushRight <= safeRight - extX) {
          candidates.push({ nx: pushRight, ny: cy, dist: Math.abs(pushRight - cx) });
        }
        const pushUp = ob.t - botExt;
        if (pushUp >= safeTop + topExt) {
          candidates.push({ nx: cx, ny: pushUp, dist: Math.abs(pushUp - cy) });
        }
        const pushDown = ob.b + topExt;
        if (pushDown <= safeBottom - botExt) {
          candidates.push({ nx: cx, ny: pushDown, dist: Math.abs(pushDown - cy) });
        }

        if (candidates.length === 0) continue;
        candidates.sort((a, b) => a.dist - b.dist);
        cx = clampAxis(candidates[0].nx, safeLeft + extX, safeRight - extX);
        cy = clampAxis(candidates[0].ny, safeTop + topExt, safeBottom - botExt);
        moved = true;
      }
      if (!moved) break;
    }

    this.clusterCenterX = cx;
    this.clusterCenterY = cy;
  }

  private applyOverlayPosition(): void {
    this.overlayEl.style.left = `${Math.round(this.clusterCenterX)}px`;
    this.overlayEl.style.top = `${Math.round(this.clusterCenterY)}px`;
    const { pillTop } = this.getPillMetrics();
    this.pillEl.style.top = `${pillTop}px`;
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
