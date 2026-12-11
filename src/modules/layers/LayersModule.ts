import type { DocumentNode, PrymaHub, PrymaModule } from "../../core";
import {
  createAddNodeCommand,
  createMoveNodeCommand,
  createRemoveNodeCommand,
  createUpdateNodePropCommand,
} from "./layerCommands";

type DropPosition = "above" | "below" | "inside";

/**
 * Layers module: manages the hierarchical Layer & Folder tree UI,
 * visibility, opacity, inline rename, creation/deletion, and drag-and-drop reordering.
 */
export class LayersModule implements PrymaModule {
  readonly id = "mod-layers";

  private hub!: PrymaHub;
  private panelEl!: HTMLElement;
  private opacityRange!: HTMLInputElement;
  private opacityValue!: HTMLElement;
  private treeEl!: HTMLElement;
  private deleteBtn!: HTMLButtonElement;

  private opacityDragStart: { nodeId: string; opacity: number } | null = null;
  private draggedNodeId: string | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountPanel();
    this.bindEvents();
    this.renderTree();
    this.syncOpacityBar();
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.panelEl.remove();
  }

  private mountPanel(): void {
    this.panelEl = document.createElement("section");
    this.panelEl.className = "pryma-panel";

    const header = document.createElement("div");
    header.className = "pryma-panel-header";

    const title = document.createElement("span");
    title.textContent = "Layers";

    const actions = document.createElement("div");
    actions.className = "pryma-panel-actions";

    const addLayerBtn = document.createElement("button");
    addLayerBtn.type = "button";
    addLayerBtn.className = "pryma-icon-btn";
    addLayerBtn.textContent = "+L";
    addLayerBtn.title = "New Layer";
    addLayerBtn.addEventListener("click", () => this.handleAddNode("layer"));

    const addFolderBtn = document.createElement("button");
    addFolderBtn.type = "button";
    addFolderBtn.className = "pryma-icon-btn";
    addFolderBtn.textContent = "+F";
    addFolderBtn.title = "New Folder";
    addFolderBtn.addEventListener("click", () => this.handleAddNode("folder"));

    this.deleteBtn = document.createElement("button");
    this.deleteBtn.type = "button";
    this.deleteBtn.className = "pryma-icon-btn";
    this.deleteBtn.textContent = "×";
    this.deleteBtn.title = "Delete Active Layer/Folder";
    this.deleteBtn.addEventListener("click", () => this.handleDeleteActive());

    actions.append(addLayerBtn, addFolderBtn, this.deleteBtn);
    header.append(title, actions);

    const opacityRow = document.createElement("div");
    opacityRow.className = "pryma-opacity-row";

    const opLabel = document.createElement("span");
    opLabel.textContent = "Opacity";

    this.opacityRange = document.createElement("input");
    this.opacityRange.type = "range";
    this.opacityRange.min = "0";
    this.opacityRange.max = "100";
    this.opacityRange.value = "100";
    this.opacityRange.className = "pryma-opacity-slider";

    this.opacityValue = document.createElement("span");
    this.opacityValue.className = "pryma-opacity-value";
    this.opacityValue.textContent = "100%";

    this.opacityRange.addEventListener("pointerdown", () => {
      const active = this.hub.doc.getActiveNode();
      if (active) {
        this.opacityDragStart = { nodeId: active.id, opacity: active.opacity };
      }
    });

    this.opacityRange.addEventListener("input", () => {
      const active = this.hub.doc.getActiveNode();
      if (!active) return;
      const val = Number.parseInt(this.opacityRange.value, 10);
      this.opacityValue.textContent = `${val}%`;
      this.hub.doc.updateNodeProps(active.id, { opacity: val });
    });

    this.opacityRange.addEventListener("change", () => {
      const active = this.hub.doc.getActiveNode();
      if (!active || !this.opacityDragStart) return;
      const nextVal = Number.parseInt(this.opacityRange.value, 10);
      const prevVal = this.opacityDragStart.opacity;
      const nodeId = this.opacityDragStart.nodeId;
      this.opacityDragStart = null;
      if (nextVal !== prevVal) {
        this.hub.history.pushExecuted(
          createUpdateNodePropCommand(
            this.hub.doc,
            nodeId,
            "Layer Opacity",
            { opacity: prevVal },
            { opacity: nextVal }
          )
        );
      }
    });

    opacityRow.append(opLabel, this.opacityRange, this.opacityValue);

    this.treeEl = document.createElement("div");
    this.treeEl.className = "pryma-layers-tree";

    this.panelEl.append(header, opacityRow, this.treeEl);
    this.hub.ui.registerRightPanel({
      id: "layers",
      title: "Layers",
      iconSvg:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4l-8 4l8 4l8 -4l-8 -4"/><path d="M4 12l8 4l8 -4"/><path d="M4 16l8 4l8 -4"/></svg>',
      element: this.panelEl,
    });
  }

  private bindEvents(): void {
    const refresh = () => {
      this.renderTree();
      this.syncOpacityBar();
    };

    this.unsubscribers.push(
      this.hub.events.on("document:created", refresh),
      this.hub.events.on("layer:added", refresh),
      this.hub.events.on("layer:removed", refresh),
      this.hub.events.on("layer:updated", refresh),
      this.hub.events.on("layer:reordered", refresh),
      this.hub.events.on("layer:selected", () => {
        this.renderTree();
        this.syncOpacityBar();
      })
    );
  }

  private handleAddNode(kind: "layer" | "folder"): void {
    const state = this.hub.doc.getState();
    const active = this.hub.doc.getActiveNode();
    const prevActiveId = state.activeNodeId;

    let parentId: string | null = null;
    let insertIndex: number;

    if (active && active.kind === "folder") {
      parentId = active.id;
      insertIndex = active.children.length;
    } else if (active) {
      const loc = this.findLocation(state.nodes, active.id, null);
      parentId = loc ? loc.parentId : null;
      insertIndex = loc ? loc.index + 1 : state.nodes.length;
    } else {
      insertIndex = state.nodes.length;
    }

    const node =
      kind === "folder"
        ? this.hub.doc.createFolderNode(undefined, parentId)
        : this.hub.doc.createLayerNode(undefined, parentId);

    this.hub.history.execute(
      createAddNodeCommand(this.hub.doc, node, parentId, insertIndex, prevActiveId)
    );
  }

  private handleDeleteActive(): void {
    const state = this.hub.doc.getState();
    const active = this.hub.doc.getActiveNode();
    if (!active) return;
    if (state.nodes.length <= 1 && active.parentId === null) {
      return;
    }
    this.hub.history.execute(createRemoveNodeCommand(this.hub.doc, active.id));
  }

  private syncOpacityBar(): void {
    const state = this.hub.doc.getState();
    const active = this.hub.doc.getActiveNode();
    const canDelete =
      active !== null && !(state.nodes.length <= 1 && active.parentId === null);
    this.deleteBtn.disabled = !canDelete;

    if (!active) {
      this.opacityRange.disabled = true;
      this.opacityRange.value = "100";
      this.opacityValue.textContent = "—";
      return;
    }

    this.opacityRange.disabled = false;
    this.opacityRange.value = String(active.opacity);
    this.opacityValue.textContent = `${active.opacity}%`;
  }

  private renderTree(): void {
    const state = this.hub.doc.getState();
    this.treeEl.innerHTML = "";
    this.renderNodeList(state.nodes, null, 0, state.activeNodeId);
  }

  private renderNodeList(
    nodes: DocumentNode[],
    parentId: string | null,
    depth: number,
    activeId: string | null
  ): void {
    // Top-most layers in render order appear first in the UI list
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      const row = this.createNodeRow(node, parentId, i, depth, node.id === activeId);
      this.treeEl.appendChild(row);

      if (node.kind === "folder" && node.expanded) {
        this.renderNodeList(node.children, node.id, depth + 1, activeId);
      }
    }
  }

  private createNodeRow(
    node: DocumentNode,
    parentId: string | null,
    index: number,
    depth: number,
    isActive: boolean
  ): HTMLElement {
    const row = document.createElement("div");
    row.className = "pryma-layer-row";
    if (isActive) row.classList.add("is-active");
    if (!node.visible) row.classList.add("is-hidden");
    row.style.paddingLeft = `${8 + depth * 14}px`;
    row.draggable = true;

    const visBtn = document.createElement("button");
    visBtn.type = "button";
    visBtn.className = "pryma-layer-vis";
    visBtn.textContent = node.visible ? "👁" : "·";
    visBtn.title = node.visible ? "Hide" : "Show";
    visBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.hub.history.execute(
        createUpdateNodePropCommand(
          this.hub.doc,
          node.id,
          node.visible ? "Hide Layer" : "Show Layer",
          { visible: node.visible },
          { visible: !node.visible }
        )
      );
    });

    row.appendChild(visBtn);

    if (node.kind === "folder") {
      const expBtn = document.createElement("button");
      expBtn.type = "button";
      expBtn.className = "pryma-folder-toggle";
      expBtn.textContent = node.expanded ? "▾" : "▸";
      expBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.hub.doc.updateNodeProps(node.id, { expanded: !node.expanded });
      });
      row.appendChild(expBtn);
    }

    const nameSpan = document.createElement("span");
    nameSpan.className = "pryma-layer-name";
    nameSpan.textContent = node.kind === "folder" ? `📁 ${node.name}` : node.name;
    nameSpan.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      this.startInlineRename(nameSpan, node);
    });
    row.appendChild(nameSpan);

    row.addEventListener("click", () => {
      this.hub.doc.setActiveNode(node.id);
    });

    this.attachDragEvents(row, node, parentId, index);
    return row;
  }

  private startInlineRename(nameSpan: HTMLElement, node: DocumentNode): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "pryma-layer-rename";
    input.value = node.name;

    let committed = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      const nextName = input.value.trim() || node.name;
      if (nextName !== node.name) {
        this.hub.history.execute(
          createUpdateNodePropCommand(
            this.hub.doc,
            node.id,
            "Rename Layer",
            { name: node.name },
            { name: nextName }
          )
        );
      } else {
        this.renderTree();
      }
    };

    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        input.blur();
      } else if (e.key === "Escape") {
        committed = true;
        this.renderTree();
      }
    });

    nameSpan.replaceWith(input);
    input.focus();
    input.select();
  }

  private attachDragEvents(
    row: HTMLElement,
    targetNode: DocumentNode,
    targetParentId: string | null,
    targetIndex: number
  ): void {
    row.addEventListener("dragstart", (e) => {
      this.draggedNodeId = targetNode.id;
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", targetNode.id);
      }
      row.classList.add("is-dragging");
    });

    row.addEventListener("dragend", () => {
      this.draggedNodeId = null;
      this.clearDropIndicators();
      row.classList.remove("is-dragging");
    });

    row.addEventListener("dragover", (e) => {
      if (!this.draggedNodeId || this.draggedNodeId === targetNode.id) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";

      const pos = this.computeDropPosition(e, row, targetNode.kind === "folder");
      this.clearDropIndicators();
      row.classList.add(`drop-${pos}`);
    });

    row.addEventListener("dragleave", () => {
      row.classList.remove("drop-above", "drop-below", "drop-inside");
    });

    row.addEventListener("drop", (e) => {
      e.preventDefault();
      const pos = this.computeDropPosition(e, row, targetNode.kind === "folder");
      this.clearDropIndicators();

      const sourceId = this.draggedNodeId;
      this.draggedNodeId = null;
      if (!sourceId || sourceId === targetNode.id) return;

      const state = this.hub.doc.getState();
      const fromLoc = this.findLocation(state.nodes, sourceId, null);
      if (!fromLoc) return;

      let destParentId = targetParentId;
      let destIndex = targetIndex;

      if (pos === "inside" && targetNode.kind === "folder") {
        destParentId = targetNode.id;
        destIndex = targetNode.children.length;
      } else if (pos === "above") {
        // UI shows higher array indices at the top
        destIndex = targetIndex + 1;
      }

      if (destParentId === fromLoc.parentId && destIndex === fromLoc.index) {
        return;
      }

      this.hub.history.execute(
        createMoveNodeCommand(
          this.hub.doc,
          sourceId,
          fromLoc.parentId,
          fromLoc.index,
          destParentId,
          destIndex
        )
      );
    });
  }

  private computeDropPosition(
    e: DragEvent,
    row: HTMLElement,
    isFolder: boolean
  ): DropPosition {
    const rect = row.getBoundingClientRect();
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
    if (isFolder && relY > 0.28 && relY < 0.72) {
      return "inside";
    }
    return relY < 0.5 ? "above" : "below";
  }

  private clearDropIndicators(): void {
    const rows = this.treeEl.querySelectorAll(".pryma-layer-row");
    for (const r of rows) {
      r.classList.remove("drop-above", "drop-below", "drop-inside");
    }
  }

  private findLocation(
    nodes: DocumentNode[],
    nodeId: string,
    parentId: string | null
  ): { parentId: string | null; index: number } | null {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.id === nodeId) {
        return { parentId, index: i };
      }
      if (n.kind === "folder") {
        const found = this.findLocation(n.children, nodeId, n.id);
        if (found) return found;
      }
    }
    return null;
  }
}
